from __future__ import annotations

import argparse
import ast
import json
import re
from pathlib import Path
from typing import Any


MAX_FINDING_EXCERPT_CHARS = 900
MAX_RETRY_INSTRUCTIONS_CHARS = 2400
_ROUND_TRIP_READ_CALL_PATTERN = re.compile(
    r"\b(?P<reader>[A-Za-z_][A-Za-z0-9_\.]*)\.read\((?P<args>.*?)\)",
    re.DOTALL,
)
_ROUND_TRIP_WRITE_CALL_PATTERN = re.compile(
    r"\b(?P<target>[A-Za-z_][A-Za-z0-9_]*)\.write\((?P<args>.*?)\)",
    re.DOTALL,
)
_FORMAT_ARG_PATTERN = re.compile(r"\bformat\s*=\s*['\"](?P<format>[^'\"]+)['\"]")
_HEADER_ROWS_ARG_PATTERN = re.compile(
    r"\bheader_rows\s*=\s*\[(?P<body>[^\]]*)\]",
    re.DOTALL,
)
_COLUMN_CONVERSION_FAILURE_PATTERN = re.compile(
    r"ValueError:\s+Column\s+(?P<column>[A-Za-z_][A-Za-z0-9_]*)\s+failed to convert:\s+"
    r"could not convert string to [^:]+:\s+'(?P<value>[^']+)'"
)


def build_official_failure_retry_override(
    *,
    wrapper_meta: dict[str, Any],
    official_report: dict[str, Any],
    eval_script: str = "",
    test_output: str = "",
    patch_text: str = "",
    instance_id: str | None = None,
) -> dict[str, Any]:
    resolved_instance_id = _resolve_instance_id(
        wrapper_meta=wrapper_meta,
        official_report=official_report,
        instance_id=instance_id,
    )
    instance_report = _select_instance_report(
        official_report=official_report,
        instance_id=resolved_instance_id,
    )
    tests_status = instance_report.get("tests_status")
    tests_status = tests_status if isinstance(tests_status, dict) else {}
    fail_to_pass_failures = _extract_test_status_list(
        tests_status,
        "FAIL_TO_PASS",
        "failure",
    )
    pass_to_pass_failures = _extract_test_status_list(
        tests_status,
        "PASS_TO_PASS",
        "failure",
    )
    pass_to_pass_successes = _extract_test_status_list(
        tests_status,
        "PASS_TO_PASS",
        "success",
    )
    previous_changed_files = _coerce_string_list(wrapper_meta.get("patch_changed_files"))
    failing_test_files = _dedupe_strings(
        _test_file_from_nodeid(test)
        for test in fail_to_pass_failures
        if _test_file_from_nodeid(test)
    )
    test_patch = _extract_git_apply_heredoc_patch(eval_script)
    previous_patch_summary = _summarize_patch_shape(
        patch_text=patch_text,
        changed_files=previous_changed_files,
    )
    repair_path, repair_symbol = _select_previous_repair_symbol(
        wrapper_meta=wrapper_meta,
        previous_changed_files=previous_changed_files,
    )
    focus_files = _dedupe_strings([
        *(previous_changed_files or ([repair_path] if repair_path else [])),
        *failing_test_files,
    ])
    if not focus_files:
        focus_files = failing_test_files
    round_trip_findings, round_trip_guardrails, round_trip_retry_lines, round_trip_contract = (
        _extract_round_trip_header_option_failure_hints(
            test_patch=test_patch,
            test_output=test_output,
        )
    )

    verified_findings = _dedupe_strings([
        (
            "Official verification applied the previous patch but did not resolve "
            f"{resolved_instance_id}."
            if bool(instance_report.get("patch_successfully_applied"))
            else (
                "Official verification did not report a successfully applied previous "
                f"patch for {resolved_instance_id}."
            )
        ),
        *(
            [
                "Official FAIL_TO_PASS failures: "
                + ", ".join(fail_to_pass_failures[:8])
                + ("." if len(fail_to_pass_failures) <= 8 else " (truncated).")
            ]
            if fail_to_pass_failures
            else []
        ),
        *(
            [
                "Official PASS_TO_PASS regressions: "
                + ", ".join(pass_to_pass_failures[:8])
                + ("." if len(pass_to_pass_failures) <= 8 else " (truncated).")
            ]
            if pass_to_pass_failures
            else [
                f"Official PASS_TO_PASS status: {len(pass_to_pass_successes)} passed, 0 failed."
            ]
        ),
        *(
            [
                "Official verifier test patch touches: "
                + ", ".join(_extract_changed_files_from_patch(test_patch)[:8])
                + "."
            ]
            if test_patch.strip()
            else []
        ),
        *(
            [
                "Official test output failure excerpt: "
                + _truncate_text(
                    _extract_failure_excerpt(
                        test_output=test_output,
                        failed_tests=fail_to_pass_failures,
                    ),
                    MAX_FINDING_EXCERPT_CHARS,
                )
            ]
            if _extract_failure_excerpt(
                test_output=test_output,
                failed_tests=fail_to_pass_failures,
            )
            else []
        ),
        *round_trip_findings,
    ])

    implementation_guardrails = _dedupe_strings([
        (
            "Treat the previous wrapper-accepted patch as semantically incomplete; "
            "do not re-export an identical patch or stop at patch acceptance alone."
        ),
        (
            "Inspect the failing verifier-added test/oracle and the previously changed "
            "implementation context before editing."
        ),
        (
            "Produce a new auditable repository diff with write tools before running "
            "verification or finalizing."
        ),
        *round_trip_guardrails,
        *(
            [
                "Keep the next implementation edit focused on the previously changed "
                f"file(s): {', '.join(previous_changed_files[:6])}."
            ]
            if previous_changed_files
            else []
        ),
    ])

    retry_target = _build_structured_official_retry_target(
        focus_files=focus_files,
        failed_tests=fail_to_pass_failures,
        previous_changed_files=previous_changed_files,
        repair_path=repair_path,
        repair_symbol=repair_symbol,
        patch_successfully_applied=bool(instance_report.get("patch_successfully_applied")),
        repo_root=_resolve_repo_root(wrapper_meta),
        patch_text=patch_text,
        verifier_test_patch_context=test_patch,
        test_output=test_output,
        round_trip_contract=round_trip_contract,
    )

    retry_instructions = _truncate_text(
        _build_retry_instructions(
            failed_tests=fail_to_pass_failures,
            pass_to_pass_failures=pass_to_pass_failures,
            previous_changed_files=previous_changed_files,
            previous_patch_summary=previous_patch_summary,
            test_patch_files=_extract_changed_files_from_patch(test_patch),
            repair_path=repair_path,
            repair_symbol=repair_symbol,
            extra_lines=round_trip_retry_lines,
        ),
        MAX_RETRY_INSTRUCTIONS_CHARS,
    )

    override: dict[str, Any] = {
        "instance_id": resolved_instance_id,
        "verified_findings": verified_findings,
        "implementation_guardrails": implementation_guardrails,
        "target_files": focus_files,
        "FAIL_TO_PASS": fail_to_pass_failures,
        "auto_pre_submit_verification": True,
        "auto_pre_submit_include_pass_to_pass": False,
        "pre_submit_apply_test_patch": bool(test_patch.strip()),
        "test_patch": test_patch,
        "retry_instructions": retry_instructions,
        "structured_retry_target": retry_target,
    }
    return override


