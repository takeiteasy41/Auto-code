from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.swebench_eval.build_wrapper_chain_report import (
    classify_instance,
    expand_output_roots,
    load_meta_records,
    official_status_by_instance,
    order_counter,
)


CATEGORY_ORDER = [
    "current_success",
    "current_official_semantic_failure",
    "current_gate_correct_rejection",
    "current_pre_submit_failure",
    "current_patch_generation_regression",
    "current_nonsemantic_failure",
    "current_recovered_prediction",
    "unchanged_missing_prediction",
    "unchanged_prediction",
    "current_missing_artifact",
    "old_missing_artifact",
    "other_changed",
]

NONSEMANTIC_STAGES = {
    "model_transport",
    "tool_protocol_or_budget",
    "verification_environment_block",
}

CONCRETE_GATE_PREFIXES = (
    "shape_matrix_local_sibling_incomplete:",
    "non_live_implementation_change:",
    "removed_python_definitions:",
    "moved_python_definitions:",
    "missing_python_definitions:",
    "unsafe_implementation_boundary_hunk:",
    "constructor_signature_missing_claimed_kwargs:",
)


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Build an offline comparison report between current SWE-bench wrapper "
            "artifacts and older wrapper runs without rerunning Lite25."
        )
    )
    parser.add_argument("--current-root", required=True)
    parser.add_argument(
        "--old-root",
        action="append",
        required=True,
        help="Old wrapper output root. Use label=path to set a stable label.",
    )
    parser.add_argument("--out-json", required=True)
    parser.add_argument("--out-md", required=True)
    args = parser.parse_args()

    current = load_run(parse_labeled_root(args.current_root, default_label="current"))
    old_runs = [load_run(parse_labeled_root(value)) for value in args.old_root]
    report = build_compare_report(current=current, old_runs=old_runs)

    out_json = Path(args.out_json)
    out_md = Path(args.out_md)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    out_md.write_text(render_markdown(report), encoding="utf-8")
    print(json.dumps({"out_json": str(out_json), "out_md": str(out_md)}, ensure_ascii=False))
    return 0


def parse_labeled_root(value: str, *, default_label: str | None = None) -> tuple[str, Path]:
    if "=" in value:
        label, raw_path = value.split("=", 1)
        label = label.strip() or Path(raw_path).name
        return label, Path(raw_path)
    path = Path(value)
    return default_label or path.name, path


def load_run(root: tuple[str, Path]) -> dict[str, Any]:
    label, root_path = root
    summary = read_json_if_exists(root_path / "summary.json") or {}
    chain_report = read_json_if_exists(root_path / "chain-report.json") or {}
    expanded_roots = expand_output_roots([root_path])
    meta_records = load_meta_records(expanded_roots)

    metas_by_id = {
        str(meta.get("instance_id")): meta
        for meta in meta_records
        if meta.get("instance_id")
    }
    summary_results_by_id = {
        str(record.get("instance_id")): record
        for record in summary.get("results") or []
        if isinstance(record, dict) and record.get("instance_id")
    }
    summary_instances_by_id = {
        str(record.get("instance_id")): record
        for record in summary.get("instances") or []
        if isinstance(record, dict) and record.get("instance_id")
    }
    chain_by_id = {
        str(record.get("instance_id")): record
        for record in chain_report.get("instances") or []
        if isinstance(record, dict) and record.get("instance_id")
    }
    official_status = official_status_by_instance(summary.get("official") or {})

    ids = sorted(
        set(metas_by_id)
        | set(summary_results_by_id)
        | set(summary_instances_by_id)
        | set(chain_by_id)
    )
    records = {}
    for instance_id in ids:
        meta = metas_by_id.get(instance_id) or summary_results_by_id.get(instance_id) or {}
        summary_instance = summary_instances_by_id.get(instance_id) or {}
        chain_instance = chain_by_id.get(instance_id) or {}
        records[instance_id] = normalize_record(
            instance_id=instance_id,
            meta=meta,
            summary_instance=summary_instance,
            chain_instance=chain_instance,
            official_status=official_status.get(instance_id)
            or chain_instance.get("official_status"),
        )

    return {
        "label": label,
        "root": str(root_path),
        "expanded_roots": [str(path) for path in expanded_roots],
        "summary": summarize_run(records),
        "records": records,
    }


