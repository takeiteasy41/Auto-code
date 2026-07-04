from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DEFAULT_TOKEN_CHARS = 4
SCHEMA_VERSION = "min_invasive_v1_2"
SESSION_PATH_KEYS = [
    "latest_attempt_session_path",
    "latest_attempt_source_session_path",
    "session_path",
    "source_session_path",
]
ACTIVE_REPO_CONTEXT_ORIGINS = {
    "repository_impact_report",
    "repository_symbol_graph",
    "repository_symbol_references",
}
SEMANTIC_NEIGHBORHOOD_OBSERVABILITY_ONLY_ORIGINS = {
    "repository_context_error",
}


@dataclass(frozen=True)
class TokenEstimate:
    input_tokens: int
    output_tokens: int


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build SWE-bench Lite25 evaluation metrics from wrapper artifacts."
    )
    parser.add_argument("--root", required=True, help="Merged wrapper output root.")
    parser.add_argument("--manifest", required=True, help="Lite25 manifest JSONL.")
    parser.add_argument(
        "--gold-patches-json",
        default="",
        help=(
            "Optional JSON map of instance_id to gold patch text or changed-file list. "
            "If omitted, --dataset-name/--dataset-split are loaded with datasets."
        ),
    )
    parser.add_argument(
        "--dataset-name",
        default="SWE-bench/SWE-bench_Lite",
        help="HuggingFace dataset name used to obtain gold patch changed files.",
    )
    parser.add_argument("--dataset-split", default="test")
    parser.add_argument("--output-json", required=True)
    parser.add_argument("--output-md", required=True)
    parser.add_argument(
        "--official-report",
        default="",
        help="Optional SWE-bench official report JSON. Overrides summary.official.",
    )
    parser.add_argument("--input-price-per-mtok", type=float, default=0.0)
    parser.add_argument("--output-price-per-mtok", type=float, default=0.0)
    args = parser.parse_args()

    root = Path(args.root)
    instance_ids = load_manifest_instance_ids(Path(args.manifest))
    gold_files = load_gold_changed_files(
        instance_ids=instance_ids,
        gold_patches_json=Path(args.gold_patches_json) if args.gold_patches_json else None,
        dataset_name=args.dataset_name,
        dataset_split=args.dataset_split,
    )
    report = build_report(
        root=root,
        instance_ids=instance_ids,
        gold_changed_files=gold_files,
        input_price_per_mtok=args.input_price_per_mtok,
        output_price_per_mtok=args.output_price_per_mtok,
        official_report_path=Path(args.official_report) if args.official_report else None,
    )

    output_json = Path(args.output_json)
    output_md = Path(args.output_md)
    output_json.parent.mkdir(parents=True, exist_ok=True)
    output_md.parent.mkdir(parents=True, exist_ok=True)
    output_json.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    output_md.write_text(render_markdown(report), encoding="utf-8")
    print(json.dumps({"output_json": str(output_json), "output_md": str(output_md)}, indent=2))
    return 0


def load_manifest_instance_ids(path: Path) -> list[str]:
    ids: list[str] = []
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        payload = json.loads(line)
        instance_id = payload.get("instance_id")
        if isinstance(instance_id, str) and instance_id:
            ids.append(instance_id)
    return ids


def load_gold_changed_files(
    *,
    instance_ids: list[str],
    gold_patches_json: Path | None,
    dataset_name: str,
    dataset_split: str,
) -> dict[str, list[str]]:
    wanted = set(instance_ids)
    if gold_patches_json:
        payload = json.loads(gold_patches_json.read_text(encoding="utf-8"))
        return {
            instance_id: normalize_gold_entry(payload.get(instance_id))
            for instance_id in instance_ids
        }

    try:
        from datasets import load_dataset  # type: ignore
    except ImportError as error:
        raise RuntimeError(
            "datasets is required unless --gold-patches-json is provided"
        ) from error

    result: dict[str, list[str]] = {}
    for row in load_dataset(dataset_name, split=dataset_split):
        instance_id = row.get("instance_id")
        if instance_id not in wanted:
            continue
        result[str(instance_id)] = extract_changed_files_from_patch(str(row.get("patch") or ""))
    return {instance_id: result.get(instance_id, []) for instance_id in instance_ids}


def normalize_gold_entry(value: Any) -> list[str]:
    if isinstance(value, list):
        return sorted({str(item).replace("\\", "/") for item in value if str(item).strip()})
    if isinstance(value, str):
        return extract_changed_files_from_patch(value)
    if isinstance(value, dict):
        files = value.get("files") or value.get("changed_files")
        if isinstance(files, list):
            return sorted({str(item).replace("\\", "/") for item in files if str(item).strip()})
        patch = value.get("patch")
        if isinstance(patch, str):
            return extract_changed_files_from_patch(patch)
    return []


def extract_changed_files_from_patch(patch_text: str) -> list[str]:
    return sorted({
        match.group(1).replace("\\", "/")
        for match in re.finditer(r"^diff --git a/(.*?) b/", patch_text, flags=re.MULTILINE)
    })


