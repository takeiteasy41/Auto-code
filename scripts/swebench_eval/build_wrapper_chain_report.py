from __future__ import annotations

import argparse
import json
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any


STAGE_ORDER = [
    "success",
    "official_semantic_failure",
    "pre_submit_failure",
    "patch_acceptance_gate",
    "safety_or_shape_gate",
    "edit_not_materialized",
    "model_transport",
    "tool_protocol_or_budget",
    "verification_environment_block",
    "agent_no_patch",
    "unknown",
]

RETRIEVAL_QUERY_MODES = {"clean_query", "full_task_fallback"}
RETRIEVAL_QUERY_MODE_KEYS = [
    "retrieval_query_mode",
    "task_context_retrieval_query_mode",
    "context_retrieval_query_mode",
]
RETRIEVAL_QUERY_CONTAINER_KEYS = [
    "task_context_surface_summary",
    "taskContextSurfaceSummary",
    "context_summary",
    "contextSummary",
]
SESSION_PATH_KEYS = [
    "latest_attempt_session_path",
    "latest_attempt_source_session_path",
    "session_path",
    "source_session_path",
]


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build a chain-stage diagnostic report from SWE-bench wrapper artifacts."
    )
    parser.add_argument(
        "--output-root",
        action="append",
        required=True,
        help="Wrapper output root. May be passed more than once. If the root is a merged summary, shard output_roots are used.",
    )
    parser.add_argument(
        "--official-report",
        default="",
        help="Optional SWE-bench official aggregate report JSON.",
    )
    parser.add_argument("--out-json", required=True)
    parser.add_argument("--out-md", required=True)
    args = parser.parse_args()

    roots = expand_output_roots([Path(p) for p in args.output_root])
    official = read_json(Path(args.official_report)) if args.official_report else {}
    metas = load_meta_records(roots)
    report = build_report(roots=roots, metas=metas, official=official)

    out_json = Path(args.out_json)
    out_md = Path(args.out_md)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    out_md.write_text(render_markdown(report), encoding="utf-8")
    print(json.dumps({"out_json": str(out_json), "out_md": str(out_md)}, ensure_ascii=False))
    return 0


def expand_output_roots(roots: list[Path]) -> list[Path]:
    expanded: list[Path] = []
    for root in roots:
        summary_path = root / "summary.json"
        if summary_path.exists():
            summary = read_json(summary_path)
            for output_root in summary.get("output_roots") or []:
                output_path = Path(output_root)
                if output_path.exists():
                    expanded.append(output_path)
        if root.exists():
            expanded.append(root)
    return unique_paths(expanded)


def unique_paths(paths: list[Path]) -> list[Path]:
    seen: set[str] = set()
    result: list[Path] = []
    for path in paths:
        key = str(path.resolve())
        if key in seen:
            continue
        seen.add(key)
        result.append(path)
    return result


def load_meta_records(roots: list[Path]) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    seen_instances: set[str] = set()
    for root in roots:
        for meta_path in sorted(root.glob("*/meta.json")):
            meta = read_json(meta_path)
            instance_id = meta.get("instance_id")
            if not instance_id or instance_id in seen_instances:
                continue
            seen_instances.add(instance_id)
            meta["_meta_path"] = str(meta_path)
            records.append(meta)
    return records