def normalize_record(
    *,
    instance_id: str,
    meta: dict[str, Any],
    summary_instance: dict[str, Any],
    chain_instance: dict[str, Any],
    official_status: str | None,
) -> dict[str, Any]:
    status = first_present(meta, summary_instance, chain_instance, key="status")
    patch_present = bool(
        truthy_first(
            meta.get("prediction_emitted") and meta.get("patch_path"),
            meta.get("patch_path"),
            summary_instance.get("patch"),
            chain_instance.get("patch_present"),
        )
    )
    prediction_emitted = bool(
        truthy_first(
            meta.get("prediction_emitted"),
            summary_instance.get("prediction_emitted"),
            chain_instance.get("prediction_emitted"),
            meta.get("prediction_record"),
        )
    )
    if not prediction_emitted and status == "resolved" and patch_present:
        prediction_emitted = True

    diagnostic_flags = as_string_list(
        chain_instance.get("diagnostic_flags")
        or meta.get("effective_diagnostic_flags")
        or meta.get("diagnostic_flags")
    )
    patch_acceptance_errors = as_string_list(
        chain_instance.get("patch_acceptance_errors")
        or meta.get("patch_acceptance_errors")
        or meta.get("latest_attempt_patch_acceptance_errors")
    )
    official = str(official_status) if official_status else None
    stage = chain_instance.get("stage")
    if not stage:
        classify_meta = {
            **meta,
            "status": status,
            "prediction_emitted": prediction_emitted,
            "patch_path": meta.get("patch_path") if patch_present else None,
            "diagnostic_flags": diagnostic_flags,
            "effective_diagnostic_flags": diagnostic_flags,
            "patch_acceptance_errors": patch_acceptance_errors,
        }
        stage = classify_instance(classify_meta, official)
        if stage == "unknown" and prediction_emitted:
            stage = "prediction_emitted"

    return {
        "instance_id": instance_id,
        "status": status,
        "wrapper_outcome": first_present(meta, chain_instance, key="wrapper_outcome"),
        "stage": stage,
        "official_status": official,
        "patch_present": patch_present,
        "prediction_emitted": prediction_emitted,
        "attempt_count": first_present(meta, summary_instance, chain_instance, key="attempt_count"),
        "diagnostic_flags": diagnostic_flags,
        "patch_acceptance_errors": patch_acceptance_errors,
        "dominant_evidence": as_string_list(chain_instance.get("dominant_evidence")),
        "patch_changed_files": as_string_list(
            meta.get("patch_changed_files") or meta.get("changed_files")
        )[:12],
        "meta_path": meta.get("_meta_path") or summary_instance.get("meta_path"),
        "patch_path": meta.get("patch_path"),
        "transport_retry_exhausted": bool(meta.get("transport_retry_exhausted")),
    }


def build_compare_report(
    *,
    current: dict[str, Any],
    old_runs: list[dict[str, Any]],
) -> dict[str, Any]:
    comparisons: dict[str, Any] = {}
    for old in old_runs:
        rows = []
        ids = sorted(set(current["records"]) | set(old["records"]))
        for instance_id in ids:
            current_record = current["records"].get(instance_id)
            old_record = old["records"].get(instance_id)
            category = classify_comparison(old_record, current_record)
            rows.append(build_compare_row(
                instance_id=instance_id,
                category=category,
                old_record=old_record,
                current_record=current_record,
            ))
        category_counts = Counter(row["category"] for row in rows)
        comparisons[old["label"]] = {
            "old_root": old["root"],
            "old_summary": old["summary"],
            "category_counts": order_counter(category_counts, CATEGORY_ORDER),
            "instances": rows,
            "category_samples": category_samples(rows),
        }

    return {
        "current_root": current["root"],
        "current_summary": current["summary"],
        "comparisons": comparisons,
    }