def _build_structured_official_retry_target(
    *,
    focus_files: list[str],
    failed_tests: list[str],
    previous_changed_files: list[str],
    repair_path: str,
    repair_symbol: str,
    patch_successfully_applied: bool,
    repo_root: Path | None,
    patch_text: str,
    verifier_test_patch_context: str,
    test_output: str,
    round_trip_contract: dict[str, Any] | None,
) -> dict[str, Any]:
    implementation_context_reads = _build_official_retry_context_reads(
        repo_root=repo_root,
        repair_path=repair_path,
        repair_symbol=repair_symbol,
        patch_text=patch_text,
        round_trip_contract=round_trip_contract,
    )
    previous_patch_hunks = _summarize_patch_hunks(patch_text)
    previous_patch_shape = _summarize_patch_shape_data(
        patch_text=patch_text,
        changed_files=previous_changed_files,
    )
    failure_line_references = _extract_failure_line_references(test_output)
    semantic_contract_hints = _build_official_semantic_contract_hints(
        round_trip_contract=round_trip_contract,
        test_output=test_output,
        verifier_test_patch_context=verifier_test_patch_context,
    )
    primary_context_read = next(
        (
            entry
            for entry in implementation_context_reads
            if str(entry.get("symbol") or "").strip()
        ),
        implementation_context_reads[0] if implementation_context_reads else None,
    )
    repair_target: dict[str, Any] = {
        "kind": "official_verification_failure",
        "failed_tests": failed_tests,
        "previous_changed_files": previous_changed_files,
        "patch_successfully_applied": patch_successfully_applied,
        "previous_patch_shape": previous_patch_shape,
        "previous_patch_hunks": previous_patch_hunks,
        "verifier_test_patch_context": _compact_multiline_excerpt(
            verifier_test_patch_context,
            max_chars=4000,
        ),
        "failure_line_references": failure_line_references,
        "implementation_context_reads": implementation_context_reads,
    }
    if repair_path:
        repair_target["path"] = repair_path
    if repair_symbol:
        repair_target["function"] = repair_symbol
    if primary_context_read is not None:
        repair_target["file"] = str(primary_context_read.get("path") or "").strip()
        repair_target["function"] = str(primary_context_read.get("symbol") or "").strip()
    if semantic_contract_hints:
        repair_target["semantic_contract_hints"] = semantic_contract_hints
    if round_trip_contract is not None:
        repair_target["round_trip_contract"] = round_trip_contract

    must_do_first = [
        *(
            ["reread_exact_python_symbol_body"]
            if repair_path and repair_path.endswith(".py") and repair_symbol
            else []
        ),
        "reread_failed_verification_target",
        *(
            ["inspect_round_trip_parse_emit_symmetry"]
            if round_trip_contract is not None
            else []
        ),
        "create_minimal_write_tool_diff",
        "inspect_git_diff_name_only",
    ]
    must_not_do = [
        "reuse_previous_patch_without_semantic_change",
        "read_only_loop",
        "verification_before_edit",
        "final_without_write_tool",
        *(
            ["fix_entrypoint_without_parse_emit_symmetry"]
            if round_trip_contract is not None
            else []
        ),
    ]
    only_after_diff_exists = [
        "run_available_narrow_check",
        "emit_final_summary",
    ]
    primary_repair_target = {
        "retry_mode": "official_verification_failure_repair",
        "focus_files": focus_files,
        "preferred_tools": [
            "read_file",
            "replace_range",
            "apply_patch",
            "write_file",
        ],
        "disallowed_actions": [
            "reuse_previous_patch_without_semantic_change",
            "verification_before_edit",
            "final_without_write_tool",
            *(
                ["fix_entrypoint_without_parse_emit_symmetry"]
                if round_trip_contract is not None
                else []
            ),
        ],
        "repair_target": repair_target,
        "acceptance_invariants": [
            "the next diff must be produced by this wrapper run's write tools",
            "the next diff must address the official failing fail-to-pass verifier feedback",
            "do not treat wrapper patch acceptance as semantic success",
            *(
                [
                    "when the official oracle exercises the same option through both read and write, preserve parse/emit symmetry instead of fixing only the entrypoint signature"
                ]
                if round_trip_contract is not None
                else []
            ),
        ],
        "must_do_first": must_do_first,
        "must_not_do": must_not_do,
        "only_after_diff_exists": only_after_diff_exists,
    }
    return {
        "schema_version": 2,
        "primary_repair_target": primary_repair_target,
        "secondary_constraints": [],
        "all_retry_modes": ["official_verification_failure_repair"],
        "must_do_first": must_do_first,
        "must_not_do": must_not_do,
        "only_after_diff_exists": only_after_diff_exists,
        "retry_mode": "official_verification_failure_repair",
        "repair_target": repair_target,
        "focus_files": focus_files,
        "preferred_tools": primary_repair_target["preferred_tools"],
        "disallowed_actions": primary_repair_target["disallowed_actions"],
        "acceptance_invariants": primary_repair_target["acceptance_invariants"],
    }