def build_report(
    *, roots: list[Path], metas: list[dict[str, Any]], official: dict[str, Any]
) -> dict[str, Any]:
    official_status = official_status_by_instance(official)
    instances = []
    for meta in sorted(metas, key=lambda item: item.get("instance_id") or ""):
        instance_id = meta.get("instance_id")
        instance_official_status = official_status.get(instance_id) or meta.get("official_status")
        stage = classify_instance(meta, instance_official_status)
        wrapper_accepted = bool_field(meta, "wrapper_accepted", "patch_accepted")
        prediction_submitted = bool_field(
            meta,
            "prediction_submitted",
            "prediction_emitted",
            fallback=bool(meta.get("prediction_record")),
        )
        pre_submit_passed = bool_field(
            meta,
            "pre_submit_passed",
            fallback=pre_submit_results_passed(meta),
        )
        hard_gate_count = int_field(
            meta,
            "hard_gate_count",
            fallback=len(meta.get("patch_acceptance_errors") or []),
        )
        shadow_warning_count = int_field(
            meta,
            "shadow_warning_count",
            fallback=len(meta.get("patch_acceptance_shadow_warnings") or []),
        )
        shadow_gate_count = int_field(
            meta,
            "shadow_gate_count",
            fallback=shadow_warning_count,
        )
        patch_present = bool(meta.get("patch_path"))
        patch_acceptance_hard_passed = bool_field(
            meta,
            "patch_acceptance_hard_passed",
            fallback=(
                patch_present
                and hard_gate_count == 0
                and not patch_export_failed(meta)
            ),
        )
        patch_acceptance_shadow_only = bool_field(
            meta,
            "patch_acceptance_shadow_only",
            fallback=patch_acceptance_hard_passed and shadow_warning_count > 0,
        )
        test_only_patch = bool_field(meta, "test_only_patch")
        wrapper_official_mismatch = wrapper_official_mismatch_for(
            wrapper_accepted=wrapper_accepted,
            prediction_submitted=prediction_submitted,
            official_status=instance_official_status,
        )
        retrieval_query_mode, retrieval_query_mode_source = (
            retrieval_query_mode_with_source(meta)
        )
        pre_submit_passed_for_submitted = (
            pre_submit_passed and prediction_submitted
        )
        instances.append(
            {
                "instance_id": instance_id,
                "stage": stage,
                "status": meta.get("status"),
                "wrapper_outcome": meta.get("wrapper_outcome"),
                "attempt_count": meta.get("attempt_count"),
                "semantic_attempt_count": first_int(meta, ["semantic_attempt_count"]),
                "transport_attempt_count": first_int(
                    meta,
                    ["transport_attempt_count", "model_transport_error_count"],
                ),
                "transport_only_error_count": first_int(
                    meta,
                    ["transport_only_error_count", "transport_only_attempt_count"],
                ),
                "transport_retry_count": first_int(
                    meta,
                    [
                        "transport_retry_count",
                        "transport_only_error_count",
                        "transport_only_attempt_count",
                    ],
                ),
                "transport_retry_exhausted": bool(meta.get("transport_retry_exhausted")),
                "patch_present": patch_present,
                "prediction_emitted": bool(meta.get("prediction_emitted")),
                "prediction_submitted": prediction_submitted,
                "wrapper_accepted": wrapper_accepted,
                "pre_submit_status": pre_submit_status_from_meta(meta),
                "pre_submit_passed": pre_submit_passed,
                "pre_submit_passed_for_submitted": pre_submit_passed_for_submitted,
                "patch_acceptance_hard_passed": patch_acceptance_hard_passed,
                "patch_acceptance_shadow_only": patch_acceptance_shadow_only,
                "hard_gate_count": hard_gate_count,
                "shadow_warning_count": shadow_warning_count,
                "shadow_gate_count": shadow_gate_count,
                "official_status": instance_official_status,
                "wrapper_official_mismatch": wrapper_official_mismatch,
                "test_only_patch": test_only_patch,
                "implementation_changed": bool_field(meta, "implementation_changed"),
                "test_files_changed": meta.get("test_files_changed") or [],
                "implementation_files_changed": meta.get("implementation_files_changed") or [],
                "diagnostic_shell_before_diff_count": int_field(
                    meta,
                    "diagnostic_shell_before_diff_count",
                ),
                "verification_shell_blocked_before_diff_count": int_field(
                    meta,
                    "verification_shell_blocked_before_diff_count",
                ),
                "retrieval_query_mode": retrieval_query_mode,
                "retrieval_query_mode_source": retrieval_query_mode_source,
                "diagnostic_flags": meta.get("effective_diagnostic_flags")
                or meta.get("diagnostic_flags")
                or [],
                "patch_acceptance_errors": meta.get("patch_acceptance_errors") or [],
                "patch_acceptance_shadow_warnings": (
                    meta.get("patch_acceptance_shadow_warnings") or []
                ),
                "patch_acceptance_diagnostics": meta.get("patch_acceptance_diagnostics") or [],
                "patch_acceptance_shadow_diagnostics": (
                    meta.get("patch_acceptance_shadow_diagnostics") or []
                ),
                "dominant_evidence": dominant_evidence(meta),
                "meta_path": meta.get("_meta_path"),
            }
        )

    stage_counts = Counter(item["stage"] for item in instances)
    status_counts = Counter(item["status"] for item in instances)
    outcome_counts = Counter(item["wrapper_outcome"] for item in instances)
    flag_counts = Counter(flag for item in instances for flag in item["diagnostic_flags"])
    official_counts = Counter(item["official_status"] or "not_submitted" for item in instances)
    retrieval_query_mode_source_counts = Counter(
        item.get("retrieval_query_mode_source") or "unknown"
        for item in instances
    )
    clean_query_used_count = sum(
        1 for item in instances if item.get("retrieval_query_mode") == "clean_query"
    )
    full_task_fallback_count = sum(
        1 for item in instances if item.get("retrieval_query_mode") == "full_task_fallback"
    )
    attempt_accounting = {
        "attempt_count": sum_int(item.get("attempt_count") for item in instances),
        "semantic_attempt_count": sum_int(
            item.get("semantic_attempt_count") for item in instances
        ),
        "transport_attempt_count": sum_int(
            item.get("transport_attempt_count") for item in instances
        ),
        "transport_only_error_count": sum_int(
            item.get("transport_only_error_count") for item in instances
        ),
        "transport_retry_count": sum_int(
            item.get("transport_retry_count") for item in instances
        ),
        "transport_retry_exhausted_count": sum(
            1 for item in instances if item.get("transport_retry_exhausted")
        ),
    }
    pre_submit_passed_count = sum(
        1 for item in instances if item["pre_submit_passed"]
    )
    pre_submit_passed_for_submitted_count = sum(
        1 for item in instances if item["pre_submit_passed_for_submitted"]
    )
    aggregate_counts = {
        "wrapper_accepted_count": sum(1 for item in instances if item["wrapper_accepted"]),
        "prediction_submitted_count": sum(
            1 for item in instances if item["prediction_submitted"]
        ),
        "pre_submit_passed_count": pre_submit_passed_count,
        "pre_submit_passed_count_any": pre_submit_passed_count,
        "pre_submit_passed_for_submitted_count": (
            pre_submit_passed_for_submitted_count
        ),
        "official_resolved_count": official_counts.get("resolved", 0),
        "wrapper_official_mismatch_count": sum(
            1 for item in instances if item["wrapper_official_mismatch"]
        ),
        "clean_query_used_count": clean_query_used_count,
        "full_task_fallback_count": full_task_fallback_count,
        "full_task_fallback_rate": round(
            full_task_fallback_count / len(instances),
            4,
        ) if instances else 0.0,
        "shadow_only_submitted_count": sum(
            1 for item in instances
            if item["patch_acceptance_shadow_only"] and item["prediction_submitted"]
        ),
        "shadow_only_official_resolved_count": sum(
            1 for item in instances
            if item["patch_acceptance_shadow_only"] and item["official_status"] == "resolved"
        ),
        "shadow_only_official_unresolved_count": sum(
            1 for item in instances
            if item["patch_acceptance_shadow_only"] and item["official_status"] == "unresolved"
        ),
        "test_only_patch_count": sum(1 for item in instances if item["test_only_patch"]),
        "test_only_submitted_count": sum(
            1 for item in instances
            if item["test_only_patch"] and item["prediction_submitted"]
        ),
        "test_only_official_resolved_count": sum(
            1 for item in instances
            if item["test_only_patch"] and item["official_status"] == "resolved"
        ),
        "test_only_official_unresolved_count": sum(
            1 for item in instances
            if item["test_only_patch"] and item["official_status"] == "unresolved"
        ),
    }

    return {
        "autocode_report_schema_version": "min_invasive_v1_2",
        "output_roots": [str(root) for root in roots],
        "total": len(instances),
        "stage_counts": order_counter(stage_counts, STAGE_ORDER),
        "status_counts": dict(status_counts),
        "wrapper_outcome_counts": dict(outcome_counts),
        "official_counts": dict(official_counts),
        "diagnostic_flag_counts": dict(flag_counts.most_common()),
        "retrieval_query_mode_source_counts": dict(
            retrieval_query_mode_source_counts
        ),
        **aggregate_counts,
        "hard_gate_counts": dict(gate_counts(instances, "patch_acceptance_diagnostics")),
        "shadow_gate_counts": dict(gate_counts(
            instances,
            "patch_acceptance_shadow_diagnostics",
            fallback_key="patch_acceptance_shadow_warnings",
        )),
        "attempt_accounting": attempt_accounting,
        "instances": instances,
        "stage_samples": stage_samples(instances),
        "official_report_present": bool(official),
    }


