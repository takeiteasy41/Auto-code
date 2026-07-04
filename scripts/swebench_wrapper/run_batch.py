from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

from .prompt_builder import (
    normalize_prompt_profile,
)
from .run_instance import (
    InstanceSpec,
    _instance_spec_from_payload,
    load_config,
    run_single_instance,
)


PREFLIGHT_OUTPUT_ROOT_NAME = "_preflight"


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Run auto-code over a prepared SWE-bench manifest.")
    parser.add_argument("--config", required=True, help="Path to wrapper config JSON.")
    parser.add_argument("--manifest", required=True, help="Path to manifest JSONL.")
    parser.add_argument("--output-root", required=True, help="Root directory for per-instance outputs.")
    parser.add_argument("--predictions-path", required=True, help="Destination predictions JSONL.")
    parser.add_argument("--limit", type=int, default=None, help="Optional max number of instances to run.")
    parser.add_argument(
        "--prompt-profile",
        default=None,
        help="Optional prompt profile override for every instance in this batch. Unknown values fall back to default.",
    )
    parser.add_argument(
        "--preflight-instance-id",
        default=None,
        help=(
            "Optional manifest instance to run once before the formal batch. "
            "Artifacts are written under <output-root>/_preflight and excluded from formal statistics."
        ),
    )
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    config = load_config(Path(args.config))
    manifest_path = Path(args.manifest)
    output_root = Path(args.output_root)
    predictions_path = Path(args.predictions_path)
    output_root.mkdir(parents=True, exist_ok=True)
    predictions_path.parent.mkdir(parents=True, exist_ok=True)

    specs = load_manifest(manifest_path)
    if args.prompt_profile:
        normalized_prompt_profile = normalize_prompt_profile(args.prompt_profile)
        specs = [
            replace(spec, prompt_profile=normalized_prompt_profile)
            for spec in specs
        ]
    preflight_spec = (
        find_instance_spec(specs, args.preflight_instance_id)
        if args.preflight_instance_id
        else None
    )
    if args.limit is not None:
        specs = specs[: args.limit]

    started_at_monotonic = time.monotonic()
    if args.preflight_instance_id:
        if preflight_spec is None:
            write_batch_progress(
                output_root,
                status="preflight_failed",
                completed=0,
                total=len(specs),
                last_instance_id=args.preflight_instance_id,
                predictions_path=predictions_path,
                elapsed_seconds=time.monotonic() - started_at_monotonic,
                error_message=(
                    "Preflight instance id was not found in the manifest: "
                    f"{args.preflight_instance_id}"
                ),
            )
            return 1
        preflight_exit_code = run_batch_preflight(
            config=config,
            spec=preflight_spec,
            output_root=output_root,
            predictions_path=predictions_path,
            total=len(specs),
            started_at_monotonic=started_at_monotonic,
        )
        if preflight_exit_code != 0:
            return preflight_exit_code

    predictions_path.write_text("", encoding="utf-8")
    results: list[dict[str, Any]] = []
    write_batch_progress(
        output_root,
        status="running",
        completed=0,
        total=len(specs),
        predictions_path=predictions_path,
        elapsed_seconds=0.0,
    )

    try:
        for index, spec in enumerate(specs, start=1):
            instance_dir = output_root / sanitize_instance_id(spec.instance_id)
            result = run_single_instance(config, spec, instance_dir)
            results.append(result)
            prediction = result.get("prediction_record")
            if prediction:
                with predictions_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(prediction, ensure_ascii=False) + "\n")
            write_batch_progress(
                output_root,
                status="running",
                completed=index,
                total=len(specs),
                last_instance_id=spec.instance_id,
                predictions_path=predictions_path,
                elapsed_seconds=time.monotonic() - started_at_monotonic,
            )
    except Exception:
        write_batch_progress(
            output_root,
            status="failed",
            completed=len(results),
            total=len(specs),
            last_instance_id=results[-1].get("instance_id") if results else None,
            predictions_path=predictions_path,
            elapsed_seconds=time.monotonic() - started_at_monotonic,
        )
        raise

    summary = build_summary(results)
    summary_path = output_root / "summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    retry_manifest_specs = build_retry_manifest_specs(results)
    if retry_manifest_specs:
        retry_manifest_path = output_root / "retry-manifest.jsonl"
        write_manifest(retry_manifest_specs, retry_manifest_path)
        summary["retry_manifest_path"] = str(retry_manifest_path)
        summary["retry_instance_ids"] = [spec.instance_id for spec in retry_manifest_specs]
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    except UnicodeEncodeError:
        print(json.dumps(summary, ensure_ascii=True, indent=2))
    write_batch_progress(
        output_root,
        status="completed",
        completed=len(results),
        total=len(specs),
        last_instance_id=results[-1].get("instance_id") if results else None,
        predictions_path=predictions_path,
        summary_path=summary_path,
        elapsed_seconds=time.monotonic() - started_at_monotonic,
    )
    return 0