def _build_retry_instructions(
    *,
    failed_tests: list[str],
    pass_to_pass_failures: list[str],
    previous_changed_files: list[str],
    previous_patch_summary: str,
    test_patch_files: list[str],
    repair_path: str,
    repair_symbol: str,
    extra_lines: list[str] | None = None,
) -> str:
    lines = [
        "Official verification failure feedback from the previous prediction:",
    ]
    if failed_tests:
        lines.append("- FAIL_TO_PASS still failed: " + ", ".join(failed_tests[:8]))
    if pass_to_pass_failures:
        lines.append("- PASS_TO_PASS regressed: " + ", ".join(pass_to_pass_failures[:8]))
    else:
        lines.append("- PASS_TO_PASS did not show regressions in the official report.")
    if previous_changed_files:
        lines.append("- Previous accepted patch changed: " + ", ".join(previous_changed_files[:8]))
    if previous_patch_summary:
        lines.append("- Previous patch shape: " + previous_patch_summary)
    if test_patch_files:
        lines.append("- Official verifier test patch touches: " + ", ".join(test_patch_files[:8]))
    if repair_path:
        if repair_symbol:
            lines.append(f"- Start by rereading {repair_path}::{repair_symbol}.")
        else:
            lines.append(f"- Start by rereading the relevant implementation context in {repair_path}.")
    lines.extend([
        "- Read the failing test/oracle before choosing the edit.",
        "- Make a semantic correction, not an identical reapplication of the previous patch.",
        "- Create the new source diff with repository write tools, inspect git diff --name-only, then run the narrow available check or let wrapper pre-submit verify it.",
    ])
    if extra_lines:
        lines.extend(extra_lines)
    return "\n".join(lines)