def official_status_by_instance(official: dict[str, Any]) -> dict[str, str]:
    if not isinstance(official, dict):
        return {}
    mapping: dict[str, str] = {}
    for instance_id in list_values(official, ["resolved_ids", "resolved_instance_ids"]):
        mapping[instance_id] = "resolved"
    for instance_id in list_values(official, ["unresolved_ids", "unresolved_instance_ids"]):
        mapping[instance_id] = "unresolved"
    for instance_id in list_values(official, ["error_ids", "error_instance_ids"]):
        mapping[instance_id] = "error"
    for instance_id in list_values(official, ["incomplete_ids", "incomplete_instance_ids"]):
        mapping.setdefault(instance_id, "incomplete")
    for instance_id in list_values(official, ["submitted_ids", "submitted_instance_ids"]):
        mapping.setdefault(instance_id, "submitted")
    return mapping


def list_values(payload: dict[str, Any], keys: list[str]) -> list[str]:
    values: list[str] = []
    for key in keys:
        raw = payload.get(key)
        if not isinstance(raw, list):
            continue
        values.extend(str(item) for item in raw if item)
    return values


def bool_field(meta: dict[str, Any], *keys: str, fallback: bool = False) -> bool:
    for key in keys:
        value = meta.get(key)
        if isinstance(value, bool):
            return value
    return fallback