def load_manifest(path: Path) -> list[InstanceSpec]:
    specs: list[InstanceSpec] = []
    for line_number, raw_line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        line = raw_line.strip()
        if not line:
            continue
        payload = json.loads(line)
        try:
            specs.append(_instance_spec_from_payload(payload))
        except Exception as error:
            raise ValueError(f"Invalid manifest record at line {line_number}: {error}") from error
    return specs


def find_instance_spec(specs: list[InstanceSpec], instance_id: str) -> InstanceSpec | None:
    for spec in specs:
        if spec.instance_id == instance_id:
            return spec
    return None


def run_batch_preflight(
    *,
    config: Any,
    spec: InstanceSpec,
    output_root: Path,
    predictions_path: Path,
    total: int,
    started_at_monotonic: float,
) -> int:
    preflight_root = output_root / PREFLIGHT_OUTPUT_ROOT_NAME
    preflight_instance_dir = preflight_root / sanitize_instance_id(spec.instance_id)
    write_batch_progress(
        output_root,
        status="preflight_running",
        completed=0,
        total=total,
        last_instance_id=spec.instance_id,
        predictions_path=predictions_path,
        elapsed_seconds=time.monotonic() - started_at_monotonic,
    )
    try:
        result = run_single_instance(config, spec, preflight_instance_dir)
    except Exception as error:
        write_batch_progress(
            output_root,
            status="preflight_failed",
            completed=0,
            total=total,
            last_instance_id=spec.instance_id,
            predictions_path=predictions_path,
            elapsed_seconds=time.monotonic() - started_at_monotonic,
            error_message=f"Preflight raised {type(error).__name__}: {error}",
        )
        raise

    summary_path = write_preflight_summary(preflight_root, spec, result)
    if preflight_failed(result):
        write_batch_progress(
            output_root,
            status="preflight_failed",
            completed=0,
            total=total,
            last_instance_id=spec.instance_id,
            predictions_path=predictions_path,
            summary_path=summary_path,
            elapsed_seconds=time.monotonic() - started_at_monotonic,
            error_message=(
                "Preflight returned wrapper_error for instance "
                f"{spec.instance_id}"
            ),
        )
        return 1

    write_batch_progress(
        output_root,
        status="preflight_completed",
        completed=0,
        total=total,
        last_instance_id=spec.instance_id,
        predictions_path=predictions_path,
        summary_path=summary_path,
        elapsed_seconds=time.monotonic() - started_at_monotonic,
    )
    return 0


def write_preflight_summary(
    preflight_root: Path,
    spec: InstanceSpec,
    result: dict[str, Any],
) -> Path:
    preflight_root.mkdir(parents=True, exist_ok=True)
    result_for_summary = dict(result)
    result_for_summary.setdefault("instance_id", spec.instance_id)
    summary = build_summary([result_for_summary])
    summary["preflight"] = True
    summary["formal_statistics_excluded"] = True
    summary["output_root"] = str(preflight_root)
    summary_path = preflight_root / "summary.json"
    summary_path.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return summary_path


def preflight_failed(result: dict[str, Any]) -> bool:
    return result.get("status") == "wrapper_error"


