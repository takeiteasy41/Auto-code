from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from scripts.swebench_eval.build_wrapper_offline_compare_report import (
    build_compare_report,
    load_run,
    parse_labeled_root,
)


class WrapperOfflineCompareReportTests(unittest.TestCase):
    def test_classifies_gate_regression_nonsemantic_and_success(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            current_root = root / "current"
            old_root = root / "old"
            self._write_chain_report(
                current_root,
                [
                    {
                        "instance_id": "gate",
                        "stage": "patch_acceptance_gate",
                        "status": "rejected_patch",
                        "patch_present": True,
                        "prediction_emitted": False,
                        "diagnostic_flags": ["network_error", "model_transport_error"],
                        "patch_acceptance_errors": [
                            "shape_matrix_local_sibling_incomplete: changed=a; missing=b"
                        ],
                    },
                    {
                        "instance_id": "regression",
                        "stage": "safety_or_shape_gate",
                        "status": "agent_failed",
                        "patch_present": False,
                        "prediction_emitted": False,
                        "diagnostic_flags": ["evidence_shape_matrix_gate"],
                    },
                    {
                        "instance_id": "env",
                        "stage": "verification_environment_block",
                        "status": "agent_blocked",
                        "patch_present": False,
                        "prediction_emitted": False,
                        "diagnostic_flags": ["verification_environment_failed"],
                    },
                    {
                        "instance_id": "success",
                        "stage": "success",
                        "status": "resolved",
                        "patch_present": True,
                        "prediction_emitted": True,
                        "official_status": "resolved",
                    },
                ],
            )
            for instance_id in ["gate", "regression", "env", "success"]:
                self._write_meta(
                    old_root,
                    instance_id,
                    {
                        "status": "resolved",
                        "patch_path": str(old_root / instance_id / "patch.diff"),
                        "prediction_record": {"instance_id": instance_id},
                    },
                )

            report = build_compare_report(
                current=load_run(("current", current_root)),
                old_runs=[load_run(("old", old_root))],
            )
            counts = report["comparisons"]["old"]["category_counts"]

            self.assertEqual(counts["current_gate_correct_rejection"], 1)
            self.assertEqual(counts["current_patch_generation_regression"], 1)
            self.assertEqual(counts["current_nonsemantic_failure"], 1)
            self.assertEqual(counts["current_success"], 1)

    def test_gate_stage_wins_over_early_transport_flags(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            current_root = root / "current"
            old_root = root / "old"
            self._write_chain_report(
                current_root,
                [
                    {
                        "instance_id": "non-live",
                        "stage": "patch_acceptance_gate",
                        "status": "rejected_patch",
                        "patch_present": True,
                        "prediction_emitted": False,
                        "diagnostic_flags": ["network_error", "model_transport_error"],
                        "patch_acceptance_errors": [
                            "non_live_implementation_change: pkg/mod.py | categories=comment"
                        ],
                    },
                ],
            )
            self._write_meta(
                old_root,
                "non-live",
                {
                    "status": "agent_failed",
                    "patch_path": None,
                    "prediction_record": None,
                },
            )

            report = build_compare_report(
                current=load_run(("current", current_root)),
                old_runs=[load_run(("old", old_root))],
            )

            self.assertEqual(
                report["comparisons"]["old"]["instances"][0]["category"],
                "current_gate_correct_rejection",
            )

    def test_loads_legacy_summary_results_without_meta(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            old_root = root / "legacy"
            old_root.mkdir()
            (old_root / "summary.json").write_text(
                json.dumps({
                    "results": [
                        {
                            "instance_id": "legacy-prediction",
                            "status": "resolved",
                            "patch_path": str(old_root / "patch.diff"),
                            "prediction_record": {"instance_id": "legacy-prediction"},
                            "attempt_count": 2,
                        }
                    ]
                }),
                encoding="utf-8",
            )

            loaded = load_run(("legacy", old_root))
            record = loaded["records"]["legacy-prediction"]

            self.assertTrue(record["prediction_emitted"])
            self.assertTrue(record["patch_present"])
            self.assertEqual(record["stage"], "prediction_emitted")

    def test_parse_labeled_root_accepts_explicit_label(self) -> None:
        label, path = parse_labeled_root("step13=E:/tmp/old")

        self.assertEqual(label, "step13")
        self.assertEqual(path, Path("E:/tmp/old"))

    def _write_meta(
        self,
        root: Path,
        instance_id: str,
        payload: dict[str, object],
    ) -> None:
        instance_dir = root / instance_id
        instance_dir.mkdir(parents=True, exist_ok=True)
        meta = {
            "instance_id": instance_id,
            "attempt_count": 1,
            **payload,
        }
        (instance_dir / "meta.json").write_text(json.dumps(meta), encoding="utf-8")

    def _write_chain_report(
        self,
        root: Path,
        instances: list[dict[str, object]],
    ) -> None:
        root.mkdir(parents=True, exist_ok=True)
        for instance in instances:
            instance_id = str(instance["instance_id"])
            self._write_meta(
                root,
                instance_id,
                {
                    "status": instance.get("status"),
                    "prediction_emitted": instance.get("prediction_emitted"),
                    "patch_path": (
                        str(root / instance_id / "patch.diff")
                        if instance.get("patch_present")
                        else None
                    ),
                    "diagnostic_flags": instance.get("diagnostic_flags", []),
                    "patch_acceptance_errors": instance.get(
                        "patch_acceptance_errors",
                        [],
                    ),
                },
            )
        (root / "chain-report.json").write_text(
            json.dumps({"instances": instances}),
            encoding="utf-8",
        )


if __name__ == "__main__":
    unittest.main()
