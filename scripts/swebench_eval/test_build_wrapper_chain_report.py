import json
import tempfile
import unittest
from pathlib import Path

from scripts.swebench_eval.build_wrapper_chain_report import (
    build_report,
    classify_instance,
    expand_output_roots,
)


class WrapperChainReportTests(unittest.TestCase):
    def test_classifies_official_unresolved_after_prediction(self):
        meta = {
            "status": "resolved",
            "prediction_emitted": True,
            "patch_path": "patch.diff",
            "diagnostic_flags": [],
        }
        self.assertEqual(classify_instance(meta, "unresolved"), "official_semantic_failure")

    def test_classifies_shape_gate_before_generic_step_limit(self):
        meta = {
            "status": "rejected_patch",
            "prediction_emitted": False,
            "patch_path": "patch.diff",
            "diagnostic_flags": ["step_limit", "evidence_shape_matrix_gate"],
            "patch_acceptance_errors": [
                "shape_matrix_local_sibling_incomplete: changed=a; missing=b"
            ],
        }
        self.assertEqual(classify_instance(meta, None), "patch_acceptance_gate")

    def test_expands_merged_summary_output_roots(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shard = root / "shard1"
            shard.mkdir()
            merged = root / "merged"
            merged.mkdir()
            (merged / "summary.json").write_text(
                '{"output_roots": ["%s"]}' % str(shard).replace("\\", "\\\\"),
                encoding="utf-8",
            )
            self.assertEqual(expand_output_roots([merged]), [shard, merged])

    def test_report_counts_stage_and_official_status(self):
        metas = [
            {
                "instance_id": "a",
                "status": "resolved",
                "prediction_emitted": True,
                "patch_path": "patch.diff",
            },
            {
                "instance_id": "b",
                "status": "agent_failed",
                "prediction_emitted": False,
                "diagnostic_flags": ["model_transport_error"],
                "attempt_count": 2,
                "semantic_attempt_count": 1,
                "transport_attempt_count": 1,
                "transport_only_error_count": 1,
            },
        ]
        official = {"resolved_ids": ["a"], "incomplete_ids": ["b"]}
        report = build_report(roots=[], metas=metas, official=official)
        self.assertEqual(report["stage_counts"]["success"], 1)
        self.assertEqual(report["stage_counts"]["model_transport"], 1)
        self.assertEqual(report["official_counts"]["resolved"], 1)
        self.assertEqual(report["official_counts"]["incomplete"], 1)
        self.assertEqual(report["attempt_accounting"]["attempt_count"], 2)
        self.assertEqual(report["attempt_accounting"]["semantic_attempt_count"], 1)
        self.assertEqual(report["attempt_accounting"]["transport_attempt_count"], 1)
        self.assertEqual(report["attempt_accounting"]["transport_only_error_count"], 1)

    def test_report_aggregates_min_invasive_v1_2_fields(self):
        metas = [
            {
                "instance_id": "shadow",
                "status": "resolved",
                "wrapper_accepted": True,
                "prediction_submitted": True,
                "pre_submit_passed": True,
                "patch_acceptance_hard_passed": True,
                "patch_acceptance_shadow_only": True,
                "hard_gate_count": 0,
                "shadow_warning_count": 1,
                "shadow_gate_count": 1,
                "test_only_patch": True,
                "patch_path": "patch.diff",
                "retrieval_query_mode": "clean_query",
                "patch_acceptance_shadow_diagnostics": [
                    {"kind": "layout_semantic_closure_gap"},
                ],
                "diagnostic_shell_before_diff_count": 2,
                "verification_shell_blocked_before_diff_count": 3,
            },
            {
                "instance_id": "official-fail",
                "status": "resolved",
                "wrapper_accepted": True,
                "prediction_submitted": True,
                "patch_acceptance_hard_passed": True,
                "patch_path": "patch.diff",
                "task_context_retrieval_query_mode": "full_task_fallback",
            },
            {
                "instance_id": "hard",
                "status": "rejected_patch",
                "wrapper_accepted": False,
                "prediction_submitted": False,
                "hard_gate_count": 1,
                "patch_acceptance_errors": [
                    "non_live_implementation_change: src/api.py | categories=comment",
                ],
                "patch_acceptance_diagnostics": [
                    {"kind": "non_live_implementation_change"},
                ],
                "patch_path": "patch.diff",
            },
        ]
        official = {
            "resolved_ids": ["shadow"],
            "unresolved_ids": ["official-fail"],
            "incomplete_ids": ["hard"],
        }

        report = build_report(roots=[], metas=metas, official=official)

        self.assertEqual(report["autocode_report_schema_version"], "min_invasive_v1_2")
        self.assertEqual(report["wrapper_accepted_count"], 2)
        self.assertEqual(report["prediction_submitted_count"], 2)
        self.assertEqual(report["pre_submit_passed_count"], 1)
        self.assertEqual(report["pre_submit_passed_count_any"], 1)
        self.assertEqual(report["pre_submit_passed_for_submitted_count"], 1)
        self.assertEqual(report["official_resolved_count"], 1)
        self.assertEqual(report["wrapper_official_mismatch_count"], 1)
        self.assertEqual(report["clean_query_used_count"], 1)
        self.assertEqual(report["full_task_fallback_count"], 1)
        self.assertEqual(report["full_task_fallback_rate"], 0.3333)
        self.assertEqual(report["shadow_only_submitted_count"], 1)
        self.assertEqual(report["shadow_only_official_resolved_count"], 1)
        self.assertEqual(report["shadow_only_official_unresolved_count"], 0)
        self.assertEqual(report["test_only_patch_count"], 1)
        self.assertEqual(report["test_only_submitted_count"], 1)
        self.assertEqual(report["test_only_official_resolved_count"], 1)
        self.assertEqual(report["test_only_official_unresolved_count"], 0)
        self.assertEqual(report["hard_gate_counts"], {"non_live_implementation_change": 1})
        self.assertEqual(report["shadow_gate_counts"], {"layout_semantic_closure_gap": 1})
        instances_by_id = {
            item["instance_id"]: item
            for item in report["instances"]
        }
        self.assertEqual(instances_by_id["official-fail"]["wrapper_official_mismatch"], True)
        self.assertEqual(instances_by_id["shadow"]["diagnostic_shell_before_diff_count"], 2)
        self.assertEqual(instances_by_id["shadow"]["verification_shell_blocked_before_diff_count"], 3)
        self.assertEqual(instances_by_id["shadow"]["retrieval_query_mode_source"], "meta")
        self.assertEqual(instances_by_id["hard"]["diagnostic_shell_before_diff_count"], 0)
        self.assertEqual(instances_by_id["hard"]["verification_shell_blocked_before_diff_count"], 0)

    def test_report_uses_legacy_artifact_fallbacks_for_v1_2_fields(self):
        metas = [
            {
                "instance_id": "legacy-resolved",
                "status": "resolved",
                "patch_accepted": True,
                "prediction_emitted": True,
                "patch_path": "patch.diff",
                "pre_submit_verification_results": [
                    {"command": "pytest tests/test_issue.py", "returncode": 0},
                ],
                "patch_acceptance_shadow_warnings": [
                    "multi_entry_api_closure_gap: observed=single_form_only",
                ],
                "context_summary": {
                    "retrievalQuery": {"mode": "full_task_fallback"},
                },
            },
            {
                "instance_id": "legacy-unresolved",
                "status": "agent_failed",
                "prediction_record": {"model_patch": "diff"},
                "pre_submit_verification_results": [
                    {
                        "command": "pytest tests/test_issue.py",
                        "returncode": 1,
                        "failure_kind": "environment",
                    },
                ],
            },
        ]
        official = {
            "resolved_instance_ids": ["legacy-resolved"],
            "unresolved_instance_ids": ["legacy-unresolved"],
        }

        report = build_report(roots=[], metas=metas, official=official)

        self.assertEqual(report["wrapper_accepted_count"], 1)
        self.assertEqual(report["prediction_submitted_count"], 2)
        self.assertEqual(report["pre_submit_passed_count"], 1)
        self.assertEqual(report["pre_submit_passed_count_any"], 1)
        self.assertEqual(report["pre_submit_passed_for_submitted_count"], 1)
        self.assertEqual(report["official_counts"]["resolved"], 1)
        self.assertEqual(report["official_counts"]["unresolved"], 1)
        self.assertEqual(report["full_task_fallback_count"], 1)
        self.assertEqual(report["shadow_only_submitted_count"], 1)
        self.assertEqual(
            report["shadow_gate_counts"],
            {"multi_entry_api_closure_gap": 1},
        )
        self.assertEqual(report["wrapper_official_mismatch_count"], 1)
        instances_by_id = {
            item["instance_id"]: item
            for item in report["instances"]
        }
        self.assertEqual(instances_by_id["legacy-resolved"]["pre_submit_status"], "passed")
        self.assertEqual(
            instances_by_id["legacy-unresolved"]["pre_submit_status"],
            "environment_blocked",
        )

    def test_report_recovers_retrieval_query_mode_from_session_context(self):
        with tempfile.TemporaryDirectory() as tmp:
            instance_dir = Path(tmp) / "repo__a"
            instance_dir.mkdir()
            meta_path = instance_dir / "meta.json"
            session_path = instance_dir / "attempt1-session.json"
            session_path.write_text(
                json.dumps({
                    "taskRun": {
                        "contextSummary": {
                            "retrievalQuery": {"mode": "clean_query"}
                        }
                    }
                }),
                encoding="utf-8",
            )
            metas = [
                {
                    "instance_id": "repo__a",
                    "status": "agent_failed",
                    "prediction_submitted": False,
                    "session_path": str(session_path),
                    "_meta_path": str(meta_path),
                }
            ]

            report = build_report(roots=[], metas=metas, official={})

        self.assertEqual(report["clean_query_used_count"], 1)
        self.assertEqual(report["full_task_fallback_count"], 0)
        self.assertEqual(report["instances"][0]["retrieval_query_mode"], "clean_query")
        self.assertEqual(
            report["instances"][0]["retrieval_query_mode_source"],
            "session_context",
        )
        self.assertEqual(
            report["retrieval_query_mode_source_counts"],
            {"session_context": 1},
        )

    def test_report_prefers_latest_attempt_session_for_retrieval_query_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            instance_dir = Path(tmp) / "repo__a"
            instance_dir.mkdir()
            meta_path = instance_dir / "meta.json"
            old_session = instance_dir / "attempt1-session.json"
            latest_session = instance_dir / "attempt2-session.json"
            write_session(old_session, "clean_query")
            write_session(latest_session, "full_task_fallback")
            metas = [
                {
                    "instance_id": "repo__a",
                    "status": "agent_failed",
                    "session_path": str(old_session),
                    "latest_attempt_session_path": str(latest_session),
                    "_meta_path": str(meta_path),
                }
            ]

            report = build_report(roots=[], metas=metas, official={})

        self.assertEqual(report["clean_query_used_count"], 0)
        self.assertEqual(report["full_task_fallback_count"], 1)
        self.assertEqual(
            report["instances"][0]["retrieval_query_mode_source"],
            "session_context",
        )

    def test_report_sorts_attempt_session_fallback_by_numeric_attempt(self):
        with tempfile.TemporaryDirectory() as tmp:
            instance_dir = Path(tmp) / "repo__a"
            instance_dir.mkdir()
            meta_path = instance_dir / "meta.json"
            write_session(instance_dir / "attempt9-session.json", "clean_query")
            write_session(instance_dir / "attempt10-session.json", "full_task_fallback")
            metas = [
                {
                    "instance_id": "repo__a",
                    "status": "agent_failed",
                    "_meta_path": str(meta_path),
                }
            ]

            report = build_report(roots=[], metas=metas, official={})

        self.assertEqual(report["clean_query_used_count"], 0)
        self.assertEqual(report["full_task_fallback_count"], 1)

    def test_no_patch_transport_dominates_layout_flag(self):
        meta = {
            "status": "agent_failed",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": [
                "model_transport_error",
                "layout_semantic_closure_gap",
            ],
            "attempt_count": 3,
            "model_transport_error_count": 3,
        }

        self.assertEqual(classify_instance(meta, None), "model_transport")

    def test_genuine_layout_gate_still_classifies_as_safety_or_shape_gate(self):
        meta = {
            "status": "agent_failed",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": ["layout_semantic_closure_gap"],
            "attempt_count": 3,
            "transport_attempt_count": 1,
            "semantic_attempt_count": 2,
        }

        self.assertEqual(classify_instance(meta, None), "safety_or_shape_gate")

    def test_pre_submit_submitted_waterfall_count_is_additive(self):
        metas = [
            {
                "instance_id": "no-patch",
                "status": "agent_failed",
                "prediction_submitted": False,
                "pre_submit_passed": True,
            },
            {
                "instance_id": "submitted",
                "status": "resolved",
                "prediction_submitted": True,
                "patch_path": "patch.diff",
                "pre_submit_passed": True,
            },
        ]

        report = build_report(roots=[], metas=metas, official={})

        self.assertEqual(report["prediction_submitted_count"], 1)
        self.assertEqual(report["pre_submit_passed_count"], 2)
        self.assertEqual(report["pre_submit_passed_count_any"], 2)
        self.assertEqual(report["pre_submit_passed_for_submitted_count"], 1)
        instances_by_id = {item["instance_id"]: item for item in report["instances"]}
        self.assertFalse(
            instances_by_id["no-patch"]["pre_submit_passed_for_submitted"]
        )
        self.assertTrue(
            instances_by_id["submitted"]["pre_submit_passed_for_submitted"]
        )

    def test_report_does_not_hard_pass_legacy_export_error(self):
        metas = [
            {
                "instance_id": "export-error",
                "status": "wrapper_error",
                "patch_path": "patch.diff",
                "patch_error": "git diff failed",
                "patch_acceptance_errors": [],
            }
        ]

        report = build_report(roots=[], metas=metas, official={})

        instance = report["instances"][0]
        self.assertFalse(instance["patch_acceptance_hard_passed"])
        self.assertFalse(instance["patch_acceptance_shadow_only"])

    def test_transport_exhaustion_wins_over_generic_step_limit(self):
        meta = {
            "status": "agent_failed",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": ["step_limit", "model_transport_error"],
            "attempt_count": 3,
            "semantic_attempt_count": 1,
            "transport_attempt_count": 2,
            "transport_only_error_count": 2,
            "transport_retry_exhausted": True,
        }
        self.assertEqual(classify_instance(meta, None), "model_transport")

    def test_early_transport_does_not_hide_verification_environment_block(self):
        meta = {
            "status": "agent_blocked",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": [
                "model_transport_error",
                "verification_environment_failed",
            ],
            "attempt_count": 3,
            "semantic_attempt_count": 2,
            "transport_attempt_count": 1,
            "transport_only_error_count": 1,
            "transport_retry_exhausted": False,
            "latest_attempt": 3,
            "transport_only_error_attempts": [1],
        }
        self.assertEqual(classify_instance(meta, None), "verification_environment_block")

    def test_early_transport_does_not_hide_later_generic_step_limit(self):
        meta = {
            "status": "agent_failed",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": ["model_transport_error", "step_limit"],
            "attempt_count": 3,
            "semantic_attempt_count": 2,
            "transport_attempt_count": 1,
            "transport_only_error_count": 1,
            "transport_retry_exhausted": False,
            "latest_attempt": 3,
            "transport_only_error_attempts": [1],
        }
        self.assertEqual(classify_instance(meta, None), "tool_protocol_or_budget")

    def test_attempt_accounting_uses_legacy_fallback_without_overwriting_zero(self):
        metas = [
            {
                "instance_id": "legacy",
                "status": "agent_failed",
                "prediction_emitted": False,
                "diagnostic_flags": ["model_transport_error"],
                "attempt_count": 1,
                "model_transport_error_count": 1,
                "transport_only_attempt_count": 1,
            },
            {
                "instance_id": "explicit-zero",
                "status": "agent_failed",
                "prediction_emitted": False,
                "diagnostic_flags": ["step_limit"],
                "attempt_count": 1,
                "transport_attempt_count": 0,
                "model_transport_error_count": 2,
                "transport_only_error_count": 0,
                "transport_only_attempt_count": 2,
            },
        ]
        report = build_report(roots=[], metas=metas, official={})

        self.assertEqual(report["attempt_accounting"]["attempt_count"], 2)
        self.assertEqual(report["attempt_accounting"]["transport_attempt_count"], 1)
        self.assertEqual(report["attempt_accounting"]["transport_only_error_count"], 1)
        self.assertEqual(report["attempt_accounting"]["transport_retry_count"], 1)

    def test_classification_does_not_let_legacy_transport_count_override_explicit_zero(self):
        meta = {
            "status": "agent_failed",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": ["model_transport_error"],
            "attempt_count": 1,
            "transport_attempt_count": 0,
            "model_transport_error_count": 2,
            "transport_only_error_count": 0,
            "transport_only_attempt_count": 2,
            "transport_retry_exhausted": False,
        }
        self.assertEqual(classify_instance(meta, None), "agent_no_patch")

    def test_missing_semantic_count_does_not_make_transport_hide_environment_block(self):
        meta = {
            "status": "agent_blocked",
            "prediction_emitted": False,
            "patch_path": None,
            "diagnostic_flags": [
                "model_transport_error",
                "verification_environment_failed",
            ],
            "attempt_count": 3,
            "transport_attempt_count": 1,
            "transport_only_error_count": 1,
            "transport_retry_exhausted": False,
            "latest_attempt": 3,
            "transport_only_error_attempts": [1],
        }
        self.assertEqual(classify_instance(meta, None), "verification_environment_block")


def write_session(path: Path, mode: str) -> None:
    path.write_text(
        json.dumps({
            "taskRun": {
                "contextSummary": {
                    "retrievalQuery": {"mode": mode},
                },
            },
        }),
        encoding="utf-8",
    )


if __name__ == "__main__":
    unittest.main()