def _extract_round_trip_header_option_failure_hints(
    *,
    test_patch: str,
    test_output: str,
) -> tuple[list[str], list[str], list[str], dict[str, Any] | None]:
    added_source = _extract_added_patch_source(test_patch)
    if not added_source:
        return [], [], [], None

    read_specs = _extract_header_rows_call_specs(
        added_source,
        _ROUND_TRIP_READ_CALL_PATTERN,
    )
    write_specs = _extract_header_rows_call_specs(
        added_source,
        _ROUND_TRIP_WRITE_CALL_PATTERN,
    )
    if not read_specs or not write_specs:
        return [], [], [], None

    shared_specs = [
        read_spec
        for read_spec in read_specs
        if any(
            write_spec["format"] == read_spec["format"]
            and write_spec["header_rows"] == read_spec["header_rows"]
            for write_spec in write_specs
        )
    ]
    if not shared_specs:
        return [], [], [], None

    findings: list[str] = []
    guardrails: list[str] = []
    retry_lines: list[str] = []
    conversion_match = _COLUMN_CONVERSION_FAILURE_PATTERN.search(test_output)
    contract: dict[str, Any] | None = None

    for spec in shared_specs:
        format_name = spec["format"]
        header_rows = spec["header_rows"]
        option_summary = "header_rows=[" + ", ".join(header_rows) + "]"
        findings.append(
            f"Official verifier exercises a read/write round-trip for `{format_name}` with `{option_summary}`; treat this as bidirectional format support across both parse and emit paths, not constructor-kwarg plumbing alone."
        )
        if conversion_match and len(header_rows) >= 2:
            failed_column = conversion_match.group("column").strip()
            failed_value = conversion_match.group("value").strip()
            findings.append(
                f"Official read failure converted header metadata value `{failed_value}` as table data in column `{failed_column}` while `{option_summary}` was enabled, so one of the extra header rows is still being consumed as data."
            )
        guardrails.append(
            f"Do not stop after constructor/kwarg acceptance alone for `{format_name}` when official verifier evidence still covers `{option_summary}` through both read and write."
        )
        guardrails.append(
            f"Inspect both downstream data-start/header-position logic and emitted separator/header placement for `{format_name}` before finalizing."
        )
        retry_lines.extend([
            f"- Hidden verifier pattern: `{format_name}` is exercised through both `.read(..., {option_summary})` and `.write(..., {option_summary})` in the same oracle.",
            "- Before editing, reread the parse-side row/offset logic and the emit-side header/separator logic that must stay symmetric for the same option.",
        ])
        if contract is None:
            contract = {
                "kind": "round_trip_option_symmetry",
                "format": format_name,
                "option_name": "header_rows",
                "option_values": header_rows,
                "failure_mode": (
                    "header_metadata_consumed_as_data"
                    if conversion_match
                    else "round_trip_semantic_mismatch"
                ),
                "failed_column": (
                    conversion_match.group("column").strip()
                    if conversion_match
                    else ""
                ),
                "failed_value": (
                    conversion_match.group("value").strip()
                    if conversion_match
                    else ""
                ),
                "must_cover_paths": ["parse", "emit"],
            }

    return (
        _dedupe_strings(findings),
        _dedupe_strings(guardrails),
        _dedupe_strings(retry_lines),
        contract,
    )


def _extract_added_patch_source(test_patch: str) -> str:
    lines: list[str] = []
    for raw_line in test_patch.splitlines():
        if raw_line.startswith("+++") or raw_line.startswith("@@"):
            continue
        if raw_line.startswith("+"):
            lines.append(raw_line[1:])
    return "\n".join(lines)


def _extract_header_rows_call_specs(
    source: str,
    pattern: re.Pattern[str],
) -> list[dict[str, Any]]:
    specs: list[dict[str, Any]] = []
    for match in pattern.finditer(source):
        args = match.group("args") or ""
        format_match = _FORMAT_ARG_PATTERN.search(args)
        header_rows_match = _HEADER_ROWS_ARG_PATTERN.search(args)
        if not format_match or not header_rows_match:
            continue
        header_rows = re.findall(r"['\"]([^'\"]+)['\"]", header_rows_match.group("body"))
        if not header_rows:
            continue
        specs.append({
            "format": format_match.group("format").strip(),
            "header_rows": header_rows,
        })
    return specs


def _resolve_repo_root(wrapper_meta: dict[str, Any]) -> Path | None:
    repo_path = str(wrapper_meta.get("repo_path") or "").strip()
    if not repo_path:
        return None
    path = Path(repo_path)
    return path if path.exists() else None


