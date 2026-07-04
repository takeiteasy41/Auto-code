from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.swebench_wrapper.run_batch import build_summary


def main() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        output_root = Path(temp_dir)
        meta_path = output_root / "meta.json"
        summary_path = output_root / "summary.json"

        result_one = {
            "instance_id": "repo__one",
            "status": "resolved",
            "structured_retry_target_gate_observability": {
                "read_only_loop_before_diff": 2,
                "verification_before_diff": 1,
                "verification_before_diff_inspection": 1,
                "final_before_diff": 0,
                "final_before_diff_inspection": 1,
            },
            "latest_attempt_structured_retry_target_gate_observability": {
                "read_only_loop_before_diff": 2,
                "verification_before_diff": 1,
                "verification_before_diff_inspection": 1,
                "final_before_diff": 0,
                "final_before_diff_inspection": 1,
            },
            "attempt_logs": [
                {
                    "attempt": 1,
                    "structured_retry_target_gate_observability": {
                        "read_only_loop_before_diff": 2,
                        "verification_before_diff": 1,
                        "verification_before_diff_inspection": 1,
                        "final_before_diff": 0,
                        "final_before_diff_inspection": 1,
                    },
                }
            ],
        }
        result_two = {
            "instance_id": "repo__two",
            "status": "failed",
            "structured_retry_target_gate_observability": {
                "read_only_loop_before_diff": 0,
                "verification_before_diff": 0,
                "verification_before_diff_inspection": 0,
                "final_before_diff": 1,
                "final_before_diff_inspection": 1,
            },
            "latest_attempt_structured_retry_target_gate_observability": {
                "read_only_loop_before_diff": 0,
                "verification_before_diff": 0,
                "verification_before_diff_inspection": 0,
                "final_before_diff": 1,
                "final_before_diff_inspection": 1,
            },
            "attempt_logs": [
                {
                    "attempt": 1,
                    "structured_retry_target_gate_observability": {
                        "read_only_loop_before_diff": 0,
                        "verification_before_diff": 0,
                        "verification_before_diff_inspection": 0,
                        "final_before_diff": 1,
                        "final_before_diff_inspection": 1,
                    },
                }
            ],
        }

        meta_path.write_text(
            json.dumps(result_one, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        summary = build_summary([result_one, result_two])
        summary_path.write_text(
            json.dumps(summary, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        consumer_report = consume_retry_gate_observability(
            meta_path=meta_path,
            summary_path=summary_path,
        )

        assert consumer_report["meta"]["selected_attempt"] == {
            "read_only_loop_before_diff": 2,
            "verification_before_diff": 1,
            "verification_before_diff_inspection": 1,
            "final_before_diff": 0,
            "final_before_diff_inspection": 1,
        }
        assert consumer_report["meta"]["latest_attempt"] == {
            "read_only_loop_before_diff": 2,
            "verification_before_diff": 1,
            "verification_before_diff_inspection": 1,
            "final_before_diff": 0,
            "final_before_diff_inspection": 1,
        }
        assert consumer_report["meta"]["attempt_log_last"] == {
            "read_only_loop_before_diff": 2,
            "verification_before_diff": 1,
            "verification_before_diff_inspection": 1,
            "final_before_diff": 0,
            "final_before_diff_inspection": 1,
        }
        assert consumer_report["summary"]["selected_attempt_totals"] == {
            "read_only_loop_before_diff": 2,
            "verification_before_diff": 1,
            "verification_before_diff_inspection": 1,
            "final_before_diff": 1,
            "final_before_diff_inspection": 2,
        }
        assert consumer_report["summary"]["latest_attempt_totals"] == {
            "read_only_loop_before_diff": 2,
            "verification_before_diff": 1,
            "verification_before_diff_inspection": 1,
            "final_before_diff": 1,
            "final_before_diff_inspection": 2,
        }

        print(json.dumps(consumer_report, ensure_ascii=False, indent=2))
        print("Structured retry target gate consumer smoke passed.")


def consume_retry_gate_observability(
    *,
    meta_path: Path,
    summary_path: Path,
) -> dict[str, dict[str, dict[str, int]]]:
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    summary = json.loads(summary_path.read_text(encoding="utf-8"))

    return {
        "meta": {
            "selected_attempt": _read_gate_counts(
                meta,
                "structured_retry_target_gate_observability",
            ),
            "latest_attempt": _read_gate_counts(
                meta,
                "latest_attempt_structured_retry_target_gate_observability",
            ),
            "attempt_log_last": _read_gate_counts(
                (meta.get("attempt_logs") or [])[-1],
                "structured_retry_target_gate_observability",
            ),
        },
        "summary": {
            "selected_attempt_totals": _read_gate_counts(
                summary,
                "structured_retry_target_gate_observability_totals",
            ),
            "latest_attempt_totals": _read_gate_counts(
                summary,
                "latest_attempt_structured_retry_target_gate_observability_totals",
            ),
        },
    }


def _read_gate_counts(payload: object, key: str) -> dict[str, int]:
    if not isinstance(payload, dict):
        raise TypeError(f"Expected dict payload for {key}")
    counts = payload.get(key)
    if not isinstance(counts, dict):
        raise KeyError(f"Missing or invalid {key}")

    expected_keys = (
        "read_only_loop_before_diff",
        "verification_before_diff",
        "verification_before_diff_inspection",
        "final_before_diff",
        "final_before_diff_inspection",
    )
    result: dict[str, int] = {}
    for expected_key in expected_keys:
        value = counts.get(expected_key)
        if not isinstance(value, int):
            raise KeyError(f"Missing or invalid {key}.{expected_key}")
        result[expected_key] = value
    return result


if __name__ == "__main__":
    main()