def classify_comparison(
    old_record: dict[str, Any] | None,
    current_record: dict[str, Any] | None,
) -> str:
    if current_record is None:
        return "current_missing_artifact"
    if old_record is None:
        return "old_missing_artifact"

    current_stage = str(current_record.get("stage") or "")
    old_prediction = bool(old_record.get("prediction_emitted"))
    current_prediction = bool(current_record.get("prediction_emitted"))

    if current_stage == "success":
        return "current_success"
    if current_stage == "official_semantic_failure":
        return "current_official_semantic_failure"
    if current_stage == "pre_submit_failure":
        return "current_pre_submit_failure"
    if is_concrete_current_gate_rejection(current_record):
        return "current_gate_correct_rejection"
    if is_current_nonsemantic_failure(current_record):
        return "current_nonsemantic_failure"
    if old_prediction and not current_prediction and not current_record.get("patch_present"):
        return "current_patch_generation_regression"
    if not old_prediction and current_prediction:
        return "current_recovered_prediction"
    if old_prediction and current_prediction:
        return "unchanged_prediction"
    if not old_prediction and not current_prediction:
        return "unchanged_missing_prediction"
    return "other_changed"


def is_current_nonsemantic_failure(record: dict[str, Any]) -> bool:
    stage = str(record.get("stage") or "")
    if stage in NONSEMANTIC_STAGES:
        return True
    if stage in {
        "patch_acceptance_gate",
        "safety_or_shape_gate",
        "pre_submit_failure",
        "official_semantic_failure",
        "success",
    }:
        return False
    flags = set(as_string_list(record.get("diagnostic_flags")))
    return bool(flags & {
        "model_transport_error",
        "network_error",
        "verification_environment_failed",
        "pre_submit_verification_environment_failed",
        "serial_tool_batch_truncated_by_step_budget",
    })


def is_concrete_current_gate_rejection(record: dict[str, Any]) -> bool:
    if str(record.get("stage") or "") != "patch_acceptance_gate":
        return False
    if str(record.get("status") or "") == "rejected_patch":
        return True
    errors = as_string_list(record.get("patch_acceptance_errors"))
    return any(error.startswith(CONCRETE_GATE_PREFIXES) for error in errors)


def build_compare_row(
    *,
    instance_id: str,
    category: str,
    old_record: dict[str, Any] | None,
    current_record: dict[str, Any] | None,
) -> dict[str, Any]:
    current_errors = as_string_list(
        current_record.get("patch_acceptance_errors") if current_record else []
    )
    current_evidence = as_string_list(
        current_record.get("dominant_evidence") if current_record else []
    )
    return {
        "instance_id": instance_id,
        "category": category,
        "old_status": old_record.get("status") if old_record else None,
        "old_stage": old_record.get("stage") if old_record else None,
        "old_patch_present": bool(old_record.get("patch_present")) if old_record else False,
        "old_prediction_emitted": (
            bool(old_record.get("prediction_emitted")) if old_record else False
        ),
        "current_status": current_record.get("status") if current_record else None,
        "current_stage": current_record.get("stage") if current_record else None,
        "current_patch_present": (
            bool(current_record.get("patch_present")) if current_record else False
        ),
        "current_prediction_emitted": (
            bool(current_record.get("prediction_emitted")) if current_record else False
        ),
        "current_diagnostic_flags": (
            as_string_list(current_record.get("diagnostic_flags"))
            if current_record
            else []
        ),
        "current_patch_acceptance_errors": current_errors[:3],
        "current_dominant_evidence": current_evidence[:3],
        "old_meta_path": old_record.get("meta_path") if old_record else None,
        "current_meta_path": current_record.get("meta_path") if current_record else None,
    }