def build_report(
    *,
    root: Path,
    instance_ids: list[str],
    gold_changed_files: dict[str, list[str]],
    input_price_per_mtok: float = 0.0,
    output_price_per_mtok: float = 0.0,
    official_report_path: Path | None = None,
) -> dict[str, Any]:
    summary = read_json_if_exists(root / "summary.json") or {}
    process_metrics = read_json_if_exists(root / "process_metrics.json") or {}
    chain_report = read_json_if_exists(root / "chain-report.json") or {}
    offline_compare = read_json_if_exists(root / "offline-compare-report.json") or {}
    official = (
        read_json_if_exists(official_report_path)
        if official_report_path
        else None
    )
    if not isinstance(official, dict):
        official = summary.get("official") if isinstance(summary.get("official"), dict) else {}
    official_status_by_id = official_status_by_instance(official)
    official_report_present = bool(official)

    instance_records = collect_instance_records(
        root=root,
        summary=summary,
        instance_ids=instance_ids,
        gold_changed_files=gold_changed_files,
        chain_report=chain_report,
        official_status_by_id=official_status_by_id,
    )
    total = int(summary.get("total") or len(instance_ids) or len(instance_records))
    official_resolved = count_list_or_number(
        official,
        list_keys=["resolved_instance_ids", "resolved_ids"],
        count_keys=["resolved_count", "resolved_instances"],
    )
    official_unresolved = count_list_or_number(
        official,
        list_keys=["unresolved_instance_ids", "unresolved_ids"],
        count_keys=["unresolved_count", "unresolved_instances"],
    )
    official_incomplete = count_list_or_number(
        official,
        list_keys=["incomplete_instance_ids", "incomplete_ids"],
        count_keys=["incomplete_count", "incomplete_instances"],
    )
    if not official_report_present:
        official_resolved = int_from_mapping(
            chain_report,
            "official_resolved_count",
            fallback=sum(1 for item in instance_records if item.get("official_status") == "resolved"),
        )
        chain_official_counts = chain_report.get("official_counts")
        if not isinstance(chain_official_counts, dict):
            chain_official_counts = {}
        official_unresolved = int_from_mapping(
            chain_official_counts,
            "unresolved",
            fallback=sum(1 for item in instance_records if item.get("official_status") == "unresolved"),
        )
        official_incomplete = int_from_mapping(
            chain_official_counts,
            "incomplete",
            fallback=sum(1 for item in instance_records if item.get("official_status") == "incomplete"),
        )
    prediction_count = int(summary.get("prediction_emitted_count") or summary.get("prediction_count") or 0)
    patch_count = int(process_metrics.get("patch_count") or sum(1 for item in instance_records if item["patch_present"]))
    verification_count = int(
        process_metrics.get("pre_submit_count")
        or sum(1 for item in instance_records if item["pre_submit_executed"])
    )
    token_totals = sum_token_estimates(instance_records)
    estimated_cost = estimate_cost(
        token_totals,
        input_price_per_mtok=input_price_per_mtok,
        output_price_per_mtok=output_price_per_mtok,
    )

    context_top1 = hit_count(instance_records, "context_candidates", 1)
    context_top5 = hit_count(instance_records, "context_candidates", 5)
    retrieval_top1 = hit_count(instance_records, "retrieval_candidates", 1)
    retrieval_top5 = hit_count(instance_records, "retrieval_candidates", 5)
    context_quality = build_context_quality_aggregates(instance_records)

    averages = process_metrics.get("averages") if isinstance(process_metrics.get("averages"), dict) else {}
    schema_aggregates = build_schema_aggregates(
        instance_records,
        chain_report=chain_report,
        total=total,
        official_resolved_count=official_resolved,
    )
    report = {
        "autocode_report_schema_version": SCHEMA_VERSION,
        "root": str(root),
        "total": total,
        **schema_aggregates,
        "main_results": {
            "official_resolved_count": official_resolved,
            "official_unresolved_count": official_unresolved,
            "official_incomplete_count": official_incomplete,
            "official_resolution_rate_total": rate(official_resolved, total),
            "prediction_emitted_count": prediction_count,
            "prediction_emitted_rate": rate(prediction_count, total),
            "patch_present_count": patch_count,
            "patch_generation_rate": rate(patch_count, total),
            "verification_execution_count": verification_count,
            "verification_execution_rate": rate(verification_count, total),
            "context_top1_hit_count": context_top1,
            "context_top1_hit_rate": rate(context_top1, total),
            "context_top5_hit_count": context_top5,
            "context_top5_hit_rate": rate(context_top5, total),
            "retrieval_only_top1_hit_count": retrieval_top1,
            "retrieval_only_top1_hit_rate": rate(retrieval_top1, total),
            "retrieval_only_top5_hit_count": retrieval_top5,
            "retrieval_only_top5_hit_rate": rate(retrieval_top5, total),
            "priority_path_hit_count": context_quality["priority_path_hit_count"],
            "referenced_file_hit_count": context_quality["referenced_file_hit_count"],
            "semantic_second_hop_hit_count": context_quality["semantic_second_hop_hit_count"],
            "semantic_second_hop_candidates": context_quality["semantic_second_hop_candidates"],
            "semantic_second_hop_topk_hit_count": context_quality["semantic_second_hop_topk_hit_count"],
            "active_repo_context_hit_count": context_quality["active_repo_context_hit_count"],
            "active_repo_context_candidates": context_quality["active_repo_context_candidates"],
            "active_repo_context_topk_hit_count": context_quality["active_repo_context_topk_hit_count"],
            "active_repo_context_consumed_count": context_quality["active_repo_context_consumed_count"],
            "semantic_direct_hint_hit_count": context_quality["semantic_direct_hint_hit_count"],
            "semantic_direct_hint_candidates": context_quality["semantic_direct_hint_candidates"],
            "semantic_combined_hit_count": context_quality["semantic_combined_hit_count"],
            "semantic_combined_candidates": context_quality["semantic_combined_candidates"],
            "semantic_combined_topk_hit_count": context_quality["semantic_combined_topk_hit_count"],
            "semantic_neighborhood_present_count": context_quality["semantic_neighborhood_present_count"],
            "semantic_neighborhood_hit_count": context_quality["semantic_neighborhood_hit_count"],
            "semantic_neighborhood_candidates": context_quality["semantic_neighborhood_candidates"],
            "semantic_neighborhood_consumed_count": context_quality["semantic_neighborhood_consumed_count"],
            "repository_context_error_count": context_quality["repository_context_error_count"],
            "verifier_patch_context_present_count": context_quality["verifier_patch_context_present_count"],
            "semantic_inspection_hint_count": context_quality["semantic_inspection_hint_count"],
            "semantic_inspection_consumed_count": context_quality["semantic_inspection_consumed_count"],
            "wrapper_accepted_count": schema_aggregates["wrapper_accepted_count"],
            "prediction_submitted_count": schema_aggregates["prediction_submitted_count"],
            "pre_submit_passed_count": schema_aggregates["pre_submit_passed_count"],
            "pre_submit_passed_count_any": schema_aggregates["pre_submit_passed_count_any"],
            "pre_submit_passed_for_submitted_count": schema_aggregates[
                "pre_submit_passed_for_submitted_count"
            ],
            "wrapper_official_mismatch_count": schema_aggregates["wrapper_official_mismatch_count"],
            "test_only_patch_count": schema_aggregates["test_only_patch_count"],
        },
        "efficiency": {
            "average_duration_min": float(averages.get("duration_min") or 0.0),
            "average_attempts": float(averages.get("attempts") or 0.0),
            "average_tool_calls": float(averages.get("tool_calls") or 0.0),
            "average_model_turns": float(averages.get("model_turns") or 0.0),
            "estimated_input_tokens_total": token_totals.input_tokens,
            "estimated_output_tokens_total": token_totals.output_tokens,
            "estimated_input_tokens_average": round(token_totals.input_tokens / total, 2) if total else 0.0,
            "estimated_output_tokens_average": round(token_totals.output_tokens / total, 2) if total else 0.0,
            "estimated_average_cost": round(estimated_cost / total, 6) if total else 0.0,
            "estimated_total_cost": round(estimated_cost, 6),
            "token_estimate_method": "chars/4 over persisted sessions; approximate, not provider billing",
        },
        "stage_counts": chain_report.get("stage_counts", {}),
        "context_quality": context_quality,
        "status_counts": summary.get("status_counts", {}),
        "offline_category_counts": collect_offline_category_counts(offline_compare),
        "case_notes": build_case_notes(offline_compare, instance_records),
        "instances": instance_records,
    }
    return report