def int_field(meta: dict[str, Any], key: str, *, fallback: int = 0) -> int:
    value = meta.get(key)
    if isinstance(value, int):
        return value
    return fallback


def pre_submit_results_passed(meta: dict[str, Any]) -> bool:
    results = meta.get("pre_submit_verification_results")
    if not isinstance(results, list) or not results:
        return False
    return all(
        isinstance(result, dict) and result.get("returncode", 1) == 0
        for result in results
    )


def pre_submit_status_from_meta(meta: dict[str, Any]) -> str | None:
    status = meta.get("pre_submit_status") or meta.get("local_verification_status")
    if isinstance(status, str) and status:
        return status

    results = meta.get("pre_submit_verification_results")
    if not isinstance(results, list) or not results:
        return None
    failed_results = [
        result for result in results
        if isinstance(result, dict) and result.get("returncode", 1) != 0
    ]
    if not failed_results:
        return "passed"
    if all(result.get("failure_kind") == "environment" for result in failed_results):
        return "environment_blocked"
    return "failed"


def patch_export_failed(meta: dict[str, Any]) -> bool:
    if meta.get("patch_error"):
        return True
    if meta.get("patch_candidate_status") == "export_error":
        return True
    return meta.get("status") == "wrapper_error"


def wrapper_official_mismatch_for(
    *,
    wrapper_accepted: bool,
    prediction_submitted: bool,
    official_status: str | None,
) -> bool:
    if not official_status:
        return False
    wrapper_success = wrapper_accepted or prediction_submitted
    official_success = official_status == "resolved"
    return wrapper_success != official_success


def retrieval_query_mode_from_meta(meta: dict[str, Any]) -> str:
    return retrieval_query_mode_with_source(meta)[0]


def retrieval_query_mode_with_source(meta: dict[str, Any]) -> tuple[str, str]:
    mode = retrieval_query_mode_from_container(meta)
    if mode:
        return mode, "meta"

    for session_path in candidate_session_paths(meta):
        session = read_json_if_exists(session_path)
        task_run = session.get("taskRun") if isinstance(session.get("taskRun"), dict) else {}
        context_summary = (
            task_run.get("contextSummary")
            if isinstance(task_run.get("contextSummary"), dict)
            else {}
        )
        mode = retrieval_query_mode_from_container(context_summary)
        if mode:
            return mode, "session_context"

    return "", "unknown"


def retrieval_query_mode_from_container(container: dict[str, Any]) -> str:
    for key in RETRIEVAL_QUERY_MODE_KEYS:
        value = container.get(key)
        if value in RETRIEVAL_QUERY_MODES:
            return str(value)

    for container_key in RETRIEVAL_QUERY_CONTAINER_KEYS:
        child = container.get(container_key)
        if not isinstance(child, dict):
            continue
        mode = retrieval_query_mode_from_container(child)
        if mode:
            return mode

    retrieval_query = container.get("retrievalQuery")
    if isinstance(retrieval_query, dict):
        mode = retrieval_query.get("mode")
        if mode in RETRIEVAL_QUERY_MODES:
            return str(mode)
    return ""


def candidate_session_paths(meta: dict[str, Any]) -> list[Path]:
    paths: list[Path] = []
    meta_path = Path(str(meta["_meta_path"])) if meta.get("_meta_path") else None
    instance_dir = meta_path.parent if meta_path else None
    for key in SESSION_PATH_KEYS:
        value = meta.get(key)
        if not isinstance(value, str) or not value:
            continue
        path = Path(value)
        if not path.is_absolute() and instance_dir:
            path = instance_dir / path
        paths.append(path)
    if instance_dir:
        paths.extend(sorted(
            instance_dir.glob("attempt*-session.json"),
            key=attempt_session_sort_key,
            reverse=True,
        ))
    return unique_paths(paths)