def build_summary(results: list[dict[str, Any]]) -> dict[str, Any]:
    counts = Counter(result.get("status", "unknown") for result in results)
    wrapper_outcome_counts = Counter(result.get("wrapper_outcome", "unknown") for result in results)
    patch_candidate_status_counts = Counter(
        result.get("patch_candidate_status", "unknown")
        for result in results
    )
    local_verification_status_counts = Counter(
        result.get("local_verification_status", "unknown")
        for result in results
    )
    semantic_confidence_counts = Counter(
        result.get("semantic_confidence", "unknown")
        for result in results
    )
    official_status_counts = Counter(
        "unset" if result.get("official_status") is None else str(result.get("official_status"))
        for result in results
    )
    prediction_emitted_instance_ids = [
        result["instance_id"]
        for result in results
        if _result_prediction_emitted(result)
    ]
    patch_accepted_instance_ids = [
        result["instance_id"]
        for result in results
        if _result_patch_accepted(result)
    ]
    missing_prediction_ids = [
        result["instance_id"]
        for result in results
        if not _result_prediction_emitted(result)
    ]
    structured_retry_target_gate_observability_totals = {
        "read_only_loop_before_diff": 0,
        "verification_before_diff": 0,
        "verification_before_diff_inspection": 0,
        "final_before_diff": 0,
        "final_before_diff_inspection": 0,
    }
    latest_attempt_structured_retry_target_gate_observability_totals = {
        "read_only_loop_before_diff": 0,
        "verification_before_diff": 0,
        "verification_before_diff_inspection": 0,
        "final_before_diff": 0,
        "final_before_diff_inspection": 0,
    }
    for result in results:
        _merge_structured_retry_target_gate_counts(
            structured_retry_target_gate_observability_totals,
            result.get("structured_retry_target_gate_observability"),
        )
        _merge_structured_retry_target_gate_counts(
            latest_attempt_structured_retry_target_gate_observability_totals,
            result.get("latest_attempt_structured_retry_target_gate_observability"),
        )
    return {
        "total": len(results),
        "status_counts": dict(counts),
        "prediction_count": len(prediction_emitted_instance_ids),
        "prediction_emitted_count": len(prediction_emitted_instance_ids),
        "patch_accepted_count": len(patch_accepted_instance_ids),
        "wrapper_accepted_count": len(patch_accepted_instance_ids),
        "prediction_emitted_instance_ids": prediction_emitted_instance_ids,
        "patch_accepted_instance_ids": patch_accepted_instance_ids,
        "wrapper_accepted_instance_ids": patch_accepted_instance_ids,
        "missing_prediction_ids": missing_prediction_ids,
        "wrapper_outcome_counts": dict(wrapper_outcome_counts),
        "patch_candidate_status_counts": dict(patch_candidate_status_counts),
        "local_verification_status_counts": dict(local_verification_status_counts),
        "semantic_confidence_counts": dict(semantic_confidence_counts),
        "official_status_counts": dict(official_status_counts),
        "structured_retry_target_gate_observability_totals": (
            structured_retry_target_gate_observability_totals
        ),
        "latest_attempt_structured_retry_target_gate_observability_totals": (
            latest_attempt_structured_retry_target_gate_observability_totals
        ),
        "retry_candidate_ids": [
            result["instance_id"]
            for result in results
            if is_retry_candidate(result)
        ],
        "legacy_resolved_instance_ids": [
            result["instance_id"]
            for result in results
            if result.get("status") == "resolved"
        ],
        "resolved_instance_ids": [
            result["instance_id"]
            for result in results
            if result.get("status") == "resolved"
        ],
        "results": results,
    }


def _merge_structured_retry_target_gate_counts(
    totals: dict[str, int],
    value: Any,
) -> None:
    if not isinstance(value, dict):
        return
    for key in list(totals.keys()):
        totals[key] += _coerce_non_negative_int(value.get(key))


def _coerce_non_negative_int(value: Any) -> int:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return max(0, value)
    if isinstance(value, str):
        try:
            return max(0, int(value.strip()))
        except ValueError:
            return 0
    return 0


def _result_prediction_emitted(result: dict[str, Any]) -> bool:
    if "prediction_emitted" in result:
        return bool(result.get("prediction_emitted"))
    return bool(result.get("prediction_record"))


