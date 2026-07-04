from __future__ import annotations

import re
import shlex
from typing import Any

DEFAULT_PROMPT_PROFILE = "default"
RICHER_HINTS_PROMPT_PROFILE = "richer_hints"

MAX_FAIL_HINTS_DISPLAY = 8
MAX_PASS_HINTS_DISPLAY = 4
MAX_ADDITIONAL_HINT_CHARS = 1200
MAX_ADDITIONAL_HINT_LINES = 8
RICHER_HINTS_MAX_ADDITIONAL_HINT_CHARS = 4000
RICHER_HINTS_MAX_ADDITIONAL_HINT_LINES = 24
MAX_VERIFICATION_COMMANDS_DISPLAY = 4
MAX_NODE_IDS_PER_VERIFICATION_COMMAND = 8
MAX_KEYWORDS_PER_VERIFICATION_COMMAND = 8
MAX_SEMANTIC_CHECKLIST_ITEMS = 8
MAX_VERIFIER_TEST_PATCH_CONTEXT_CHARS = 4000
MAX_VERIFIER_TEST_PATCH_CONTEXT_LINES = 120
REPO_ROOT_TEST_PACKAGES = {
    "admin_inlines",
    "file_storage",
}

UNITTEST_HINT_PATTERN = re.compile(
    r"^(?P<test_name>test[\w_]+)\s+\((?P<module>[A-Za-z0-9_\.]+)\.(?P<class_name>[A-Za-z0-9_]+)\)$"
)
WINDOWS_PYTHON_RUNTESTS_PATTERN = re.compile(
    r"^\s*&?\s*"
    r"(?:\"[A-Za-z]:[^\"\r\n]*[\\/]python(?:\.exe)?\"|"
    r"'[A-Za-z]:[^'\r\n]*[\\/]python(?:\.exe)?'|"
    r"[A-Za-z]:\S*[\\/]python(?:\.exe)?)\s+",
    re.IGNORECASE,
)
RUNTESTS_COMMAND_PATTERN = re.compile(r"\btests[\\/]runtests\.py\b(?P<rest>.*)$", re.IGNORECASE)