def collect_instance_records(
    *,
    root: Path,
    summary: dict[str, Any],
    instance_ids: list[str],
    gold_changed_files: dict[str, list[str]],
    chain_report: dict[str, Any] | None = None,
    official_status_by_id: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    dirs = {path.name: path for path in iter_instance_dirs(root, summary)}
    records: list[dict[str, Any]] = []
    process_by_id = load_process_metrics_by_id(root)
    chain_by_id = chain_instances_by_id(chain_report or {})
    official_status_by_id = official_status_by_id or {}
    for instance_id in instance_ids:
        instance_dir = dirs.get(instance_id)
        meta = read_json_if_exists(instance_dir / "meta.json") if instance_dir else {}
        chain_instance = chain_by_id.get(instance_id, {})
        process = process_by_id.get(instance_id, {})
        if not instance_dir and not meta and not chain_instance and not process:
            continue
        sources = [meta, chain_instance]
        session_path = resolve_primary_session_path(instance_dir, meta)
        session = read_json_if_exists(session_path) if session_path else {}
        task_run = session.get("taskRun") if isinstance(session.get("taskRun"), dict) else {}
        context_prompt = str(task_run.get("contextPrompt") or "")
        context_summary = task_run.get("contextSummary") if isinstance(task_run.get("contextSummary"), dict) else {}
        spec_payload = meta.get("spec") if isinstance(meta.get("spec"), dict) else {}
        wrapper_semantic_hints = extract_wrapper_spec_semantic_inspection_hints(
            spec_payload,
        )
        wrapper_semantic_neighborhood = (
            extract_wrapper_spec_semantic_inspection_neighborhood(spec_payload)
        )
        priority_paths = (
            context_summary.get("priorityPaths")
            if isinstance(context_summary.get("priorityPaths"), list)
            else []
        )
        if not priority_paths:
            priority_paths = extract_wrapper_spec_priority_paths(
                spec_payload,
                wrapper_semantic_hints,
            )
        referenced_candidates = extract_referenced_files(context_prompt)
        retrieval_candidates = extract_retrieval_candidates(context_prompt)
        semantic_hints = extract_semantic_inspection_hints(
            context_summary=context_summary,
            context_prompt=context_prompt,
        )
        semantic_hints_source = "session_context"
        if (
            count_semantic_inspection_hints(semantic_hints) == 0
            and count_semantic_inspection_hints(wrapper_semantic_hints) > 0
        ):
            semantic_hints = wrapper_semantic_hints
            semantic_hints_source = "wrapper_spec"
        elif count_semantic_inspection_hints(semantic_hints) == 0:
            semantic_hints_source = "none"
        semantic_direct_hint_candidates = extract_semantic_direct_hint_candidates(
            semantic_hints,
        )
        semantic_neighborhood = extract_semantic_inspection_neighborhood(
            context_summary=context_summary,
            context_prompt=context_prompt,
        )
        semantic_neighborhood_source = "session_context"
        if not semantic_neighborhood and wrapper_semantic_neighborhood:
            semantic_neighborhood = wrapper_semantic_neighborhood
            semantic_neighborhood_source = "wrapper_spec"
        elif not semantic_neighborhood:
            semantic_neighborhood_source = "none"
        semantic_neighborhood_candidate_items = (
            extract_semantic_neighborhood_candidate_items(semantic_neighborhood)
        )
        semantic_neighborhood_candidates = [
            item["resolvedPath"] for item in semantic_neighborhood_candidate_items
        ]
        semantic_second_hop_candidates = extract_semantic_second_hop_candidates(
            semantic_neighborhood,
        )
        active_repo_context_candidates = extract_active_repo_context_candidates(
            semantic_neighborhood,
        )
        semantic_combined_candidates = merge_unique([
            *semantic_direct_hint_candidates,
            *semantic_second_hop_candidates,
            *active_repo_context_candidates,
        ])
        context_candidates = merge_unique([
            *priority_paths,
            *referenced_candidates,
            *retrieval_candidates,
        ])
        token_estimate = estimate_tokens_for_instance(instance_dir)
        patch_present = (
            bool(process.get("patch"))
            or bool(meta.get("patch_path"))
            or bool(meta.get("patch_changed_files"))
            or bool_value(sources, ["patch_present"])
        )
        pre_submit_status = pre_submit_status_from_sources(sources)
        pre_submit_passed = bool_value(
            sources,
            ["pre_submit_passed"],
            fallback=pre_submit_results_passed(meta),
        )
        pre_submit_executed = (
            bool(process.get("pre_submit"))
            or bool(meta.get("pre_submit_verification_results"))
            or (pre_submit_status not in {None, "", "not_run"})
        )
        prediction_submitted = bool_value(
            sources,
            ["prediction_submitted"],
            fallback=bool_value(
                sources,
                ["prediction_emitted"],
                fallback=bool(value_from_sources(sources, ["prediction_record"])),
            ),
        )
        wrapper_accepted = bool_value(
            sources,
            ["wrapper_accepted"],
            fallback=bool_value(sources, ["patch_accepted"]),
        )
        patch_acceptance_shadow_warnings = list_value(
            sources,
            "patch_acceptance_shadow_warnings",
        )
        hard_gate_count = int_value(
            sources,
            "hard_gate_count",
            fallback=len(list_value(sources, "patch_acceptance_errors")),
        )
        shadow_warning_count = int_value(
            sources,
            "shadow_warning_count",
            fallback=len(patch_acceptance_shadow_warnings),
        )
        shadow_gate_count = int_value(
            sources,
            "shadow_gate_count",
            fallback=shadow_warning_count,
        )
        patch_acceptance_hard_passed = bool_value(
            sources,
            ["patch_acceptance_hard_passed"],
            fallback=(
                patch_present
                and hard_gate_count == 0
                and not patch_export_failed_from_sources(sources)
            ),
        )
        patch_acceptance_shadow_only = bool_value(
            sources,
            ["patch_acceptance_shadow_only"],
            fallback=patch_acceptance_hard_passed and shadow_warning_count > 0,
        )
        test_files_changed = list_value(sources, "test_files_changed")
        implementation_files_changed = list_value(sources, "implementation_files_changed")
        implementation_changed = bool_value(
            sources,
            ["implementation_changed"],
            fallback=bool(implementation_files_changed),
        )
        official_status = (
            official_status_by_id.get(instance_id)
            or string_value(value_from_sources(sources, ["official_status"]))
        )
        retrieval_query_mode = (
            retrieval_query_mode_from_sources(sources)
            or retrieval_query_mode_from_container(context_summary)
        )
        patch_acceptance_errors = list_value(sources, "patch_acceptance_errors")
        patch_acceptance_diagnostics = list_value(sources, "patch_acceptance_diagnostics")
        patch_acceptance_shadow_diagnostics = list_value(
            sources,
            "patch_acceptance_shadow_diagnostics",
        )
        semantic_inspection_consumed_count = count_semantic_inspection_hints_consumed(
            semantic_hints,
            dict_value(sources, "semantic_inspection_observability") or {},
        )
        records.append({
            "instance_id": instance_id,
            "status": meta.get("status") or process.get("status"),
            "official_status": official_status,
            "patch_present": patch_present,
            "prediction_emitted": bool_value(
                sources,
                ["prediction_emitted"],
                fallback=prediction_submitted,
            ),
            "prediction_submitted": prediction_submitted,
            "pre_submit_executed": pre_submit_executed,
            "wrapper_accepted": wrapper_accepted,
            "pre_submit_status": pre_submit_status,
            "pre_submit_passed": pre_submit_passed,
            "pre_submit_passed_for_submitted": (
                pre_submit_passed and prediction_submitted
            ),
            "patch_acceptance_hard_passed": patch_acceptance_hard_passed,
            "patch_acceptance_shadow_only": patch_acceptance_shadow_only,
            "patch_acceptance_shadow_warnings": patch_acceptance_shadow_warnings,
            "hard_gate_count": hard_gate_count,
            "shadow_warning_count": shadow_warning_count,
            "shadow_gate_count": shadow_gate_count,
            "wrapper_official_mismatch": wrapper_official_mismatch_for(
                wrapper_accepted=wrapper_accepted,
                prediction_submitted=prediction_submitted,
                official_status=official_status,
            ),
            "test_only_patch": bool_value(sources, ["test_only_patch"]),
            "implementation_changed": implementation_changed,
            "test_files_changed": test_files_changed,
            "implementation_files_changed": implementation_files_changed,
            "diagnostic_shell_before_diff_count": int_value(
                sources,
                "diagnostic_shell_before_diff_count",
            ),
            "verification_shell_blocked_before_diff_count": int_value(
                sources,
                "verification_shell_blocked_before_diff_count",
            ),
            "retrieval_query_mode": retrieval_query_mode,
            "patch_acceptance_errors": patch_acceptance_errors,
            "patch_acceptance_diagnostics": patch_acceptance_diagnostics,
            "patch_acceptance_shadow_diagnostics": patch_acceptance_shadow_diagnostics,
            "gold_changed_files": gold_changed_files.get(instance_id, []),
            "retrieval_candidates": retrieval_candidates,
            "priority_candidates": merge_unique(priority_paths),
            "referenced_file_candidates": referenced_candidates,
            "semantic_direct_hint_candidates": semantic_direct_hint_candidates,
            "semantic_second_hop_candidates": semantic_second_hop_candidates,
            "active_repo_context_candidates": active_repo_context_candidates,
            "semantic_combined_candidates": semantic_combined_candidates,
            "semantic_second_hop_all_candidates": semantic_second_hop_candidates,
            "active_repo_context_all_candidates": active_repo_context_candidates,
            "semantic_combined_all_candidates": semantic_combined_candidates,
            "semantic_inspection_neighborhood": semantic_neighborhood,
            "semantic_neighborhood_candidates": semantic_neighborhood_candidates,
            "repository_context_error_count": count_repository_context_errors(
                semantic_neighborhood,
            ),
            "context_candidates": context_candidates,
            "priority_path_hit": has_any_hit(priority_paths, gold_changed_files.get(instance_id, [])),
            "referenced_file_hit": has_any_hit(referenced_candidates, gold_changed_files.get(instance_id, [])),
            "semantic_direct_hint_hit": has_any_hit(
                semantic_direct_hint_candidates,
                gold_changed_files.get(instance_id, []),
            ),
            "semantic_combined_hit": has_any_hit(
                semantic_combined_candidates,
                gold_changed_files.get(instance_id, []),
            ),
            "semantic_second_hop_hit": has_any_hit(
                semantic_second_hop_candidates,
                gold_changed_files.get(instance_id, []),
            ),
            "active_repo_context_hit": has_any_hit(
                active_repo_context_candidates,
                gold_changed_files.get(instance_id, []),
            ),
            "semantic_combined_topk_hit": has_hit(
                semantic_combined_candidates,
                gold_changed_files.get(instance_id, []),
                5,
            ),
            "semantic_second_hop_topk_hit": has_hit(
                semantic_second_hop_candidates,
                gold_changed_files.get(instance_id, []),
                5,
            ),
            "active_repo_context_topk_hit": has_hit(
                active_repo_context_candidates,
                gold_changed_files.get(instance_id, []),
                5,
            ),
            "semantic_neighborhood_present": bool(semantic_neighborhood_candidate_items),
            "semantic_neighborhood_hit": has_any_hit(
                semantic_neighborhood_candidates,
                gold_changed_files.get(instance_id, []),
            ),
            "semantic_inspection_hints": semantic_hints,
            "semantic_inspection_hints_source": semantic_hints_source,
            "semantic_inspection_hint_count": count_semantic_inspection_hints(semantic_hints),
            "semantic_inspection_consumed_count": semantic_inspection_consumed_count,
            "semantic_neighborhood_consumed_count": count_semantic_neighborhood_consumed(
                semantic_neighborhood_candidate_items,
                dict_value(sources, "semantic_inspection_observability") or {},
            ),
            "active_repo_context_consumed_count": count_active_repo_context_consumed(
                semantic_neighborhood,
                dict_value(sources, "semantic_inspection_observability") or {},
            ),
            "semantic_neighborhood_source": semantic_neighborhood_source,
            "verifier_patch_context_present": semantic_hints["verifierPatchContextPresent"],
            "retrieval_top1_hit": has_hit(retrieval_candidates, gold_changed_files.get(instance_id, []), 1),
            "retrieval_top5_hit": has_hit(retrieval_candidates, gold_changed_files.get(instance_id, []), 5),
            "context_top1_hit": has_hit(context_candidates, gold_changed_files.get(instance_id, []), 1),
            "context_top5_hit": has_hit(context_candidates, gold_changed_files.get(instance_id, []), 5),
            "duration_min": process.get("duration_min"),
            "tool_calls": process.get("tool_calls"),
            "model_turns": process.get("model_turns"),
            "estimated_input_tokens": token_estimate.input_tokens,
            "estimated_output_tokens": token_estimate.output_tokens,
            "meta_path": str(instance_dir / "meta.json") if instance_dir else "",
            "session_path": str(session_path) if session_path else "",
        })
    return records


def build_schema_aggregates(
    records: list[dict[str, Any]],
    *,
    chain_report: dict[str, Any],
    total: int,
    official_resolved_count: int,
) -> dict[str, Any]:
    if not records:
        any_pre_submit_passed_count = int_from_mapping(
            chain_report,
            "pre_submit_passed_count_any",
            fallback=int_from_mapping(chain_report, "pre_submit_passed_count"),
        )
        prediction_submitted_count = int_from_mapping(
            chain_report,
            "prediction_submitted_count",
        )
        pre_submit_passed_for_submitted_count = int_from_mapping(
            chain_report,
            "pre_submit_passed_for_submitted_count",
            fallback=min(any_pre_submit_passed_count, prediction_submitted_count),
        )
        return {
            "wrapper_accepted_count": int_from_mapping(chain_report, "wrapper_accepted_count"),
            "prediction_submitted_count": prediction_submitted_count,
            "pre_submit_passed_count": any_pre_submit_passed_count,
            "pre_submit_passed_count_any": any_pre_submit_passed_count,
            "pre_submit_passed_for_submitted_count": (
                pre_submit_passed_for_submitted_count
            ),
            "official_resolved_count": official_resolved_count,
            "wrapper_official_mismatch_count": int_from_mapping(
                chain_report,
                "wrapper_official_mismatch_count",
            ),
            "clean_query_used_count": int_from_mapping(chain_report, "clean_query_used_count"),
            "full_task_fallback_count": int_from_mapping(chain_report, "full_task_fallback_count"),
            "full_task_fallback_rate": number_from_mapping(
                chain_report,
                "full_task_fallback_rate",
                fallback=rate(int_from_mapping(chain_report, "full_task_fallback_count"), total),
            ),
            "shadow_only_submitted_count": int_from_mapping(
                chain_report,
                "shadow_only_submitted_count",
            ),
            "shadow_only_official_resolved_count": int_from_mapping(
                chain_report,
                "shadow_only_official_resolved_count",
            ),
            "shadow_only_official_unresolved_count": int_from_mapping(
                chain_report,
                "shadow_only_official_unresolved_count",
            ),
            "test_only_patch_count": int_from_mapping(chain_report, "test_only_patch_count"),
            "test_only_submitted_count": int_from_mapping(
                chain_report,
                "test_only_submitted_count",
            ),
            "test_only_official_resolved_count": int_from_mapping(
                chain_report,
                "test_only_official_resolved_count",
            ),
            "test_only_official_unresolved_count": int_from_mapping(
                chain_report,
                "test_only_official_unresolved_count",
            ),
            "hard_gate_counts": dict_from_mapping(chain_report, "hard_gate_counts") or {},
            "shadow_gate_counts": dict_from_mapping(chain_report, "shadow_gate_counts") or {},
        }

    clean_query_used_count = sum(
        1 for item in records if item.get("retrieval_query_mode") == "clean_query"
    )
    full_task_fallback_count = sum(
        1 for item in records if item.get("retrieval_query_mode") == "full_task_fallback"
    )
    hard_gate_counts = dict(gate_counts(records, "patch_acceptance_diagnostics"))
    shadow_gate_counts = dict(gate_counts(
            records,
            "patch_acceptance_shadow_diagnostics",
            fallback_key="patch_acceptance_shadow_warnings",
    ))

    any_pre_submit_passed_count = sum(
        1 for item in records if item.get("pre_submit_passed")
    )
    pre_submit_passed_for_submitted_count = sum(
        1 for item in records if item.get("pre_submit_passed_for_submitted")
    )

    return {
        "wrapper_accepted_count": sum(1 for item in records if item.get("wrapper_accepted")),
        "prediction_submitted_count": sum(1 for item in records if item.get("prediction_submitted")),
        "pre_submit_passed_count": any_pre_submit_passed_count,
        "pre_submit_passed_count_any": any_pre_submit_passed_count,
        "pre_submit_passed_for_submitted_count": (
            pre_submit_passed_for_submitted_count
        ),
        "official_resolved_count": official_resolved_count,
        "wrapper_official_mismatch_count": sum(
            1 for item in records if item.get("wrapper_official_mismatch")
        ),
        "clean_query_used_count": clean_query_used_count,
        "full_task_fallback_count": full_task_fallback_count,
        "full_task_fallback_rate": rate(full_task_fallback_count, total),
        "shadow_only_submitted_count": sum(
            1 for item in records
            if item.get("patch_acceptance_shadow_only") and item.get("prediction_submitted")
        ),
        "shadow_only_official_resolved_count": sum(
            1 for item in records
            if item.get("patch_acceptance_shadow_only") and item.get("official_status") == "resolved"
        ),
        "shadow_only_official_unresolved_count": sum(
            1 for item in records
            if item.get("patch_acceptance_shadow_only") and item.get("official_status") == "unresolved"
        ),
        "test_only_patch_count": sum(1 for item in records if item.get("test_only_patch")),
        "test_only_submitted_count": sum(
            1 for item in records
            if item.get("test_only_patch") and item.get("prediction_submitted")
        ),
        "test_only_official_resolved_count": sum(
            1 for item in records
            if item.get("test_only_patch") and item.get("official_status") == "resolved"
        ),
        "test_only_official_unresolved_count": sum(
            1 for item in records
            if item.get("test_only_patch") and item.get("official_status") == "unresolved"
        ),
        "hard_gate_counts": hard_gate_counts,
        "shadow_gate_counts": shadow_gate_counts,
    }


def chain_instances_by_id(chain_report: dict[str, Any]) -> dict[str, dict[str, Any]]:
    instances = chain_report.get("instances")
    if not isinstance(instances, list):
        return {}
    return {
        str(item.get("instance_id")): item
        for item in instances
        if isinstance(item, dict) and item.get("instance_id")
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


def value_from_sources(
    sources: list[dict[str, Any]],
    keys: list[str],
    default: Any = None,
) -> Any:
    for source in sources:
        if not isinstance(source, dict):
            continue
        for key in keys:
            value = source.get(key)
            if value is not None:
                return value
    return default


def string_value(value: Any) -> str | None:
    if isinstance(value, str) and value:
        return value
    return None


def bool_value(
    sources: list[dict[str, Any]],
    keys: list[str],
    *,
    fallback: bool = False,
) -> bool:
    for source in sources:
        if not isinstance(source, dict):
            continue
        for key in keys:
            value = source.get(key)
            if isinstance(value, bool):
                return value
    return fallback


def int_value(
    sources: list[dict[str, Any]],
    key: str,
    *,
    fallback: int = 0,
) -> int:
    for source in sources:
        if not isinstance(source, dict):
            continue
        value = source.get(key)
        parsed = coerce_int(value)
        if parsed is not None:
            return parsed
    return fallback


def int_from_mapping(payload: dict[str, Any], key: str, *, fallback: int = 0) -> int:
    parsed = coerce_int(payload.get(key)) if isinstance(payload, dict) else None
    return parsed if parsed is not None else fallback


def coerce_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str):
        try:
            return int(value)
        except ValueError:
            return None
    return None


def number_from_mapping(payload: dict[str, Any], key: str, *, fallback: float) -> float:
    if not isinstance(payload, dict):
        return fallback
    value = payload.get(key)
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    return fallback


def dict_from_mapping(payload: dict[str, Any], key: str) -> dict[str, Any] | None:
    if not isinstance(payload, dict) or key not in payload:
        return None
    value = payload.get(key)
    if isinstance(value, dict):
        return dict(value)
    return None


def dict_value(sources: list[dict[str, Any]], key: str) -> dict[str, Any] | None:
    for source in sources:
        if not isinstance(source, dict):
            continue
        value = source.get(key)
        if isinstance(value, dict):
            return dict(value)
    return None


def list_value(sources: list[dict[str, Any]], key: str) -> list[Any]:
    for source in sources:
        if not isinstance(source, dict):
            continue
        value = source.get(key)
        if isinstance(value, list):
            return list(value)
    return []


def pre_submit_status_from_sources(sources: list[dict[str, Any]]) -> str | None:
    explicit = string_value(value_from_sources(
        sources,
        ["pre_submit_status", "local_verification_status"],
    ))
    if explicit:
        return explicit
    for source in sources:
        results = source.get("pre_submit_verification_results")
        if not isinstance(results, list) or not results:
            continue
        failed_results = [
            result for result in results
            if isinstance(result, dict) and result.get("returncode", 1) != 0
        ]
        if not failed_results:
            return "passed"
        if all(result.get("failure_kind") == "environment" for result in failed_results):
            return "environment_blocked"
        return "failed"
    if bool_value(sources, ["pre_submit_passed"]):
        return "passed"
    return None


def pre_submit_results_passed(meta: dict[str, Any]) -> bool:
    results = meta.get("pre_submit_verification_results")
    if not isinstance(results, list) or not results:
        return False
    return all(
        isinstance(result, dict) and result.get("returncode", 1) == 0
        for result in results
    )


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


def patch_export_failed_from_sources(sources: list[dict[str, Any]]) -> bool:
    return (
        bool(value_from_sources(sources, ["patch_error"]))
        or value_from_sources(sources, ["patch_candidate_status"]) == "export_error"
        or value_from_sources(sources, ["status"]) == "wrapper_error"
    )


def retrieval_query_mode_from_sources(sources: list[dict[str, Any]]) -> str:
    for source in sources:
        if not isinstance(source, dict):
            continue
        mode = retrieval_query_mode_from_container(source)
        if mode:
            return mode
        for container_key in [
            "task_context_surface_summary",
            "taskContextSurfaceSummary",
            "context_summary",
            "contextSummary",
        ]:
            container = source.get(container_key)
            if isinstance(container, dict):
                mode = retrieval_query_mode_from_container(container)
                if mode:
                    return mode
    return ""


def retrieval_query_mode_from_container(container: dict[str, Any]) -> str:
    direct_keys = [
        "retrieval_query_mode",
        "task_context_retrieval_query_mode",
        "context_retrieval_query_mode",
    ]
    for key in direct_keys:
        value = container.get(key)
        if value in {"clean_query", "full_task_fallback"}:
            return str(value)
    retrieval_query = container.get("retrievalQuery")
    if isinstance(retrieval_query, dict):
        mode = retrieval_query.get("mode")
        if mode in {"clean_query", "full_task_fallback"}:
            return str(mode)
    return ""


def extract_semantic_inspection_hints(
    *,
    context_summary: dict[str, Any],
    context_prompt: str,
) -> dict[str, Any]:
    summary_hints = context_summary.get("semanticInspectionHints")
    if not isinstance(summary_hints, dict):
        summary_hints = context_summary.get("semantic_inspection_hints")
    if isinstance(summary_hints, dict):
        return normalize_semantic_inspection_hints(summary_hints)
    return extract_semantic_inspection_hints_from_prompt(context_prompt)


def normalize_semantic_inspection_hints(value: dict[str, Any]) -> dict[str, Any]:
    hints = value.get("hints") if isinstance(value.get("hints"), dict) else value
    return {
        "entryPaths": normalize_hint_string_list(
            hints.get("entryPaths") or hints.get("entry_paths")
        ),
        "testOraclePaths": normalize_hint_string_list(
            hints.get("testOraclePaths") or hints.get("test_oracle_paths")
        ),
        "oracleNames": normalize_hint_string_list(
            hints.get("oracleNames") or hints.get("oracle_names")
        ),
        "symbolLikeNames": normalize_hint_string_list(
            hints.get("symbolLikeNames") or hints.get("symbol_like_names")
        ),
        "constants": normalize_hint_string_list(hints.get("constants")),
        "downstreamTargets": normalize_hint_string_list(
            hints.get("downstreamTargets") or hints.get("downstream_targets")
        ),
        "verifierPatchContextPresent": bool(
            hints.get("verifierPatchContextPresent")
            or hints.get("verifier_patch_context_present")
        ),
    }


def extract_semantic_inspection_hints_from_prompt(context_prompt: str) -> dict[str, Any]:
    hints = normalize_semantic_inspection_hints({})
    in_section = False
    for raw_line in context_prompt.splitlines():
        line = raw_line.strip()
        if line == "Semantic inspection hints:":
            in_section = True
            continue
        if not in_section:
            continue
        if not line:
            break
        if not line.startswith("- "):
            break
        if "Verifier-added test patch context is present" in line:
            hints["verifierPatchContextPresent"] = True
            continue
        label, separator, values_text = line[2:].partition(":")
        if separator != ":":
            continue
        key = {
            "Entry paths": "entryPaths",
            "Test oracle paths": "testOraclePaths",
            "Assertion/test names": "oracleNames",
            "Symbol-like names": "symbolLikeNames",
            "Constants / expected values": "constants",
            "Required downstream checks": "downstreamTargets",
        }.get(label.strip())
        if not key:
            continue
        hints[key] = merge_unique([
            *hints[key],
            *[item.strip() for item in values_text.split(",") if item.strip()],
        ])
    return hints


def normalize_hint_string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return merge_unique(value)


def extract_semantic_direct_hint_candidates(hints: dict[str, Any]) -> list[str]:
    return merge_unique([
        *hints.get("testOraclePaths", []),
    ])


def extract_semantic_second_hop_candidates(
    neighborhood: list[dict[str, str]],
) -> list[str]:
    return merge_unique([
        item.get("resolvedPath", "")
        for item in neighborhood
        if semantic_neighborhood_origin(item) == "retrieval_second_hop"
    ])


def extract_active_repo_context_candidates(
    neighborhood: list[dict[str, str]],
) -> list[str]:
    return merge_unique([
        item.get("resolvedPath", "")
        for item in neighborhood
        if semantic_neighborhood_origin(item) in ACTIVE_REPO_CONTEXT_ORIGINS
    ])


def extract_semantic_neighborhood_candidate_items(
    neighborhood: list[dict[str, str]],
) -> list[dict[str, str]]:
    return [
        item for item in neighborhood
        if semantic_neighborhood_origin(item)
        not in SEMANTIC_NEIGHBORHOOD_OBSERVABILITY_ONLY_ORIGINS
    ]


def count_repository_context_errors(
    neighborhood: list[dict[str, str]],
) -> int:
    return sum(
        1 for item in neighborhood
        if semantic_neighborhood_origin(item) == "repository_context_error"
    )


def extract_semantic_inspection_neighborhood(
    *,
    context_summary: dict[str, Any],
    context_prompt: str,
) -> list[dict[str, str]]:
    prompt_neighborhood = extract_semantic_inspection_neighborhood_from_prompt(
        context_prompt,
    )
    if prompt_neighborhood:
        return prompt_neighborhood
    summary_neighborhood = context_summary.get("semanticInspectionNeighborhood")
    if summary_neighborhood is None:
        summary_neighborhood = context_summary.get("semantic_inspection_neighborhood")
    if isinstance(summary_neighborhood, dict):
        items = summary_neighborhood.get("items")
        if isinstance(items, list):
            return normalize_semantic_inspection_neighborhood(items)
    if isinstance(summary_neighborhood, list):
        return normalize_semantic_inspection_neighborhood(summary_neighborhood)
    return extract_semantic_inspection_neighborhood_from_prompt(context_prompt)


def extract_wrapper_spec_semantic_inspection_hints(
    spec: dict[str, Any],
) -> dict[str, Any]:
    raw_hints = spec.get("semantic_inspection_hints")
    if not isinstance(raw_hints, dict):
        raw_hints = spec.get("semanticInspectionHints")
    if isinstance(raw_hints, dict):
        return normalize_semantic_inspection_hints(raw_hints)
    return normalize_semantic_inspection_hints({})


def extract_wrapper_spec_semantic_inspection_neighborhood(
    spec: dict[str, Any],
) -> list[dict[str, str]]:
    raw_neighborhood = spec.get("semantic_inspection_neighborhood")
    if not isinstance(raw_neighborhood, list):
        raw_neighborhood = spec.get("semanticInspectionNeighborhood")
    if isinstance(raw_neighborhood, dict):
        items = raw_neighborhood.get("items")
        if isinstance(items, list):
            return normalize_semantic_inspection_neighborhood(items)
    if isinstance(raw_neighborhood, list):
        return normalize_semantic_inspection_neighborhood(raw_neighborhood)
    return []


def extract_wrapper_spec_priority_paths(
    spec: dict[str, Any],
    semantic_hints: dict[str, Any],
) -> list[str]:
    values: list[Any] = []
    raw_priority_paths = spec.get("priority_paths")
    if not isinstance(raw_priority_paths, list):
        raw_priority_paths = spec.get("priorityPaths")
    if isinstance(raw_priority_paths, list):
        values.extend(raw_priority_paths)
    values.extend(semantic_hints.get("entryPaths", []))
    raw_target_files = spec.get("target_files")
    if not isinstance(raw_target_files, list):
        raw_target_files = spec.get("targetFiles")
    if isinstance(raw_target_files, list):
        values.extend(raw_target_files)
    return merge_unique(values)


def normalize_semantic_inspection_neighborhood(value: list[Any]) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    seen: set[tuple[str, str, str, str]] = set()
    for item in value:
        if not isinstance(item, dict):
            continue
        resolved_path = string_value(
            item.get("resolvedPath")
            or item.get("resolved_path")
            or item.get("path")
        )
        reason = string_value(item.get("reason"))
        raw_source_hint = item.get("sourceHint") or item.get("source_hint")
        raw_source = item.get("source")
        source_hint = string_value(raw_source_hint or raw_source)
        origin = string_value(
            item.get("origin")
            or (raw_source if raw_source_hint else "")
        )
        detail = string_value(item.get("detail"))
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


def semantic_neighborhood_origin(item: dict[str, str]) -> str:
    origin = string_value(item.get("origin"))
    if origin:
        return origin
    return "retrieval_second_hop"


def extract_semantic_inspection_neighborhood_from_prompt(
    context_prompt: str,
) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    in_section = False
    for raw_line in context_prompt.splitlines():
        line = raw_line.strip()
        if line == "Semantic inspection neighborhood (inspect before editing or explicitly rule out):":
            in_section = True
            continue
        if not in_section:
            continue
        if not line:
            break
        if not line.startswith("- "):
            break
        body = line[2:].strip()
        path, separator, rest = body.partition(" | ")
        if not separator:
            continue
        reason = ""
        source_hint = ""
        origin = ""
        detail = ""
        for segment in [part.strip() for part in rest.split(" | ") if part.strip()]:
            key, sep, value = segment.partition("=")
            if sep != "=":
                continue
            if key == "reason":
                reason = value.strip()
            elif key == "source":
                source_hint = value.strip()
            elif key == "origin":
                origin = value.strip()
            elif key == "detail":
                detail = value.strip()
        if path:
            items.append({
                "resolvedPath": path,
                "reason": reason,
                "sourceHint": source_hint,
                "origin": origin,
                "detail": detail,
            })
    return normalize_semantic_inspection_neighborhood(items)


def count_semantic_inspection_hints(hints: dict[str, Any]) -> int:
    return (
        len(hints.get("entryPaths", []))
        + len(hints.get("testOraclePaths", []))
        + len(hints.get("oracleNames", []))
        + len(hints.get("symbolLikeNames", []))
        + len(hints.get("constants", []))
        + len(hints.get("downstreamTargets", []))
        + (1 if hints.get("verifierPatchContextPresent") else 0)
    )


def count_semantic_inspection_hints_consumed(
    hints: dict[str, Any],
    observability: dict[str, Any],
) -> int:
    if not isinstance(observability, dict):
        return 0
    read_paths = {
        str(path).replace("\\", "/")
        for path in observability.get("read_file_paths", [])
        if str(path).strip()
    }
    read_targets = {
        str(target)
        for target in observability.get("distinct_read_targets", [])
        if str(target).strip()
    }
    consumed = 0
    for path in [*hints.get("entryPaths", []), *hints.get("testOraclePaths", [])]:
        normalized = str(path).replace("\\", "/")
        if normalized in read_paths:
            consumed += 1
    for value in [
        *hints.get("oracleNames", []),
        *hints.get("symbolLikeNames", []),
        *hints.get("constants", []),
        *hints.get("downstreamTargets", []),
    ]:
        text = str(value)
        if any(text in target for target in read_targets):
            consumed += 1
    return consumed


def count_semantic_neighborhood_consumed(
    neighborhood: list[dict[str, str]],
    observability: dict[str, Any],
) -> int:
    if not isinstance(observability, dict):
        return 0
    read_paths = {
        str(path).replace("\\", "/")
        for path in observability.get("read_file_paths", [])
        if str(path).strip()
    }
    consumed = 0
    for item in neighborhood:
        path = str(item.get("resolvedPath") or "").replace("\\", "/")
        if path and path in read_paths:
            consumed += 1
    return consumed


def count_active_repo_context_consumed(
    neighborhood: list[dict[str, str]],
    observability: dict[str, Any],
) -> int:
    active_neighborhood = [
        item for item in neighborhood
        if semantic_neighborhood_origin(item) in ACTIVE_REPO_CONTEXT_ORIGINS
    ]
    return count_semantic_neighborhood_consumed(active_neighborhood, observability)


def build_context_quality_aggregates(records: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "priority_path_hit_count": sum(1 for item in records if item.get("priority_path_hit")),
        "referenced_file_hit_count": sum(1 for item in records if item.get("referenced_file_hit")),
        "semantic_second_hop_hit_count": sum(1 for item in records if item.get("semantic_second_hop_hit")),
        "active_repo_context_hit_count": sum(1 for item in records if item.get("active_repo_context_hit")),
        "semantic_direct_hint_hit_count": sum(1 for item in records if item.get("semantic_direct_hint_hit")),
        "semantic_combined_hit_count": sum(1 for item in records if item.get("semantic_combined_hit")),
        "semantic_second_hop_candidates": sum(len(item.get("semantic_second_hop_candidates") or []) for item in records),
        "active_repo_context_candidates": sum(len(item.get("active_repo_context_candidates") or []) for item in records),
        "semantic_direct_hint_candidates": sum(len(item.get("semantic_direct_hint_candidates") or []) for item in records),
        "semantic_combined_candidates": sum(len(item.get("semantic_combined_candidates") or item.get("semantic_combined_all_candidates") or []) for item in records),
        "semantic_second_hop_topk_hit_count": sum(1 for item in records if item.get("semantic_second_hop_topk_hit")),
        "active_repo_context_topk_hit_count": sum(1 for item in records if item.get("active_repo_context_topk_hit")),
        "semantic_combined_topk_hit_count": sum(1 for item in records if item.get("semantic_combined_topk_hit")),
        "semantic_neighborhood_present_count": sum(1 for item in records if item.get("semantic_neighborhood_present")),
        "semantic_neighborhood_hit_count": sum(1 for item in records if item.get("semantic_neighborhood_hit")),
        "semantic_neighborhood_candidates": sum(len(item.get("semantic_neighborhood_candidates") or []) for item in records),
        "semantic_neighborhood_consumed_count": sum(int(item.get("semantic_neighborhood_consumed_count") or 0) for item in records),
        "repository_context_error_count": sum(int(item.get("repository_context_error_count") or 0) for item in records),
        "active_repo_context_consumed_count": sum(int(item.get("active_repo_context_consumed_count") or 0) for item in records),
        "verifier_patch_context_present_count": sum(1 for item in records if item.get("verifier_patch_context_present")),
        "semantic_inspection_hint_count": sum(int(item.get("semantic_inspection_hint_count") or 0) for item in records),
        "semantic_inspection_consumed_count": sum(int(item.get("semantic_inspection_consumed_count") or 0) for item in records),
    }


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


def iter_instance_dirs(root: Path, summary: dict[str, Any]) -> list[Path]:
    output_roots = summary.get("output_roots")
    roots = [Path(item) for item in output_roots] if isinstance(output_roots, list) else [root]
    dirs: list[Path] = []
    for output_root in roots:
        if not output_root.exists():
            continue
        dirs.extend(path for path in output_root.iterdir() if path.is_dir() and (path / "meta.json").exists())
    return dirs


def load_process_metrics_by_id(root: Path) -> dict[str, dict[str, Any]]:
    payload = read_json_if_exists(root / "process_metrics.json") or {}
    instances = payload.get("instances") if isinstance(payload.get("instances"), list) else []
    return {
        str(item.get("id")): item
        for item in instances
        if isinstance(item, dict) and item.get("id")
    }


def resolve_primary_session_path(instance_dir: Path | None, meta: dict[str, Any]) -> Path | None:
    if not instance_dir:
        return None
    for key in SESSION_PATH_KEYS:
        candidate = meta.get(key)
        if isinstance(candidate, str) and candidate:
            path = Path(candidate)
            if not path.is_absolute():
                path = instance_dir / path
            if path.exists():
                return path
    attempt_sessions = sorted(
        instance_dir.glob("attempt*-session.json"),
        key=attempt_session_sort_key,
        reverse=True,
    )
    return attempt_sessions[0] if attempt_sessions else None


def attempt_session_sort_key(path: Path) -> tuple[int, str]:
    match = re.fullmatch(r"attempt(\d+)-session\.json", path.name)
    attempt = int(match.group(1)) if match else -1
    return attempt, path.name


def extract_retrieval_candidates(context_prompt: str) -> list[str]:
    candidates: list[str] = []
    in_section = False
    seen_candidate = False
    for raw_line in context_prompt.splitlines():
        line = raw_line.strip()
        if line == "Relevant files for the current task:":
            in_section = True
            continue
        if not in_section:
            continue
        if not line:
            if seen_candidate:
                break
            continue
        match = re.match(r"- ([^ |]+)", line)
        if match:
            candidates.append(match.group(1).replace("\\", "/"))
            seen_candidate = True
            continue
        if seen_candidate:
            break
    return candidates


def extract_referenced_files(context_prompt: str) -> list[str]:
    return [
        match.group(1).replace("\\", "/")
        for match in re.finditer(r"^Referenced file: (.*?)$", context_prompt, flags=re.MULTILINE)
    ]


def estimate_tokens_for_instance(instance_dir: Path | None) -> TokenEstimate:
    if not instance_dir:
        return TokenEstimate(input_tokens=0, output_tokens=0)
    total_input = 0
    total_output = 0
    for session_path in sorted(instance_dir.glob("attempt*-session.json")):
        estimate = estimate_tokens_for_session(read_json_if_exists(session_path) or {})
        total_input += estimate.input_tokens
        total_output += estimate.output_tokens
    return TokenEstimate(input_tokens=total_input, output_tokens=total_output)


def estimate_tokens_for_session(session: dict[str, Any]) -> TokenEstimate:
    task_run = session.get("taskRun") if isinstance(session.get("taskRun"), dict) else {}
    base_text = "\n\n".join([
        str(task_run.get("task") or ""),
        str(task_run.get("contextPrompt") or ""),
    ])
    events = session.get("events") if isinstance(session.get("events"), list) else []
    input_chars = 0
    output_chars = 0
    history_chars = 0
    for event in events:
        if not isinstance(event, dict):
            continue
        content = str(event.get("content") or "")
        role = event.get("role")
        if role == "assistant":
            input_chars += len(base_text) + history_chars
            output_chars += len(content)
        history_chars += len(content)
    return TokenEstimate(
        input_tokens=estimate_token_count(input_chars),
        output_tokens=estimate_token_count(output_chars),
    )


def estimate_token_count(char_count: int) -> int:
    return max(0, round(char_count / DEFAULT_TOKEN_CHARS))


def sum_token_estimates(records: list[dict[str, Any]]) -> TokenEstimate:
    return TokenEstimate(
        input_tokens=sum(int(record.get("estimated_input_tokens") or 0) for record in records),
        output_tokens=sum(int(record.get("estimated_output_tokens") or 0) for record in records),
    )


def estimate_cost(
    token_estimate: TokenEstimate,
    *,
    input_price_per_mtok: float,
    output_price_per_mtok: float,
) -> float:
    return (
        token_estimate.input_tokens / 1_000_000 * input_price_per_mtok
        + token_estimate.output_tokens / 1_000_000 * output_price_per_mtok
    )


def collect_offline_category_counts(offline_compare: dict[str, Any]) -> dict[str, Any]:
    comparisons = offline_compare.get("comparisons")
    if not isinstance(comparisons, dict):
        return {}
    return {
        str(label): comparison.get("category_counts", {})
        for label, comparison in comparisons.items()
        if isinstance(comparison, dict)
    }


def build_case_notes(
    offline_compare: dict[str, Any],
    records: list[dict[str, Any]],
) -> dict[str, Any]:
    success_ids = [
        record["instance_id"]
        for record in records
        if record.get("official_status") == "resolved" or record.get("status") == "resolved"
    ]
    failure_ids = [
        record["instance_id"]
        for record in records
        if record.get("official_status") not in {"resolved", "passed"}
        and record.get("status") not in {"resolved", "passed"}
    ]
    failure_example = find_first_offline_instance(offline_compare, failure_ids)
    return {
        "suggested_success_instance_ids": success_ids[:6],
        "suggested_failure_example": failure_example,
    }


def find_first_offline_instance(
    offline_compare: dict[str, Any],
    instance_ids: list[str],
) -> dict[str, Any] | None:
    for instance_id in instance_ids:
        found = find_offline_instance(offline_compare, instance_id)
        if found is not None:
            return found
    return None


def find_offline_instance(offline_compare: dict[str, Any], instance_id: str) -> dict[str, Any] | None:
    comparisons = offline_compare.get("comparisons")
    if not isinstance(comparisons, dict):
        return None
    for comparison in comparisons.values():
        if not isinstance(comparison, dict):
            continue
        instances = comparison.get("instances")
        if not isinstance(instances, list):
            continue
        for item in instances:
            if isinstance(item, dict) and item.get("instance_id") == instance_id:
                return item
    return None


def hit_count(records: list[dict[str, Any]], candidate_key: str, k: int) -> int:
    return sum(
        1
        for record in records
        if has_hit(record.get(candidate_key, []), record.get("gold_changed_files", []), k)
    )


def has_hit(candidates: Any, gold_files: Any, k: int) -> bool:
    if not isinstance(candidates, list) or not isinstance(gold_files, list):
        return False
    gold = {str(item).replace("\\", "/") for item in gold_files}
    return bool(set(str(item).replace("\\", "/") for item in candidates[:k]) & gold)


def has_any_hit(candidates: Any, gold_files: Any) -> bool:
    return has_hit(candidates, gold_files, len(candidates) if isinstance(candidates, list) else 0)


def merge_unique(values: list[Any]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        text = str(value).replace("\\", "/").strip()
        if not text or text in seen:
            continue
        result.append(text)
        seen.add(text)
    return result


def count_list_or_number(
    payload: dict[str, Any],
    *,
    list_keys: list[str],
    count_keys: list[str],
) -> int:
    for count_key in count_keys:
        value = payload.get(count_key)
        if isinstance(value, int):
            return value
    for list_key in list_keys:
        values = payload.get(list_key)
        if isinstance(values, list):
            return len(values)
    return 0


def rate(numerator: int, denominator: int) -> float:
    return round(numerator / denominator, 4) if denominator else 0.0


def read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def read_json_if_exists(path: Path | None) -> dict[str, Any] | None:
    if not path or not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def render_markdown(report: dict[str, Any]) -> str:
    main = report["main_results"]
    efficiency = report["efficiency"]
    lines = [
        "# SWE-bench Lite25 Evaluation Report",
        "",
        f"- Root: `{report['root']}`",
        f"- Total instances: {report['total']}",
        "",
        "## Main Results",
        "",
        "| Metric | Value |",
        "|---|---:|",
        f"| Official resolved | {main['official_resolved_count']} |",
        f"| Official resolution rate | {main['official_resolution_rate_total'] * 100:.2f}% |",
        f"| Prediction emitted | {main['prediction_emitted_count']} |",
        f"| Prediction emitted rate | {main['prediction_emitted_rate'] * 100:.2f}% |",
        f"| Patch generation count | {main['patch_present_count']} |",
        f"| Patch generation rate | {main['patch_generation_rate'] * 100:.2f}% |",
        f"| Context Top-1 hit rate | {main['context_top1_hit_rate'] * 100:.2f}% |",
        f"| Context Top-5 hit rate | {main['context_top5_hit_rate'] * 100:.2f}% |",
        f"| Retrieval-only Top-1 hit rate | {main['retrieval_only_top1_hit_rate'] * 100:.2f}% |",
        f"| Retrieval-only Top-5 hit rate | {main['retrieval_only_top5_hit_rate'] * 100:.2f}% |",
        f"| Priority path hit count | {main.get('priority_path_hit_count', 0)} |",
        f"| Referenced file hit count | {main.get('referenced_file_hit_count', 0)} |",
        f"| Semantic direct hint hit count | {main.get('semantic_direct_hint_hit_count', 0)} |",
        f"| Semantic direct hint candidates | {main.get('semantic_direct_hint_candidates', 0)} |",
        f"| Semantic second-hop hit count | {main.get('semantic_second_hop_hit_count', 0)} |",
        f"| Semantic second-hop candidates | {main.get('semantic_second_hop_candidates', 0)} |",
        f"| Semantic second-hop Top-5 hit count | {main.get('semantic_second_hop_topk_hit_count', 0)} |",
        f"| Active repo-context hit count | {main.get('active_repo_context_hit_count', 0)} |",
        f"| Active repo-context candidates | {main.get('active_repo_context_candidates', 0)} |",
        f"| Active repo-context Top-5 hit count | {main.get('active_repo_context_topk_hit_count', 0)} |",
        f"| Active repo-context consumed | {main.get('active_repo_context_consumed_count', 0)} |",
        f"| Semantic combined hit count | {main.get('semantic_combined_hit_count', 0)} |",
        f"| Semantic combined candidates | {main.get('semantic_combined_candidates', 0)} |",
        f"| Semantic combined Top-5 hit count | {main.get('semantic_combined_topk_hit_count', 0)} |",
        f"| Semantic neighborhood present | {main.get('semantic_neighborhood_present_count', 0)} |",
        f"| Semantic neighborhood hit count | {main.get('semantic_neighborhood_hit_count', 0)} |",
        f"| Semantic neighborhood candidates | {main.get('semantic_neighborhood_candidates', 0)} |",
        f"| Semantic neighborhood consumed | {main.get('semantic_neighborhood_consumed_count', 0)} |",
        f"| Repository context errors | {main.get('repository_context_error_count', 0)} |",
        f"| Verifier patch context present | {main.get('verifier_patch_context_present_count', 0)} |",
        f"| Semantic inspection hints | {main.get('semantic_inspection_hint_count', 0)} |",
        f"| Semantic inspection consumed | {main.get('semantic_inspection_consumed_count', 0)} |",
        f"| Verification execution rate | {main['verification_execution_rate'] * 100:.2f}% |",
        "",
        "## Wrapper Schema Metrics",
        "",
        "| Metric | Value |",
        "|---|---:|",
        f"| Wrapper accepted | {report.get('wrapper_accepted_count', 0)} |",
        f"| Prediction submitted | {report.get('prediction_submitted_count', 0)} |",
        f"| Pre-submit passed (submitted) | {report.get('pre_submit_passed_for_submitted_count', 0)} |",
        f"| Pre-submit passed (any) | {report.get('pre_submit_passed_count_any', report.get('pre_submit_passed_count', 0))} |",
        f"| Wrapper/official mismatch | {report.get('wrapper_official_mismatch_count', 0)} |",
        f"| Clean query used | {report.get('clean_query_used_count', 0)} |",
        f"| Full-task fallback | {report.get('full_task_fallback_count', 0)} |",
        f"| Test-only patches | {report.get('test_only_patch_count', 0)} |",
        "",
        "## Efficiency",
        "",
        "| Metric | Value |",
        "|---|---:|",
        f"| Average runtime | {efficiency['average_duration_min']:.2f} min |",
        f"| Average attempts | {efficiency['average_attempts']:.2f} |",
        f"| Average model turns | {efficiency['average_model_turns']:.2f} |",
        f"| Average tool calls | {efficiency['average_tool_calls']:.2f} |",
        f"| Estimated average input tokens | {efficiency['estimated_input_tokens_average']:.2f} |",
        f"| Estimated average output tokens | {efficiency['estimated_output_tokens_average']:.2f} |",
        f"| Estimated average cost | {efficiency['estimated_average_cost']:.6f} |",
        "",
        "## Stage Counts",
        "",
        "```json",
        json.dumps(report.get("stage_counts", {}), ensure_ascii=False, indent=2),
        "```",
        "",
        "## Offline Category Counts",
        "",
        "```json",
        json.dumps(report.get("offline_category_counts", {}), ensure_ascii=False, indent=2),
        "```",
    ]
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    raise SystemExit(main())