def summarize_run(records: dict[str, dict[str, Any]]) -> dict[str, Any]:
    stage_counts = Counter(str(record.get("stage") or "unknown") for record in records.values())
    status_counts = Counter(str(record.get("status") or "unknown") for record in records.values())
    return {
        "total": len(records),
        "prediction_emitted_count": sum(
            1 for record in records.values() if record.get("prediction_emitted")
        ),
        "patch_present_count": sum(1 for record in records.values() if record.get("patch_present")),
        "stage_counts": order_counter(stage_counts, CATEGORY_ORDER),
        "status_counts": dict(status_counts),
    }


def category_samples(rows: list[dict[str, Any]], limit: int = 8) -> dict[str, list[str]]:
    grouped: dict[str, list[str]] = defaultdict(list)
    for row in rows:
        category = row["category"]
        if len(grouped[category]) < limit:
            grouped[category].append(row["instance_id"])
    return dict(grouped)


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Wrapper Offline Compare Report",
        "",
        f"- Current root: `{report['current_root']}`",
        f"- Current predictions: `{report['current_summary']['prediction_emitted_count']}`",
        f"- Current patches: `{report['current_summary']['patch_present_count']}`",
        "",
    ]
    for label, comparison in report["comparisons"].items():
        lines.extend([
            f"## Compared With `{label}`",
            "",
            f"- Old root: `{comparison['old_root']}`",
            f"- Old predictions: `{comparison['old_summary']['prediction_emitted_count']}`",
            f"- Old patches: `{comparison['old_summary']['patch_present_count']}`",
            "",
            "### Category Counts",
            "",
        ])
        for category, count in comparison["category_counts"].items():
            samples = ", ".join(comparison["category_samples"].get(category, []))
            suffix = f" ({samples})" if samples else ""
            lines.append(f"- `{category}`: `{count}`{suffix}")
        lines.extend([
            "",
            "### Changed Instances",
            "",
            "| instance | category | old | current | current evidence |",
            "| --- | --- | --- | --- | --- |",
        ])
        for row in comparison["instances"]:
            if row["category"] in {"unchanged_prediction", "unchanged_missing_prediction"}:
                continue
            evidence = "; ".join(
                row["current_patch_acceptance_errors"]
                or row["current_dominant_evidence"]
                or row["current_diagnostic_flags"][:3]
            )
            lines.append(
                "| {instance} | `{category}` | {old} | {current} | {evidence} |".format(
                    instance=row["instance_id"],
                    category=row["category"],
                    old=compact_cell(
                        row["old_stage"],
                        row["old_status"],
                        row["old_prediction_emitted"],
                        row["old_patch_present"],
                    ),
                    current=compact_cell(
                        row["current_stage"],
                        row["current_status"],
                        row["current_prediction_emitted"],
                        row["current_patch_present"],
                    ),
                    evidence=escape_table_cell(evidence[:500]),
                )
            )
        lines.append("")
    return "\n".join(lines)


def compact_cell(
    stage: Any,
    status: Any,
    prediction: bool,
    patch: bool,
) -> str:
    return (
        f"`{stage or 'unknown'}` / `{status or 'unknown'}` "
        f"/ pred={'yes' if prediction else 'no'} / patch={'yes' if patch else 'no'}"
    )


def escape_table_cell(value: str) -> str:
    return value.replace("|", "\\|").replace("\n", " ")


def read_json_if_exists(path: Path) -> Any:
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8-sig"))


def first_present(*sources: dict[str, Any], key: str) -> Any:
    for source in sources:
        if key in source and source.get(key) is not None:
            return source.get(key)
    return None


def truthy_first(*values: Any) -> Any:
    for value in values:
        if value:
            return value
    return None


def as_string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item) for item in value if item is not None]


if __name__ == "__main__":
    raise SystemExit(main())