def build_task_prompt(spec: dict[str, Any]) -> str:
    prompt_profile = normalize_prompt_profile(spec.get("prompt_profile"))
    problem_statement = _coerce_text(spec.get("problem_statement"))
    hints_text = _coerce_text(spec.get("hints_text"))
    semantic_inspection_hints = normalize_semantic_inspection_hints(
        spec.get("semanticInspectionHints") or spec.get("semantic_inspection_hints")
    )
    semantic_inspection_neighborhood = normalize_semantic_inspection_neighborhood(
        spec.get("semanticInspectionNeighborhood")
        or spec.get("semantic_inspection_neighborhood")
    )
    semantic_checklist = build_semantic_inspection_checklist(
        hints=semantic_inspection_hints,
        neighborhood=semantic_inspection_neighborhood,
    )
    pre_submit_verification_commands = _coerce_text_list(spec.get("pre_submit_verification_commands"))
    verified_findings = _coerce_text_list(spec.get("verified_findings"))
    implementation_guardrails = _coerce_text_list(spec.get("implementation_guardrails"))
    required_changed_files = _coerce_text_list(spec.get("required_changed_files"))
    fail_to_pass = _coerce_text_list(spec.get("FAIL_TO_PASS"))
    pass_to_pass = _coerce_text_list(spec.get("PASS_TO_PASS"))
    target_files = _coerce_text_list(spec.get("target_files"))
    verification_commands = _coerce_text_list(spec.get("verification_commands"))
    retry_instructions = _coerce_text(spec.get("retry_instructions"))
    verifier_test_patch_context = _coerce_text(
        spec.get("verifier_test_patch_context")
    )
    if (
        not verifier_test_patch_context
        and bool(spec.get("pre_submit_apply_test_patch"))
    ):
        verifier_test_patch_context = format_verifier_test_patch_context(
            _coerce_text(spec.get("test_patch")),
            fail_to_pass=fail_to_pass,
        )
    display_hints_text = _truncate_additional_hints(
        hints_text,
        prompt_profile=prompt_profile,
    )
    display_verification_commands = _resolve_prompt_verification_commands(
        explicit_commands=verification_commands,
        fail_to_pass=fail_to_pass,
        pass_to_pass=pass_to_pass,
        prompt_profile=prompt_profile,
    )
    layout_affecting_option_task = looks_like_layout_affecting_option_task(
        problem_statement=problem_statement,
        hints_text=hints_text,
        verified_findings=verified_findings,
    )
    multi_entry_api_matrix_task = looks_like_multi_entry_api_matrix_task(
        problem_statement=problem_statement,
        hints_text=hints_text,
        verified_findings=verified_findings,
    )

    lines = [
        "You are working in a real repository checkout for one SWE-bench instance.",
        "",
        "Task:",
        problem_statement or "(missing problem statement)",
        "",
        "Requirements:",
        "- Fix the issue in the current repository.",
        "- Keep edits minimal and repository-local.",
        "- Reproduce the bug with the named fail-to-pass tests or the closest direct local reproduction before locking in the patch.",
        "- Make the fail-to-pass tests pass before you broaden verification.",
        "- Run the smallest relevant regression checks you can after the fix; do not stop at a plausible but unverified patch.",
        "- Run the most relevant verification command(s) you can identify before finishing.",
        "- Do not create one-off reproduction or scratch test files when the named fail-to-pass tests already cover the bug.",
        "- When a named fail-to-pass test already exists in the repository, treat that existing test as the oracle first; do not add a new `def test_*` or rewrite expected-output / fixture-data literal blocks unless implementation-only changes are already proven insufficient.",
        "- Prefer editing the implementation and existing tests over adding ad hoc helper scripts.",
        "- This checkout uses Windows PowerShell for shell commands. Do not use Unix heredocs or bash-only file-inspection/editing snippets such as `python - <<'PY'`, `cat <<EOF`, or `sed -n`; prefer `read_file` with narrow `startLine`/`endLine` ranges for context and repository edit tools for changes.",
        "- If a large file or tool output is truncated, treat it as partial context rather than a blocker; use `grep` to locate the exact symbol, and if you already know the Python class/function/method name use the `read_file` tool with its `symbol` argument to reread just that body before editing. Otherwise reread only the enclosing function/helper or test block, and do not repeat another broad dump before editing.",
        "- If an edit/apply operation reports an exact-string, line-ending, or no-change mismatch, do not retry exact-string patching; immediately switch to a line-range repository edit, preserve the shown indentation, and inspect a content diff such as `git diff -- <changed file>` or `git diff --function-context -- <changed file>` before verification or final.",
        "- When editing implementation Python files, use the smallest statement or local block edit that fixes the behavior; if you already know the exact Python symbol, reread that class/function/method body with the `read_file` tool and its `symbol` argument before choosing line ranges. Keep `replace_range` start/end lines outside docstring blocks unless documentation is the intended change, and preserve existing function/class headers, decorators, docstring delimiters, and nearby helper definitions.",
        "- Do not paste a full `def` or `class` from inside a neighboring implementation function; if you are not replacing that exact original header, place `replace_range` wholly inside the existing body after its docstring and before the next definition.",
        "- Inside Python functions that already contain nested helper `def`s or sibling `if`/`elif`/`else` branches, keep those existing helper headers and branch scaffolding in place; edit only inside one existing block and do not paste later branch/helper lines after an earlier `return`.",
        "- If a previous broad edit dragged docstring text, helper text, or a neighboring block into executable code, restore that surrounding region from `HEAD` first and then reapply only the minimal statement-level fix inside the intended existing function.",
        "- When editing test files, preserve Python syntax and fixture/data literal boundaries; add or move test functions only at module/class boundaries and run `python -m py_compile` or `ast.parse` on changed tests when possible.",
        "- If local verification fails during import/collection because a dependency or environment component is unavailable, do not keep rerunning the same command before editing; make the required source diff first, then run an available narrow check or report the blocker.",
        "- If you are retrying after a no-diff or step-limit attempt, create an auditable source diff with repository edit tools first, inspect a content diff for each changed file, and only then run verification or finish.",
        "- For parser/formatter/regex/settings URL/migration/system-check fixes, read the likely implementation entry point and at least one downstream consumer, value-conversion path, or error-construction path before editing; do not patch only the first matching line.",
        *(
            [
                "- For a layout-affecting option or kwarg change, inspect both the option entry point and at least one downstream reader, consumer, or test that depends on row/column offsets, ordering, or emitted shape before editing.",
            ]
            if layout_affecting_option_task
            else []
        ),
        *(
            [
                "- For a multi-entry API or behavior-matrix task, inspect the fixed form plus sibling entry forms that should honor the same semantic contract, such as list/array/scalar or singular/plural variants, before editing.",
            ]
            if multi_entry_api_matrix_task
            else []
        ),
        "- Summarize the change and verification result.",
        "- Do not only explain a plan; make the change.",
        "- If the environment uses tool/protocol actions, return exactly one JSON action object per response.",
        "- For one tool call, emit one tool action object.",
        "- For multiple tool calls before more reasoning, emit one batch action object with `type=\"batch\"` and a `steps` array containing up to 3 tool action payloads; they execute serially.",
        "- Do not emit adjacent JSON objects in the same response.",
        "- Do not mix final summaries with tool action payloads in the same response, and do not include empty `summary` placeholders while tool results are still pending; finish only after tool results are returned.",
    ]

    if target_files:
        lines.extend([
            "",
            "High-confidence task files to inspect first:",
            "- These are manifest, traceback, explicit-path, or test-hint derived files; inspect the relevant implementation and nearby assertion/test before relying on retrieval guesses.",
            *_format_bullets(target_files),
        ])

    if semantic_checklist:
        lines.extend([
            "",
            "Structured semantic inspection checklist:",
            "- Before editing, inspect these structured context targets or explicitly rule out why they are irrelevant.",
            "- Patch is incomplete unless each listed target is read, inspected via a narrower symbol/body read, or explicitly ruled out before editing.",
            *_format_bullets(semantic_checklist),
        ])

    if required_changed_files:
        lines.extend([
            "",
            "Required changed files for an acceptable fix:",
            *_format_bullets(required_changed_files),
            "- Treat this list as an acceptance invariant: each listed file must have a minimal non-empty diff before the patch can be accepted.",
            "- When any required file is still untouched, prioritize producing the missing file diffs before broad reads, repeated reads, or semantic polish.",
            "- Use repository edit tools for those diffs; do not use shell-embedded scripts to modify files before the required-file invariant is satisfied.",
            "- Use targeted grep or read_file line ranges for remaining context instead of reading large files again.",
        ])

    if pre_submit_verification_commands:
        lines.extend([
            "",
            "Wrapper pre-submit verification checks that must pass:",
            "- The wrapper runs these checks after a candidate patch; do not spend tool budget running raw wrapper-managed docker/wsl commands manually.",
            *_format_bullets(
                _format_pre_submit_commands_for_prompt(
                    pre_submit_verification_commands
                )[:MAX_VERIFICATION_COMMANDS_DISPLAY]
            ),
        ])

    if verified_findings:
        lines.extend([
            "",
            "Verified semantic findings:",
            *_format_bullets(verified_findings),
        ])

    if implementation_guardrails:
        lines.extend([
            "",
            "Implementation guardrails:",
            *_format_bullets(implementation_guardrails),
        ])

    if retry_instructions:
        lines.extend([
            "",
            "Retry-specific instructions:",
            retry_instructions,
        ])

    if display_verification_commands:
        lines.extend([
            "",
            "Suggested verification commands:",
            "- Treat these as best-effort local checks. If a selector, interpreter, or dependency is unavailable in this checkout, stop retrying that command and patch the required files first.",
            *_format_bullets(display_verification_commands),
        ])

    if display_hints_text:
        lines.extend([
            "",
            "Additional hints:",
            display_hints_text,
        ])

    if fail_to_pass:
        lines.extend([
            "",
            "Fail-to-pass test hints:",
            *_format_bullets(
                _truncate_hint_list(
                    fail_to_pass,
                    "fail-to-pass test hints",
                    max_items=MAX_FAIL_HINTS_DISPLAY,
                ),
            ),
        ])

    if verifier_test_patch_context:
        lines.extend([
            "",
            "Verifier-added fail-to-pass test patch context:",
            "- The wrapper applies this test patch during pre-submit verification; these tests or assertions may not exist in the current checkout before verification.",
            "- If grep/read_file cannot find the named fail-to-pass test in the checkout, use this patch hunk as the verifier oracle instead of treating the test as absent.",
            "```diff",
            verifier_test_patch_context,
            "```",
        ])

    if pass_to_pass:
        if fail_to_pass:
            lines.extend([
                "",
                "Pass-to-pass regression guidance:",
                f"- {len(pass_to_pass)} regression hints are available in the manifest; do not broaden to them until the target fail-to-pass tests pass.",
                "- Once the target tests pass, run only a small nearby regression subset instead of a broad sweep.",
            ])
        else:
            lines.extend([
                "",
                "Pass-to-pass regression hints:",
                *_format_bullets(
                    _truncate_hint_list(
                        pass_to_pass,
                        "pass-to-pass regression hints",
                        max_items=MAX_PASS_HINTS_DISPLAY,
                    ),
                ),
            ])

    return "\n".join(lines).strip() + "\n"