def _result_patch_accepted(result: dict[str, Any]) -> bool:
    if "patch_accepted" in result:
        return bool(result.get("patch_accepted"))
    return bool(result.get("prediction_record"))


def sanitize_instance_id(instance_id: str) -> str:
    return "".join(
        character if character.isalnum() or character in ("-", "_", ".") else "_"
        for character in instance_id
    )


def render_progress_bar(completed: int, total: int, width: int = 24) -> str:
    if total <= 0:
        return "[" + "-" * width + "]"
    clamped_completed = max(0, min(completed, total))
    filled = round((clamped_completed / total) * width)
    return "[" + "#" * filled + "-" * (width - filled) + "]"


def write_batch_progress(
    output_root: Path,
    *,
    status: str,
    completed: int,
    total: int,
    predictions_path: Path,
    elapsed_seconds: float,
    last_instance_id: str | None = None,
    summary_path: Path | None = None,
    error_message: str | None = None,
) -> None:
    output_root.mkdir(parents=True, exist_ok=True)
    percent = (completed / total * 100.0) if total else 0.0
    progress_bar = render_progress_bar(completed, total)
    payload: dict[str, Any] = {
        "status": status,
        "completed": completed,
        "total": total,
        "percent": round(percent, 2),
        "progress_bar": progress_bar,
        "last_instance_id": last_instance_id,
        "elapsed_seconds": round(elapsed_seconds, 1),
        "predictions_path": str(predictions_path),
    }
    if summary_path is not None:
        payload["summary_path"] = str(summary_path)
    if error_message is not None:
        payload["error_message"] = error_message
    (output_root / "progress.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    lines = [
        f"# {output_root.name} Progress",
        "",
        f"- Status: `{status}`",
        f"- Progress: {progress_bar} {completed}/{total} {percent:.2f}%",
        f"- Elapsed: {_format_elapsed_seconds(elapsed_seconds)}",
        f"- Predictions: `{predictions_path}`",
    ]
    if last_instance_id:
        lines.append(f"- Last instance: `{last_instance_id}`")
    if summary_path is not None:
        lines.append(f"- Summary: `{summary_path}`")
    if error_message:
        lines.append(f"- Error: `{error_message}`")
    (output_root / "progress.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _format_elapsed_seconds(seconds: float) -> str:
    total_seconds = max(0, int(seconds))
    minutes, second_remainder = divmod(total_seconds, 60)
    hours, minute_remainder = divmod(minutes, 60)
    if hours:
        return f"{hours}h {minute_remainder}m {second_remainder}s"
    if minutes:
        return f"{minute_remainder}m {second_remainder}s"
    return f"{second_remainder}s"


def build_retry_manifest_specs(results: list[dict[str, Any]]) -> list[InstanceSpec]:
    specs: list[InstanceSpec] = []
    for result in results:
        if not is_retry_candidate(result):
            continue
        payload = result.get("spec")
        if not isinstance(payload, dict):
            continue
        payload = dict(payload)
        retry_note = (
            "Previous wrapper run produced no usable repository diff. "
            "Re-run with emphasis on the fail-to-pass tests first, keep the change minimal, "
            "and leave the patch in the worktree even if the session protocol fails at the end."
        )
        existing_retry = str(payload.get("retry_instructions") or "").strip()
        payload["retry_instructions"] = (
            f"{existing_retry}\n{retry_note}".strip() if existing_retry else retry_note
        )
        specs.append(_instance_spec_from_payload(payload))
    return specs


def write_manifest(specs: list[InstanceSpec], destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("w", encoding="utf-8") as fh:
        for spec in specs:
            fh.write(json.dumps(asdict(spec), ensure_ascii=False) + "\n")


def is_retry_candidate(result: dict[str, Any]) -> bool:
    if result.get("prediction_record"):
        return False

    flags = set(result.get("diagnostic_flags") or [])
    if "protocol_error" in flags or "step_limit" in flags:
        return True

    if result.get("status") in {"agent_completed_no_diff", "no_patch"}:
        return True

    if result.get("task_status") == "completed" and result.get("final_summary"):
        return True

    return False


if __name__ == "__main__":
    raise SystemExit(main())