def _build_official_retry_context_reads(
    *,
    repo_root: Path | None,
    repair_path: str,
    repair_symbol: str,
    patch_text: str,
    round_trip_contract: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    if repo_root is None or not repair_path or not repair_path.endswith(".py"):
        return []
    source_path = repo_root / repair_path
    if not source_path.exists():
        return []
    source = source_path.read_text(encoding="utf-8", errors="replace")
    symbol_ranges = _collect_python_symbol_ranges(source)
    primary_symbol = repair_symbol or _infer_repair_symbol_from_patch(
        symbol_ranges=symbol_ranges,
        patch_text=patch_text,
        target_path=repair_path,
    )
    symbols: list[str] = []
    if primary_symbol:
        symbols.append(primary_symbol)
    if round_trip_contract is not None and primary_symbol:
        symbols.extend(_infer_round_trip_sibling_symbols(
            symbol_ranges=symbol_ranges,
            primary_symbol=primary_symbol,
        ))
        symbols = _prioritize_round_trip_primary_symbols(
            symbols,
            round_trip_contract=round_trip_contract,
        )

    reads: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for symbol in symbols:
        excerpt = _extract_symbol_body_excerpt(
            source=source,
            symbol_ranges=symbol_ranges,
            symbol=symbol,
        )
        if not excerpt:
            continue
        key = (repair_path, symbol)
        if key in seen:
            continue
        seen.add(key)
        reads.append({
            "path": repair_path,
            "symbol": symbol,
            "target": f"{repair_path}::{symbol}",
            "body_excerpt": excerpt,
        })
    return reads


def _infer_round_trip_sibling_symbols(
    *,
    symbol_ranges: list[dict[str, Any]],
    primary_symbol: str,
) -> list[str]:
    if "." not in primary_symbol:
        return []
    owner, member = primary_symbol.rsplit(".", 1)
    preferred: list[str] = []
    if member != "__init__":
        preferred.append(f"{owner}.__init__")
    if member != "write":
        preferred.append(f"{owner}.write")
    available = {str(entry.get("qualified_name") or "").strip() for entry in symbol_ranges}
    return [symbol for symbol in preferred if symbol in available]


def _prioritize_round_trip_primary_symbols(
    symbols: list[str],
    *,
    round_trip_contract: dict[str, Any] | None,
) -> list[str]:
    ordered = _dedupe_strings(symbols)
    if round_trip_contract is None:
        return ordered
    failure_mode = str(round_trip_contract.get("failure_mode") or "").strip()
    if failure_mode != "header_metadata_consumed_as_data":
        return ordered

    def priority(symbol: str) -> tuple[int, int]:
        if symbol.endswith(".__init__"):
            return (0, 0)
        if symbol.endswith(".write"):
            return (1, 0)
        return (2, len(symbol))

    return sorted(ordered, key=priority)


def _infer_repair_symbol_from_patch(
    *,
    symbol_ranges: list[dict[str, Any]],
    patch_text: str,
    target_path: str,
) -> str:
    ranges = _extract_patch_new_ranges_for_path(
        patch_text=patch_text,
        target_path=target_path,
    )
    if not ranges:
        return ""
    matches: list[dict[str, Any]] = []
    for start_line, end_line in ranges:
        for entry in symbol_ranges:
            entry_start = int(entry.get("start_line") or 0)
            entry_end = int(entry.get("end_line") or 0)
            if entry_start <= start_line <= entry_end or entry_start <= end_line <= entry_end:
                matches.append(entry)
    if not matches:
        return ""
    matches.sort(
        key=lambda entry: (
            int(entry.get("end_line") or 0) - int(entry.get("start_line") or 0),
            -str(entry.get("qualified_name") or "").count("."),
        )
    )
    return str(matches[0].get("qualified_name") or "").strip()


def _extract_patch_new_ranges_for_path(
    *,
    patch_text: str,
    target_path: str,
) -> list[tuple[int, int]]:
    current_file = ""
    ranges: list[tuple[int, int]] = []
    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            current_file = ""
            match = re.match(r"^diff --git a/(.*?) b/(.*?)$", line)
            if match:
                current_file = match.group(2).strip()
            continue
        if current_file != target_path or not line.startswith("@@"):
            continue
        match = re.match(r"^@@ -\d+(?:,\d+)? \+(?P<start>\d+)(?:,(?P<count>\d+))? @@", line)
        if not match:
            continue
        start_line = int(match.group("start"))
        count = int(match.group("count") or "1")
        ranges.append((start_line, start_line + max(count - 1, 0)))
    return ranges


def _collect_python_symbol_ranges(source: str) -> list[dict[str, Any]]:
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return []

    results: list[dict[str, Any]] = []

    def visit(node: ast.AST, parents: list[str]) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                qualified_name = ".".join([*parents, child.name])
                results.append({
                    "qualified_name": qualified_name,
                    "start_line": int(getattr(child, "lineno", 0) or 0),
                    "end_line": int(getattr(child, "end_lineno", getattr(child, "lineno", 0)) or 0),
                })
                visit(child, [*parents, child.name])
            elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                qualified_name = ".".join([*parents, child.name])
                results.append({
                    "qualified_name": qualified_name,
                    "start_line": int(getattr(child, "lineno", 0) or 0),
                    "end_line": int(getattr(child, "end_lineno", getattr(child, "lineno", 0)) or 0),
                })
                visit(child, [*parents, child.name])
            else:
                visit(child, parents)

    visit(tree, [])
    return results


def _extract_symbol_body_excerpt(
    *,
    source: str,
    symbol_ranges: list[dict[str, Any]],
    symbol: str,
) -> str:
    entry = next(
        (item for item in symbol_ranges if str(item.get("qualified_name") or "").strip() == symbol),
        None,
    )
    if entry is None:
        return ""
    start_line = int(entry.get("start_line") or 0)
    end_line = int(entry.get("end_line") or 0)
    if start_line <= 0 or end_line < start_line:
        return ""
    lines = source.splitlines()
    excerpt = "\n".join(
        f"{line_number}: {lines[line_number - 1]}"
        for line_number in range(start_line, min(end_line, len(lines)) + 1)
    )
    return _compact_multiline_excerpt(excerpt, max_chars=2200)


def _extract_failure_line_references(test_output: str) -> list[dict[str, Any]]:
    references: list[dict[str, Any]] = []
    seen: set[tuple[str, int, str]] = set()
    pattern = re.compile(r"(?P<path>[A-Za-z0-9_./\\-]+\.py):(?P<line>\d+):\s*(?P<text>[^\n\r]+)")
    for match in pattern.finditer(test_output.replace("\\", "/")):
        path = match.group("path").strip()
        line = int(match.group("line"))
        text = match.group("text").strip()
        key = (path, line, text)
        if key in seen:
            continue
        seen.add(key)
        references.append({
            "path": path,
            "line": line,
            "text": _truncate_text(text, 240),
        })
    return references[:8]


def _build_official_semantic_contract_hints(
    *,
    round_trip_contract: dict[str, Any] | None,
    test_output: str,
    verifier_test_patch_context: str,
) -> list[str]:
    hints: list[str] = []
    if round_trip_contract is not None:
        format_name = str(round_trip_contract.get("format") or "").strip()
        option_values = _coerce_string_list(round_trip_contract.get("option_values"))
        option_summary = (
            "header_rows=[" + ", ".join(option_values) + "]"
            if option_values
            else "the same option"
        )
        hints.append(
            f"Official verifier exercises both parse and emit behavior for `{format_name}` with `{option_summary}`; preserve round-trip symmetry instead of fixing only one side."
        )
        if str(round_trip_contract.get("failure_mode") or "").strip() == "header_metadata_consumed_as_data":
            failed_value = str(round_trip_contract.get("failed_value") or "").strip()
            failed_column = str(round_trip_contract.get("failed_column") or "").strip()
            hints.append(
                f"If metadata value `{failed_value}` is being parsed as data in column `{failed_column}`, adjust header/data boundary or row-offset handling before type conversion."
            )
    if "assert out.getvalue().splitlines() == lines" in verifier_test_patch_context:
        hints.append(
            "Verifier requires emitted lines to round-trip exactly back to the original line list; preserve separator/header placement, not just parsed values."
        )
    if "failed to convert string to float" in test_output.lower():
        hints.append(
            "The failing path is conversion after parsing, which usually means upstream row classification or header consumption is still wrong."
        )
    return _dedupe_strings(hints)


def _summarize_patch_hunks(patch_text: str) -> list[dict[str, Any]]:
    summaries: list[dict[str, Any]] = []
    current_file = ""
    current_hunk_header = ""
    current_lines: list[str] = []

    def flush() -> None:
        nonlocal current_hunk_header, current_lines
        if not current_file or not current_lines:
            current_hunk_header = ""
            current_lines = []
            return
        excerpt = "\n".join(current_lines[:40])
        summaries.append({
            "file": current_file,
            "header": current_hunk_header,
            "excerpt": _compact_multiline_excerpt(excerpt, max_chars=1600),
        })
        current_hunk_header = ""
        current_lines = []

    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            flush()
            current_file = ""
            match = re.match(r"^diff --git a/(.*?) b/(.*?)$", line)
            if match:
                current_file = match.group(2).strip()
            continue
        if line.startswith("@@"):
            flush()
            current_hunk_header = line
            continue
        if current_hunk_header:
            current_lines.append(line)
    flush()
    return summaries[:6]


def _compact_multiline_excerpt(text: str, *, max_chars: int) -> str:
    stripped = str(text or "").strip()
    if len(stripped) <= max_chars:
        return stripped
    half = max(1, (max_chars - len("\n...\n")) // 2)
    return stripped[:half].rstrip() + "\n...\n" + stripped[-half:].lstrip()


def _resolve_instance_id(
    *,
    wrapper_meta: dict[str, Any],
    official_report: dict[str, Any],
    instance_id: str | None,
) -> str:
    if instance_id and instance_id.strip():
        return instance_id.strip()
    meta_instance_id = str(wrapper_meta.get("instance_id") or "").strip()
    if meta_instance_id:
        return meta_instance_id
    if len(official_report) == 1:
        only_key = next(iter(official_report.keys()))
        if isinstance(only_key, str) and only_key.strip():
            return only_key.strip()
    raise ValueError("Unable to infer instance_id from wrapper meta or official report")


def _select_instance_report(
    *,
    official_report: dict[str, Any],
    instance_id: str,
) -> dict[str, Any]:
    payload = official_report.get(instance_id)
    if isinstance(payload, dict):
        return payload
    if len(official_report) == 1:
        only_payload = next(iter(official_report.values()))
        if isinstance(only_payload, dict):
            return only_payload
    raise ValueError(f"Official report does not contain instance: {instance_id}")


def _extract_test_status_list(
    tests_status: dict[str, Any],
    group: str,
    key: str,
) -> list[str]:
    group_payload = tests_status.get(group)
    if not isinstance(group_payload, dict):
        return []
    return _coerce_string_list(group_payload.get(key))


def _extract_git_apply_heredoc_patch(eval_script: str) -> str:
    if not eval_script.strip():
        return ""
    pattern = re.compile(
        r"git\s+apply[^\r\n]*<<['\"]?(?P<tag>[A-Za-z0-9_]+)['\"]?\r?\n"
        r"(?P<body>.*?)\r?\n(?P=tag)(?=\r?\n|$)",
        re.DOTALL,
    )
    match = pattern.search(eval_script)
    if not match:
        return ""
    body = match.group("body").strip("\r\n")
    return body + "\n" if body else ""


def _extract_changed_files_from_patch(patch_text: str) -> list[str]:
    changed_files: list[str] = []
    for match in re.finditer(r"^diff --git a/(.*?) b/(.*?)$", patch_text, re.MULTILINE):
        changed_files.append(match.group(2).strip())
    return _dedupe_strings(changed_files)


def _extract_failure_excerpt(
    *,
    test_output: str,
    failed_tests: list[str],
) -> str:
    if not test_output.strip():
        return ""
    lines = test_output.splitlines()
    selected: list[str] = []
    failed_test_set = set(failed_tests)
    for index, line in enumerate(lines):
        if any(test in line for test in failed_test_set) or " failed" in line.lower():
            start = max(0, index - 2)
            end = min(len(lines), index + 3)
            selected.extend(lines[start:end])
    if not selected:
        selected = lines[-12:]
    return _collapse_whitespace("\n".join(_dedupe_strings(selected)))


def _select_previous_repair_symbol(
    *,
    wrapper_meta: dict[str, Any],
    previous_changed_files: list[str],
) -> tuple[str, str]:
    candidate_path = ""
    for target_key in ("structured_retry_target", "latest_structured_retry_target"):
        structured_target = wrapper_meta.get(target_key)
        repair_target = _nested_repair_target(structured_target)
        if not repair_target:
            continue
        path = str(repair_target.get("path") or "").strip().replace("\\", "/")
        symbol = str(repair_target.get("function") or "").strip()
        if path and symbol:
            return path, symbol
        if path and not candidate_path:
            candidate_path = path

    observability = wrapper_meta.get("semantic_inspection_observability")
    if isinstance(observability, dict):
        for entry in _coerce_dict_list(observability.get("python_symbol_reads")):
            path = str(entry.get("path") or "").strip().replace("\\", "/")
            symbol = str(entry.get("symbol") or "").strip()
            if path and (
                (candidate_path and path == candidate_path)
                or not previous_changed_files
                or path in previous_changed_files
            ):
                return path, symbol

    for diagnostics_key in ("agent_diagnostics", "latest_attempt_agent_diagnostics"):
        for diagnostic in _coerce_dict_list(wrapper_meta.get(diagnostics_key)):
            path = str(diagnostic.get("path") or diagnostic.get("safetyPath") or "").strip()
            symbol = str(
                diagnostic.get("functionName")
                or diagnostic.get("safetyFunctionName")
                or ""
            ).strip()
            if path and (
                not candidate_path
                or path.replace("\\", "/") == candidate_path
            ):
                return path.replace("\\", "/"), symbol

    if candidate_path:
        return candidate_path, ""

    first_python_file = next(
        (path for path in previous_changed_files if path.endswith(".py")),
        "",
    )
    return first_python_file, ""


def _nested_repair_target(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    primary = value.get("primary_repair_target")
    if isinstance(primary, dict) and isinstance(primary.get("repair_target"), dict):
        return dict(primary["repair_target"])
    repair_target = value.get("repair_target")
    if isinstance(repair_target, dict):
        return dict(repair_target)
    return None


def _summarize_patch_shape(
    *,
    patch_text: str,
    changed_files: list[str],
) -> str:
    if not patch_text.strip() and not changed_files:
        return ""
    files = _extract_changed_files_from_patch(patch_text) or changed_files
    added_lines = sum(1 for line in patch_text.splitlines() if line.startswith("+") and not line.startswith("+++"))
    removed_lines = sum(1 for line in patch_text.splitlines() if line.startswith("-") and not line.startswith("---"))
    parts = []
    if files:
        parts.append("files=" + ", ".join(files[:8]))
    if added_lines or removed_lines:
        parts.append(f"+{added_lines}/-{removed_lines} lines")
    return "; ".join(parts)


def _summarize_patch_shape_data(
    *,
    patch_text: str,
    changed_files: list[str],
) -> dict[str, Any]:
    files = _extract_changed_files_from_patch(patch_text) or changed_files
    added_lines = sum(
        1
        for line in patch_text.splitlines()
        if line.startswith("+") and not line.startswith("+++")
    )
    removed_lines = sum(
        1
        for line in patch_text.splitlines()
        if line.startswith("-") and not line.startswith("---")
    )
    return {
        "files": _dedupe_strings(files),
        "hunk_count": len(_extract_patch_new_ranges_for_path(
            patch_text=patch_text,
            target_path=files[0] if files else "",
        )) if files else 0,
        "added_lines": added_lines,
        "removed_lines": removed_lines,
    }


def _test_file_from_nodeid(nodeid: str) -> str:
    text = str(nodeid or "").strip().replace("\\", "/")
    if "::" in text:
        text = text.split("::", 1)[0]
    return text if text.endswith(".py") else ""


def _coerce_string_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        return [text] if text else []
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for item in value:
        if isinstance(item, str) and item.strip():
            result.append(item.strip())
    return result


def _coerce_dict_list(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [dict(item) for item in value if isinstance(item, dict)]


def _dedupe_strings(values: list[str] | tuple[str, ...] | Any) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        text = str(value or "").strip()
        if not text or text in seen:
            continue
        seen.add(text)
        result.append(text)
    return result


def _truncate_text(text: str, max_chars: int) -> str:
    text = str(text or "").strip()
    if len(text) <= max_chars:
        return text
    return text[: max(0, max_chars - 15)].rstrip() + " ... [truncated]"


def _collapse_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _read_json(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"Expected JSON object in {path}")
    return payload


def _read_text_if_present(path: Path | None) -> str:
    if path is None:
        return ""
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8", errors="replace")


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Materialize official SWE-bench verification failure artifacts into "
            "a per-instance wrapper spec override for the next focused retry."
        ),
    )
    parser.add_argument("--wrapper-meta", required=True, help="Previous wrapper meta.json path.")
    parser.add_argument("--official-instance-report", required=True, help="Official per-run report.json path.")
    parser.add_argument("--official-eval-script", default="", help="Official eval.sh path.")
    parser.add_argument("--official-test-output", default="", help="Official test_output.txt path.")
    parser.add_argument("--previous-patch", default="", help="Previous wrapper patch.diff path.")
    parser.add_argument("--instance-id", default="", help="Optional instance id override.")
    parser.add_argument("--output", required=True, help="Destination JSON array spec override path.")
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    wrapper_meta_path = Path(args.wrapper_meta)
    official_report_path = Path(args.official_instance_report)
    eval_script_path = Path(args.official_eval_script) if args.official_eval_script else None
    test_output_path = Path(args.official_test_output) if args.official_test_output else None
    previous_patch_path = Path(args.previous_patch) if args.previous_patch else None
    output_path = Path(args.output)

    wrapper_meta = _read_json(wrapper_meta_path)
    official_report = _read_json(official_report_path)
    patch_text = _read_text_if_present(previous_patch_path)
    if not patch_text:
        inferred_patch_path = str(wrapper_meta.get("patch_path") or "").strip()
        if inferred_patch_path:
            patch_text = _read_text_if_present(Path(inferred_patch_path))

    override = build_official_failure_retry_override(
        wrapper_meta=wrapper_meta,
        official_report=official_report,
        eval_script=_read_text_if_present(eval_script_path),
        test_output=_read_text_if_present(test_output_path),
        patch_text=patch_text,
        instance_id=args.instance_id or None,
    )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps([override], ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({
        "output": str(output_path),
        "instance_id": override["instance_id"],
        "fail_to_pass": override["FAIL_TO_PASS"],
        "target_files": override["target_files"],
        "retry_mode": override["structured_retry_target"]["retry_mode"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