def normalize_prompt_profile(value: Any) -> str:
    text = _coerce_text(value).lower()
    if not text:
        return DEFAULT_PROMPT_PROFILE
    if text in {DEFAULT_PROMPT_PROFILE, RICHER_HINTS_PROMPT_PROFILE}:
        return text
    return DEFAULT_PROMPT_PROFILE


def _coerce_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    return str(value).strip()


def _coerce_text_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        return [text] if text else []
    if isinstance(value, list):
        result: list[str] = []
        for item in value:
            text = _coerce_text(item)
            if text:
                result.append(text)
        return result
    text = _coerce_text(value)
    return [text] if text else []


def normalize_semantic_inspection_hints(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        value = {}
    hints = value.get("hints") if isinstance(value.get("hints"), dict) else value
    return {
        "entryPaths": _coerce_text_list(
            hints.get("entryPaths") or hints.get("entry_paths")
        ),
        "testOraclePaths": _coerce_text_list(
            hints.get("testOraclePaths") or hints.get("test_oracle_paths")
        ),
        "oracleNames": _coerce_text_list(
            hints.get("oracleNames") or hints.get("oracle_names")
        ),
        "symbolLikeNames": _coerce_text_list(
            hints.get("symbolLikeNames") or hints.get("symbol_like_names")
        ),
        "constants": _coerce_text_list(hints.get("constants")),
        "downstreamTargets": _coerce_text_list(
            hints.get("downstreamTargets") or hints.get("downstream_targets")
        ),
        "verifierPatchContextPresent": bool(
            hints.get("verifierPatchContextPresent")
            or hints.get("verifier_patch_context_present")
        ),
    }


def normalize_semantic_inspection_neighborhood(value: Any) -> list[dict[str, str]]:
    if isinstance(value, dict):
        items = value.get("items")
    else:
        items = value
    if not isinstance(items, list):
        return []

    result: list[dict[str, str]] = []
    seen: set[tuple[str, str, str, str]] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        resolved_path = _coerce_text(
            item.get("resolvedPath")
            or item.get("resolved_path")
            or item.get("path")
        )
        reason = _coerce_text(item.get("reason"))
        raw_source_hint = item.get("sourceHint") or item.get("source_hint")
        raw_source = item.get("source")
        source_hint = _coerce_text(raw_source_hint or raw_source)
        origin = _coerce_text(item.get("origin") or (raw_source if raw_source_hint else ""))
        detail = _coerce_text(item.get("detail"))
        if not resolved_path:
            continue
        key = (resolved_path, reason, source_hint, origin)
        if key in seen:
            continue
        seen.add(key)
        result.append({
            "resolvedPath": resolved_path,
            "reason": reason,
            "sourceHint": source_hint,
            "origin": origin,
            "detail": detail,
        })
    return result


def build_semantic_inspection_checklist(
    *,
    hints: dict[str, Any],
    neighborhood: list[dict[str, str]],
) -> list[str]:
    categories: list[list[str]] = [
        [f"entry path: {path}" for path in hints.get("entryPaths", [])],
        [f"test oracle: {path}" for path in hints.get("testOraclePaths", [])],
    ]

    semantic_neighbors: list[str] = []
    for item in neighborhood:
        path = item.get("resolvedPath", "")
        if not path:
            continue
        reason = item.get("reason", "")
        source_hint = item.get("sourceHint", "")
        origin = item.get("origin", "")
        detail_parts = [part for part in [reason, source_hint, origin] if part]
        detail = f" ({'; '.join(detail_parts)})" if detail_parts else ""
        semantic_neighbors.append(f"semantic neighbor: {path}{detail}")
    categories.append(semantic_neighbors)

    categories.extend([
        [f"downstream check: {target}" for target in hints.get("downstreamTargets", [])],
        [f"assertion/test name: {name}" for name in hints.get("oracleNames", [])],
        [f"symbol/function name: {name}" for name in hints.get("symbolLikeNames", [])],
        [f"expected value/constant: {value}" for value in hints.get("constants", [])],
    ])
    if hints.get("verifierPatchContextPresent"):
        categories.append([
            "verifier-added test patch context is the oracle if the test is absent locally"
        ])

    selected: list[str] = []
    for category in categories:
        if len(selected) >= MAX_SEMANTIC_CHECKLIST_ITEMS:
            break
        for item in category:
            if item not in selected:
                selected.append(item)
                break

    for category in categories:
        if len(selected) >= MAX_SEMANTIC_CHECKLIST_ITEMS:
            break
        for item in category:
            if item in selected:
                continue
            selected.append(item)
            if len(selected) >= MAX_SEMANTIC_CHECKLIST_ITEMS:
                break

    return _dedupe_strings(selected)[:MAX_SEMANTIC_CHECKLIST_ITEMS]


def looks_like_layout_affecting_option_task(
    *,
    problem_statement: str,
    hints_text: str,
    verified_findings: list[str],
) -> bool:
    combined = _build_semantic_trigger_text(
        problem_statement,
        verified_findings=verified_findings,
    )
    if not combined:
        return False

    option_terms = (
        "option",
        "options",
        "kwarg",
        "kwargs",
        "keyword",
        "keywords",
        "parameter",
        "parameters",
        "argument",
        "arguments",
        "unexpected keyword argument",
    )
    layout_terms = (
        "layout",
        "offset",
        "offsets",
        "row",
        "rows",
        "column",
        "columns",
        "shape",
        "ordering",
        "header",
        "headers",
        "table",
    )
    return _contains_any_semantic_trigger_terms(
        combined,
        option_terms,
    ) and _contains_any_semantic_trigger_terms(
        combined,
        layout_terms,
    )


def looks_like_multi_entry_api_matrix_task(
    *,
    problem_statement: str,
    hints_text: str,
    verified_findings: list[str],
) -> bool:
    combined = _build_semantic_trigger_text(
        problem_statement,
        verified_findings=verified_findings,
    )
    if not combined:
        return False

    explicit_multi_entry_cues = (
        "same contract",
        "same semantic contract",
        "sibling form",
        "sibling forms",
        "sibling entry",
        "sibling entries",
        "input representation",
        "input representations",
        "multiple forms",
        "multiple input forms",
        "multiple representations",
        "both forms",
        "both input forms",
        "behave consistently",
        "consistent behavior",
        "all honor the same contract",
        "remain uncovered",
    )
    api_terms = (
        "api",
        "input",
        "inputs",
        "argument",
        "arguments",
        "parameter",
        "parameters",
        "kwarg",
        "kwargs",
        "accept",
        "accepts",
        "entry",
        "entries",
        "representation",
        "representations",
        "form",
        "forms",
        "variant",
        "variants",
        "shape",
    )
    normalized_tokens = set(combined.split())
    form_tags = _extract_multi_entry_form_tags(combined)
    if len(form_tags) < 2:
        return False

    has_explicit_multi_entry_cue = _contains_any_semantic_trigger_terms(
        combined,
        explicit_multi_entry_cues,
    )
    has_api_context = _contains_any_semantic_trigger_terms(combined, api_terms)
    scalar_tag_is_single_only = (
        "scalar" in form_tags
        and "single" in normalized_tokens
        and "scalar" not in normalized_tokens
        and "singular" not in normalized_tokens
    )
    if scalar_tag_is_single_only and not has_explicit_multi_entry_cue:
        return False

    return has_explicit_multi_entry_cue or has_api_context


def _build_semantic_trigger_text(
    problem_statement: str,
    *,
    verified_findings: list[str],
) -> str:
    structured_parts = [
        problem_statement,
        *verified_findings,
    ]
    return _normalize_semantic_trigger_text(" ".join(structured_parts))


def _normalize_semantic_trigger_text(text: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()
    return re.sub(r"\s+", " ", normalized)


def _contains_any_semantic_trigger_terms(text: str, terms: tuple[str, ...]) -> bool:
    if not text:
        return False
    token_set = set(text.split())
    padded_text = f" {text} "
    for term in terms:
        normalized_term = _normalize_semantic_trigger_text(term)
        if not normalized_term:
            continue
        if " " in normalized_term:
            if f" {normalized_term} " in padded_text:
                return True
            continue
        if normalized_term in token_set:
            return True
    return False


def _extract_multi_entry_form_tags(text: str) -> list[str]:
    tokens = set(part for part in text.split() if part)
    tags: list[str] = []
    if {"scalar", "single"} & tokens:
        tags.append("scalar")
    if {"singular"} & tokens:
        tags.append("singular")
    if {"plural", "plurals"} & tokens:
        tags.append("plural")
    if {"list", "lists"} & tokens:
        tags.append("list")
    if {"array", "arrays", "ndarray", "ndarrays", "numpy"} & tokens:
        tags.append("array")
    if {"tuple", "tuples"} & tokens:
        tags.append("tuple")
    if {"iterable", "iterables", "sequence", "sequences", "vector", "vectors"} & tokens:
        tags.append("sequence")
    return tags


def _format_bullets(items: list[str]) -> list[str]:
    return [f"- {item}" for item in items]


def _truncate_hint_list(items: list[str], label: str, *, max_items: int) -> list[str]:
    if len(items) <= max_items:
        return items
    hidden = len(items) - max_items
    return items[:max_items] + [f"... and {hidden} more {label} from the manifest."]


def format_verifier_test_patch_context(
    test_patch: str,
    *,
    fail_to_pass: list[str],
) -> str:
    patch_text = test_patch.strip()
    if not patch_text:
        return ""

    selected_lines = _select_verifier_test_patch_context_lines(
        patch_text.splitlines(),
        fail_to_pass=fail_to_pass,
    )
    if not selected_lines:
        selected_lines = patch_text.splitlines()

    return _truncate_verifier_test_patch_context(selected_lines)


def _format_verifier_test_patch_context(
    test_patch: str,
    *,
    fail_to_pass: list[str],
) -> str:
    return format_verifier_test_patch_context(
        test_patch,
        fail_to_pass=fail_to_pass,
    )


def _select_verifier_test_patch_context_lines(
    patch_lines: list[str],
    *,
    fail_to_pass: list[str],
) -> list[str]:
    fail_paths = _extract_fail_to_pass_test_paths(fail_to_pass)
    fail_names = _extract_fail_to_pass_test_names(fail_to_pass)
    selected: list[str] = []
    current_header: list[str] = []
    current_hunk: list[str] = []
    current_file = ""

    def flush_hunk() -> None:
        nonlocal current_hunk
        if not current_hunk:
            return
        hunk_text = "\n".join([*current_header, *current_hunk])
        if (
            _patch_path_matches_any(current_file, fail_paths)
            or any(name in hunk_text for name in fail_names)
            or _hunk_adds_test_function(current_hunk)
        ):
            if selected:
                selected.append("")
            selected.extend([*current_header, *current_hunk])
        current_hunk = []

    for line in patch_lines:
        if line.startswith("diff --git "):
            flush_hunk()
            current_header = [line]
            current_file = _extract_diff_git_path(line)
            continue

        if line.startswith(("--- ", "+++ ")):
            if line.startswith("+++ "):
                current_file = _extract_patch_header_path(line) or current_file
            current_header.append(line)
            continue

        if line.startswith("@@"):
            flush_hunk()
            current_hunk = [line]
            continue

        if current_hunk:
            current_hunk.append(line)
        elif current_header:
            current_header.append(line)

    flush_hunk()
    return selected


def _truncate_verifier_test_patch_context(lines: list[str]) -> str:
    truncated_lines = lines[:MAX_VERIFIER_TEST_PATCH_CONTEXT_LINES]
    text = "\n".join(truncated_lines).strip()
    if len(text) > MAX_VERIFIER_TEST_PATCH_CONTEXT_CHARS:
        text = text[:MAX_VERIFIER_TEST_PATCH_CONTEXT_CHARS].rstrip()

    was_truncated = (
        len(lines) > len(truncated_lines)
        or len("\n".join(lines)) > len(text)
    )
    if was_truncated:
        text += "\n... verifier-added test patch context truncated for focus."
    return text


def _extract_fail_to_pass_test_paths(fail_to_pass: list[str]) -> list[str]:
    paths: list[str] = []
    for hint in fail_to_pass:
        normalized = hint.strip().replace("\\", "/")
        if ".py" in normalized:
            file_path = normalized.split("::", 1)[0]
            if file_path.endswith(".py"):
                paths.append(file_path)
            continue

        parsed = _normalize_test_hint(normalized)
        if parsed and parsed.get("file_path"):
            paths.append(parsed["file_path"])
    return _dedupe_strings(paths)


def _extract_fail_to_pass_test_names(fail_to_pass: list[str]) -> list[str]:
    names: list[str] = []
    for hint in fail_to_pass:
        normalized = hint.strip()
        if "::" in normalized:
            for part in normalized.split("::")[1:]:
                cleaned = re.sub(r"\[[^\]]+\]$", "", part.strip())
                if cleaned.startswith("test"):
                    names.append(cleaned)
        names.extend(re.findall(r"\btest[A-Za-z0-9_]+\b", normalized))
    return _dedupe_strings(names)


def _extract_diff_git_path(line: str) -> str:
    try:
        parts = shlex.split(line.strip())
    except ValueError:
        parts = []
    if len(parts) >= 4 and parts[0:2] == ["diff", "--git"]:
        return _normalize_patch_path(parts[3])

    match = re.match(r"diff --git a/(.*?) b/(.*)$", line.strip())
    if not match:
        return ""
    return _normalize_patch_path(match.group(2))


def _extract_patch_header_path(line: str) -> str:
    try:
        parts = shlex.split(line.strip())
    except ValueError:
        parts = line.strip().split(maxsplit=1)
    if len(parts) != 2:
        return ""
    return _normalize_patch_path(parts[1])


def _normalize_patch_path(path: str) -> str:
    path = path.strip().strip('"').replace("\\", "/")
    if path == "/dev/null":
        return ""
    return re.sub(r"^[ab]/", "", path)


def _patch_path_matches_any(path: str, candidates: list[str]) -> bool:
    normalized = path.strip().replace("\\", "/")
    if not normalized:
        return False
    return any(
        normalized == candidate
        or normalized.endswith(f"/{candidate}")
        or candidate.endswith(f"/{normalized}")
        for candidate in candidates
    )


def _hunk_adds_test_function(hunk: list[str]) -> bool:
    return any(
        re.match(r"\+\s*def\s+test[A-Za-z0-9_]+\s*\(", line)
        for line in hunk
    )


def _truncate_additional_hints_with_profile(
    hints_text: str,
    *,
    prompt_profile: str,
) -> str:
    text = hints_text.strip()
    if not text:
        return ""

    if prompt_profile == RICHER_HINTS_PROMPT_PROFILE:
        max_lines = RICHER_HINTS_MAX_ADDITIONAL_HINT_LINES
        max_chars = RICHER_HINTS_MAX_ADDITIONAL_HINT_CHARS
    else:
        max_lines = MAX_ADDITIONAL_HINT_LINES
        max_chars = MAX_ADDITIONAL_HINT_CHARS

    lines = text.splitlines()
    truncated_lines = lines[:max_lines]
    truncated_text = "\n".join(truncated_lines).strip()

    if len(truncated_text) > max_chars:
        truncated_text = truncated_text[:max_chars].rstrip()

    was_truncated = len(lines) > max_lines or len(text) > len(truncated_text)
    if was_truncated:
        truncated_text += "\n... additional issue discussion truncated for focus."

    return truncated_text


def _truncate_additional_hints(
    hints_text: str,
    *,
    prompt_profile: str = DEFAULT_PROMPT_PROFILE,
) -> str:
    return _truncate_additional_hints_with_profile(
        hints_text,
        prompt_profile=prompt_profile,
    )


def _resolve_prompt_verification_commands(
    *,
    explicit_commands: list[str],
    fail_to_pass: list[str],
    pass_to_pass: list[str],
    prompt_profile: str,
) -> list[str]:
    if prompt_profile != RICHER_HINTS_PROMPT_PROFILE:
        return []

    if explicit_commands:
        return _normalize_explicit_verification_commands(
            explicit_commands
        )[:MAX_VERIFICATION_COMMANDS_DISPLAY]

    commands = [
        *build_pytest_commands_from_hints(fail_to_pass),
        *build_pytest_commands_from_hints(pass_to_pass),
    ]
    return _dedupe_strings(commands)[:MAX_VERIFICATION_COMMANDS_DISPLAY]


def _normalize_explicit_verification_commands(commands: list[str]) -> list[str]:
    normalized: list[str] = []
    for command in commands:
        text = command.strip()
        if not text:
            continue
        normalized_runtests = _normalize_external_windows_runtests_command(text)
        if normalized_runtests:
            text = normalized_runtests
        normalized.append(text)
    return _dedupe_strings(normalized)


def _normalize_external_windows_runtests_command(command: str) -> str:
    if not WINDOWS_PYTHON_RUNTESTS_PATTERN.match(command):
        return ""
    match = RUNTESTS_COMMAND_PATTERN.search(command)
    if not match:
        return ""
    return "python tests/runtests.py" + match.group("rest").replace("\\", "/")


def _format_pre_submit_commands_for_prompt(commands: list[str]) -> list[str]:
    return [
        _format_pre_submit_command_for_prompt(command)
        for command in commands
        if command.strip()
    ]


def _format_pre_submit_command_for_prompt(command: str) -> str:
    text = re.sub(r"\s+", " ", command.strip())
    if _looks_wrapper_managed_command(text):
        extracted = _extract_inner_test_command(text)
        if extracted:
            return (
                "wrapper-managed pre-submit: "
                + extracted
                + " (runs automatically after patch export)"
            )
        return "wrapper-managed pre-submit command (runs automatically after patch export)"
    return text


def _looks_wrapper_managed_command(command: str) -> bool:
    lowered = command.lower()
    return (
        "docker run" in lowered
        or "wsl -d " in lowered
        or "/candidate" in lowered
        or "/tmp/swebench-test.patch" in lowered
    )


def _extract_inner_test_command(command: str) -> str:
    for pattern in (
        re.compile(r"\bpython\s+tests[\\/]runtests\.py\b", re.IGNORECASE),
        re.compile(r"\bpython\s+-m\s+pytest\b", re.IGNORECASE),
        re.compile(r"\bpytest\b", re.IGNORECASE),
    ):
        match = pattern.search(command)
        if not match:
            continue
        segment = _extract_safe_test_command_segment(command, match.start())
        if segment:
            return segment.replace("\\", "/")
    return ""


def _extract_safe_test_command_segment(command: str, start: int) -> str:
    segment, tail = _scan_command_segment(command[start:])
    if not segment:
        return ""
    if _tail_starts_with_shell_control(tail):
        return ""
    normalized = re.sub(r"\s+", " ", segment).strip()
    if not normalized:
        return ""
    try:
        tokens = shlex.split(normalized, posix=True)
    except ValueError:
        return ""
    if not _is_allowed_test_command_tokens(tokens):
        return ""
    return normalized


def _scan_command_segment(text: str) -> tuple[str, str]:
    quote: str | None = None
    escaped = False
    result: list[str] = []
    for index, character in enumerate(text):
        if escaped:
            result.append(character)
            escaped = False
            continue
        if character == "\\":
            result.append(character)
            escaped = True
            continue
        if quote:
            if character == quote:
                quote = None
            result.append(character)
            continue
        if character in {"'", '"'}:
            if result and not text[index + 1 :].strip().strip("'\""):
                return "".join(result).strip(), text[index:]
            quote = character
            result.append(character)
            continue
        if character in {";", "|", "&", "<", ">"}:
            return "".join(result).strip(), text[index:]
        result.append(character)
    return "".join(result).strip(), ""


def _tail_starts_with_shell_control(tail: str) -> bool:
    stripped = tail.strip()
    if not stripped:
        return False
    stripped = stripped.lstrip("'\"")
    return bool(stripped) and stripped[0] in {";", "|", "&", "<", ">"}


def _is_allowed_test_command_tokens(tokens: list[str]) -> bool:
    if len(tokens) < 2:
        return False
    if tokens[:2] == ["python", "tests/runtests.py"]:
        return all(_is_safe_test_token(token) for token in tokens[2:])
    if tokens[:3] == ["python", "-m", "pytest"]:
        return all(_is_safe_test_token(token) for token in tokens[3:])
    if tokens[0] == "pytest":
        return all(_is_safe_test_token(token) for token in tokens[1:])
    return False


def _is_safe_test_token(token: str) -> bool:
    if not token:
        return False
    return not any(character in token for character in [";", "|", "&", "<", ">", "`", "$", "\n", "\r"])


def build_pytest_commands_from_hints(hints: list[str]) -> list[str]:
    if not hints:
        return []

    node_ids: list[str] = []
    file_keywords: dict[str, list[str]] = {}
    keyword_scopes: dict[tuple[str, str], list[str]] = {}

    for hint in hints:
        normalized = _normalize_test_hint(hint)
        if not normalized:
            continue

        if normalized["kind"] == "nodeid":
            node_ids.append(normalized["node_id"])
            continue

        file_path = normalized["file_path"]
        test_name = normalized["test_name"]
        existing_names = file_keywords.get(file_path, [])
        if test_name not in existing_names:
            existing_names.append(test_name)
        file_keywords[file_path] = existing_names

        class_name = normalized.get("class_name")
        keyword_scope = normalized.get("keyword_scope")
        if not class_name or not keyword_scope:
            continue

        scope_key = (keyword_scope, class_name)
        scoped_names = keyword_scopes.get(scope_key, [])
        if test_name not in scoped_names:
            scoped_names.append(test_name)
        keyword_scopes[scope_key] = scoped_names

    commands: list[str] = []
    for chunk in _chunk_list(_dedupe_strings(node_ids), MAX_NODE_IDS_PER_VERIFICATION_COMMAND):
        if not chunk:
            continue
        commands.append(f"python -m pytest -xvs {' '.join(chunk)}")

    for file_path, test_names in file_keywords.items():
        command = (
            f'python -m pytest -xvs {file_path} -k "'
            + " or ".join(test_names[:MAX_KEYWORDS_PER_VERIFICATION_COMMAND])
            + '"'
        )
        commands.append(command)

    for (keyword_scope, class_name), test_names in keyword_scopes.items():
        keyword_filter = _build_keyword_filter(
            class_name=class_name,
            test_names=test_names[:MAX_KEYWORDS_PER_VERIFICATION_COMMAND],
        )
        commands.append(
            f'python -m pytest -xvs {keyword_scope} -k "{keyword_filter}"'
        )

    return commands


def _normalize_test_hint(hint: str) -> dict[str, str] | None:
    text = hint.strip().replace("\\", "/")
    if not text:
        return None

    if ".py::" in text:
        return {
            "kind": "nodeid",
            "node_id": _strip_pytest_param_suffix(text),
        }

    match = UNITTEST_HINT_PATTERN.match(text)
    if not match:
        return None

    module = match.group("module")
    test_name = match.group("test_name")
    class_name = match.group("class_name")
    return {
        "kind": "file-keyword",
        "file_path": _module_to_test_file_path(module),
        "module": module,
        "test_name": test_name,
        "class_name": class_name,
        "keyword_scope": _module_to_keyword_scope(module),
    }


def normalize_test_hint(hint: str) -> dict[str, str] | None:
    return _normalize_test_hint(hint)


def _strip_pytest_param_suffix(node_id: str) -> str:
    file_path, _, test_path = node_id.partition("::")
    if not test_path:
        return node_id
    parts = test_path.split("::")
    parts[-1] = re.sub(r"\[[^\]]+\]$", "", parts[-1])
    return file_path + "::" + "::".join(parts)


def _module_to_test_file_path(module: str) -> str:
    normalized = module.strip().replace("\\", "/")
    if not normalized:
        return "tests/unknown.py"

    if _has_repo_root_tests_prefix_shape(normalized):
        return f"tests/{normalized.replace('.', '/')}.py"

    if normalized == "tests":
        return "tests.py"

    if normalized.startswith("tests."):
        return f"{normalized.replace('.', '/')}.py"

    if normalized.endswith(".tests"):
        return f"{normalized.replace('.', '/')}.py"

    if ".tests." in normalized:
        return f"{normalized.replace('.', '/')}.py"

    return f"tests/{normalized.replace('.', '/')}.py"


def _module_to_keyword_scope(module: str) -> str:
    normalized = module.strip().replace("\\", "/")
    if not normalized:
        return "tests"

    if _has_repo_root_tests_prefix_shape(normalized):
        return f"tests/{normalized.split('.')[0]}/tests"

    segments = [segment for segment in normalized.split(".") if segment]
    if not segments:
        return "tests"

    if segments[0] == "tests":
        return "tests"

    if "tests" in segments:
        tests_index = segments.index("tests")
        return "/".join(segments[:tests_index + 1])

    return "tests"


def _has_repo_root_tests_prefix_shape(module: str) -> bool:
    segments = [segment for segment in module.split(".") if segment]
    if len(segments) < 2 or segments[0] == "tests" or segments[1] != "tests":
        return False

    top_level = segments[0]
    return top_level.endswith("_tests") or top_level in REPO_ROOT_TEST_PACKAGES


def _build_keyword_filter(*, class_name: str, test_names: list[str]) -> str:
    if not test_names:
        return class_name

    if len(test_names) == 1:
        return f"{class_name} and {test_names[0]}"

    return f'{class_name} and ({" or ".join(test_names)})'


def _chunk_list(values: list[str], chunk_size: int) -> list[list[str]]:
    if chunk_size <= 0:
        return [values]
    return [
        values[index:index + chunk_size]
        for index in range(0, len(values), chunk_size)
    ]


def _dedupe_strings(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result