def attempt_session_sort_key(path: Path) -> tuple[int, str]:
    match = re.fullmatch(r"attempt(\d+)-session\.json", path.name)
    attempt = int(match.group(1)) if match else -1
    return attempt, path.name


def read_json_if_exists(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        payload = read_json(path)
    except (OSError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def gate_counts(
    instances: list[dict[str, Any]],
    diagnostic_key: str,
    *,
    fallback_key: str = "patch_acceptance_errors",
) -> Counter[str]:
    counts: Counter[str] = Counter()
    for instance in instances:
        counted_diagnostic = False
        diagnostics = instance.get(diagnostic_key)
        if isinstance(diagnostics, list):
            for diagnostic in diagnostics:
                if isinstance(diagnostic, dict) and diagnostic.get("kind"):
                    counts[str(diagnostic["kind"])] += 1
                    counted_diagnostic = True
        if counted_diagnostic:
            continue
        for error in instance.get(fallback_key) or []:
            if not isinstance(error, str):
                continue
            kind = error.split(":", 1)[0].strip()
            if kind:
                counts[kind] += 1
    return counts


def classify_instance(meta: dict[str, Any], official_status: str | None) -> str:
    flags = set(meta.get("effective_diagnostic_flags") or meta.get("diagnostic_flags") or [])
    errors = " ".join(meta.get("patch_acceptance_errors") or [])
    status = meta.get("status")
    prediction = bool(meta.get("prediction_emitted"))
    patch_present = bool(meta.get("patch_path"))

    if official_status == "resolved":
        return "success"
    if official_status == "unresolved":
        return "official_semantic_failure"
    if "pre_submit_fail_to_pass_failed" in flags or "pre_submit_fail_to_pass_failed" in errors:
        return "pre_submit_failure"
    if (
        status == "rejected_patch"
        or "patch_rejected" in flags
        or "non_live_implementation_change" in errors
        or "patch_non_live_implementation_change" in flags
    ):
        return "patch_acceptance_gate"
    if is_transport_dominant(meta, flags, prediction=prediction, patch_present=patch_present):
        return "model_transport"
    if (
        "shape_matrix_local_sibling_incomplete" in flags
        or "shape_matrix_local_sibling_incomplete" in errors
        or "evidence_shape_matrix_gate" in flags
        or "python_edit_safety_violation" in flags
        or "layout_semantic_closure_gap" in flags
    ):
        return "safety_or_shape_gate"
    if "edit_apply_without_effect" in flags and not prediction:
        return "edit_not_materialized"
    if (
        "protocol_error" in flags
        or "serial_tool_batch_truncated" in flags
        or "serial_tool_batch_truncated_by_step_budget" in flags
        or ("step_limit" in flags and not patch_present)
    ):
        return "tool_protocol_or_budget"
    if "verification_environment_failed" in flags or status == "agent_blocked":
        return "verification_environment_block"
    if not patch_present and not prediction:
        return "agent_no_patch"
    return "unknown"


def is_transport_dominant(
    meta: dict[str, Any],
    flags: set[str],
    *,
    prediction: bool,
    patch_present: bool,
) -> bool:
    if prediction or patch_present:
        return False
    has_transport_flag = "model_transport_error" in flags or "network_error" in flags
    transport_attempt_count = as_int(first_int(
        meta,
        ["transport_attempt_count", "model_transport_error_count"],
    ))
    transport_only_count = as_int(first_int(
        meta,
        ["transport_only_error_count", "transport_only_attempt_count"],
    ))
    has_transport_accounting = has_any_int(
        meta,
        [
            "transport_attempt_count",
            "model_transport_error_count",
            "transport_only_error_count",
            "transport_only_attempt_count",
        ],
    )
    if not (
        has_transport_flag
        or transport_attempt_count > 0
        or transport_only_count > 0
        or meta.get("transport_retry_exhausted")
    ):
        return False
    if meta.get("transport_retry_exhausted"):
        return True

    attempt_count = as_int(meta.get("attempt_count"))
    semantic_attempt_count = first_int(meta, ["semantic_attempt_count"])
    latest_attempt = as_int(meta.get("latest_attempt"))
    transport_only_attempts = as_int_list(meta.get("transport_only_error_attempts"))
    if attempt_count > 0 and transport_only_count > 0 and transport_only_count == attempt_count:
        return True
    if attempt_count > 0 and transport_attempt_count >= attempt_count:
        return True
    if transport_only_count > 0 and semantic_attempt_count == 0:
        return True
    if latest_attempt > 0 and latest_attempt in transport_only_attempts:
        return True
    non_transport_flags = flags - {"model_transport_error", "network_error"}
    if non_transport_flags:
        return False
    return (
        transport_attempt_count > 0
        or transport_only_count > 0
        or (has_transport_flag and not has_transport_accounting)
    )


def dominant_evidence(meta: dict[str, Any]) -> list[str]:
    evidence: list[str] = []
    evidence.extend(meta.get("patch_acceptance_errors") or [])
    for diagnostic in meta.get("effective_agent_diagnostics") or meta.get("agent_diagnostics") or []:
        if not isinstance(diagnostic, dict):
            continue
        kind = diagnostic.get("kind")
        action = diagnostic.get("action")
        message = diagnostic.get("message") or diagnostic.get("failure_excerpt")
        compact = " / ".join(part for part in [kind, action, message] if part)
        if compact:
            evidence.append(compact[:500])
        if len(evidence) >= 3:
            break
    return evidence[:3]


def order_counter(counter: Counter[str], order: list[str]) -> dict[str, int]:
    ordered: dict[str, int] = {}
    for key in order:
        if counter.get(key):
            ordered[key] = counter[key]
    for key, value in counter.items():
        if key not in ordered:
            ordered[key] = value
    return ordered


def as_int(value: Any) -> int:
    return value if isinstance(value, int) else 0


def as_int_list(value: Any) -> list[int]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, int)]


def first_int(meta: dict[str, Any], keys: list[str]) -> int | None:
    for key in keys:
        value = meta.get(key)
        if isinstance(value, int):
            return value
    return None


def has_any_int(meta: dict[str, Any], keys: list[str]) -> bool:
    return any(isinstance(meta.get(key), int) for key in keys)


def sum_int(values: Any) -> int:
    return sum(as_int(value) for value in values)


def stage_samples(instances: list[dict[str, Any]], limit: int = 5) -> dict[str, list[str]]:
    grouped: dict[str, list[str]] = defaultdict(list)
    for instance in instances:
        stage = instance["stage"]
        if len(grouped[stage]) < limit:
            grouped[stage].append(instance["instance_id"])
    return dict(grouped)


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Wrapper Chain Diagnostic Report",
        "",
        f"- Total instances: `{report['total']}`",
        f"- Official report present: `{report['official_report_present']}`",
        "",
        "## Attempt Accounting",
        "",
    ]
    for key, value in report.get("attempt_accounting", {}).items():
        lines.append(f"- `{key}`: `{value}`")
    lines.extend([
        "",
        "## Stage Counts",
        "",
    ])
    for stage, count in report["stage_counts"].items():
        samples = ", ".join(report["stage_samples"].get(stage, []))
        lines.append(f"- `{stage}`: `{count}`" + (f" ({samples})" if samples else ""))
    lines.extend(["", "## Wrapper Counts", ""])
    for key, value in report["wrapper_outcome_counts"].items():
        lines.append(f"- `{key}`: `{value}`")
    lines.extend(["", "## Diagnostic Flags", ""])
    for key, value in list(report["diagnostic_flag_counts"].items())[:20]:
        lines.append(f"- `{key}`: `{value}`")
    lines.extend(["", "## Instances", ""])
    lines.append(
        "| instance | stage | wrapper status | outcome | official | attempts | patch | prediction |"
    )
    lines.append("| --- | --- | --- | --- | --- | ---: | --- | --- |")
    for instance in report["instances"]:
        lines.append(
            "| {instance_id} | `{stage}` | `{status}` | `{wrapper_outcome}` | `{official}` | {attempts} | {patch} | {prediction} |".format(
                instance_id=instance["instance_id"],
                stage=instance["stage"],
                status=instance["status"],
                wrapper_outcome=instance["wrapper_outcome"],
                official=instance["official_status"] or "not_submitted",
                attempts=instance["attempt_count"],
                patch="yes" if instance["patch_present"] else "no",
                prediction="yes" if instance["prediction_emitted"] else "no",
            )
        )
    return "\n".join(lines) + "\n"


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


if __name__ == "__main__":
    raise SystemExit(main())
