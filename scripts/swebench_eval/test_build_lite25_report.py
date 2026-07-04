from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from .build_lite25_report import (
    build_report,
    extract_changed_files_from_patch,
    extract_retrieval_candidates,
    has_hit,
    render_markdown,
)


class Lite25ReportTests(unittest.TestCase):
    def test_extract_changed_files_from_patch(self) -> None:
        patch = (
            "diff --git a/src/a.py b/src/a.py\n"
            "--- a/src/a.py\n"
            "+++ b/src/a.py\n"
            "diff --git a/tests/test_a.py b/tests/test_a.py\n"
        )

        self.assertEqual(
            extract_changed_files_from_patch(patch),
            ["src/a.py", "tests/test_a.py"],
        )

    def test_extract_retrieval_candidates_skips_heading_blank(self) -> None:
        prompt = (
            "Relevant files for the current task:\n"
            "\n"
            "- src/a.py | score=10 | path matches \"a\"\n"
            "- src/b.py | score=9 | path matches \"b\"\n"
            "\n"
            "Referenced file: src/c.py\n"
        )

        self.assertEqual(extract_retrieval_candidates(prompt), ["src/a.py", "src/b.py"])

    def test_build_report_computes_main_rates_and_hits(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 2,
                "output_roots": [str(shard)],
                "prediction_emitted_count": 1,
                "status_counts": {"resolved": 1, "agent_failed": 1},
                "official": {
                    "resolved_instance_ids": ["repo__a"],
                    "unresolved_instance_ids": [],
                    "incomplete_instance_ids": ["repo__b"],
                },
            })
            write_json(root / "process_metrics.json", {
                "patch_count": 1,
                "pre_submit_count": 1,
                "averages": {
                    "duration_min": 2.5,
                    "attempts": 1.0,
                    "tool_calls": 3.0,
                    "model_turns": 2.0,
                },
                "instances": [
                    {
                        "id": "repo__a",
                        "status": "resolved",
                        "patch": True,
                        "pre_submit": True,
                        "duration_min": 2.0,
                        "tool_calls": 3,
                        "model_turns": 2,
                    },
                    {
                        "id": "repo__b",
                        "status": "agent_failed",
                        "patch": False,
                        "pre_submit": False,
                        "duration_min": 3.0,
                        "tool_calls": 3,
                        "model_turns": 2,
                    },
                ],
            })
            write_json(root / "chain-report.json", {"stage_counts": {"success": 1}})
            write_json(root / "offline-compare-report.json", {
                "comparisons": {
                    "old": {
                        "category_counts": {"current_success": 1},
                        "instances": [],
                    },
                },
            })
            write_instance(
                shard,
                "repo__a",
                official_status="resolved",
                context_prompt=(
                    "Relevant files for the current task:\n\n"
                    "- docs/readme.md | score=5 | path matches \"readme\"\n\n"
                    "Referenced file: src/a.py\n"
                ),
                priority_paths=["src/a.py"],
            )
            write_instance(
                shard,
                "repo__b",
                official_status=None,
                context_prompt=(
                    "Relevant files for the current task:\n\n"
                    "- src/b.py | score=5 | path matches \"b\"\n"
                ),
                priority_paths=[],
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a", "repo__b"],
                gold_changed_files={
                    "repo__a": ["src/a.py"],
                    "repo__b": ["src/b.py"],
                },
                input_price_per_mtok=1.0,
                output_price_per_mtok=2.0,
            )

        main = report["main_results"]
        self.assertEqual(main["official_resolved_count"], 1)
        self.assertEqual(main["official_resolution_rate_total"], 0.5)
        self.assertEqual(main["patch_present_count"], 1)
        self.assertEqual(main["verification_execution_count"], 1)
        self.assertEqual(main["context_top1_hit_count"], 2)
        self.assertEqual(main["retrieval_only_top1_hit_count"], 1)
        self.assertGreater(report["efficiency"]["estimated_input_tokens_total"], 0)

    def test_build_report_can_read_external_official_report(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            official = Path(temp_dir) / "official.json"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
                "prediction_emitted_count": 1,
            })
            write_json(official, {
                "resolved_instances": 1,
                "unresolved_instances": 0,
                "incomplete_instances": 0,
                "resolved_ids": ["repo__a"],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- src/a.py | score=1\n",
                priority_paths=[],
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/a.py"]},
                official_report_path=official,
            )

        self.assertEqual(report["main_results"]["official_resolved_count"], 1)

    def test_build_report_exposes_min_invasive_v1_2_schema_fields(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 2,
                "output_roots": [str(shard)],
                "official": {
                    "resolved_instance_ids": ["repo__a"],
                    "unresolved_instance_ids": ["repo__b"],
                    "incomplete_instance_ids": [],
                },
            })
            write_json(root / "process_metrics.json", {"instances": []})
            write_json(root / "chain-report.json", {
                "stage_counts": {"official_semantic_failure": 1},
                "wrapper_official_mismatch_count": 0,
                "clean_query_used_count": 0,
                "full_task_fallback_count": 0,
                "full_task_fallback_rate": 0.0,
                "shadow_only_official_resolved_count": 0,
                "test_only_official_resolved_count": 0,
                "hard_gate_counts": {"stale_chain_gate": 9},
                "shadow_gate_counts": {"stale_shadow_gate": 9},
                "instances": [
                    {
                        "instance_id": "repo__b",
                        "wrapper_accepted": True,
                        "prediction_submitted": True,
                        "pre_submit_status": "failed",
                        "pre_submit_passed": False,
                        "patch_acceptance_hard_passed": False,
                        "hard_gate_count": 1,
                        "patch_acceptance_errors": ["context_missing: src/b.py"],
                        "patch_acceptance_diagnostics": [{"kind": "context_missing"}],
                        "retrieval_query_mode": "full_task_fallback",
                    },
                ],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- tests/test_a.py | score=1\n",
                priority_paths=[],
                meta_extra={
                    "wrapper_accepted": True,
                    "prediction_submitted": True,
                    "pre_submit_status": "passed",
                    "pre_submit_passed": True,
                    "patch_acceptance_hard_passed": True,
                    "patch_acceptance_shadow_only": True,
                    "patch_acceptance_shadow_warnings": [
                        "layout_semantic_closure_gap: missing layout sibling",
                    ],
                    "patch_acceptance_shadow_diagnostics": [
                        {"kind": "layout_semantic_closure_gap"},
                    ],
                    "hard_gate_count": 0,
                    "shadow_warning_count": 1,
                    "shadow_gate_count": 1,
                    "test_only_patch": True,
                    "implementation_changed": False,
                    "test_files_changed": ["tests/test_a.py"],
                    "implementation_files_changed": [],
                    "retrieval_query_mode": "clean_query",
                    "diagnostic_shell_before_diff_count": 1,
                    "verification_shell_blocked_before_diff_count": 2,
                },
            )
            write_instance(
                shard,
                "repo__b",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- src/b.py | score=1\n",
                priority_paths=[],
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a", "repo__b"],
                gold_changed_files={"repo__a": ["tests/test_a.py"], "repo__b": ["src/b.py"]},
            )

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
        self.assertEqual(report["full_task_fallback_rate"], 0.5)
        self.assertEqual(report["shadow_only_submitted_count"], 1)
        self.assertEqual(report["shadow_only_official_resolved_count"], 1)
        self.assertEqual(report["test_only_patch_count"], 1)
        self.assertEqual(report["test_only_submitted_count"], 1)
        self.assertEqual(report["test_only_official_resolved_count"], 1)
        self.assertEqual(report["hard_gate_counts"], {"context_missing": 1})
        self.assertEqual(report["shadow_gate_counts"], {"layout_semantic_closure_gap": 1})
        first = report["instances"][0]
        self.assertTrue(first["patch_acceptance_shadow_only"])
        self.assertEqual(first["diagnostic_shell_before_diff_count"], 1)
        self.assertEqual(first["verification_shell_blocked_before_diff_count"], 2)
        second = report["instances"][1]
        self.assertEqual(second["official_status"], "unresolved")
        self.assertTrue(second["wrapper_official_mismatch"])
        self.assertEqual(report["main_results"]["prediction_submitted_count"], 2)
        self.assertEqual(
            report["main_results"]["pre_submit_passed_for_submitted_count"],
            1,
        )

    def test_build_report_exposes_context_quality_metrics(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt=(
                    "High-confidence entry files / priority paths:\n"
                    "- src/parser.py\n\n"
                    "Referenced file: src/parser.py\n"
                    "```text\n"
                    "1: def parse(): pass\n"
                    "```\n\n"
                    "Semantic inspection hints:\n"
                    "- Entry paths: src/parser.py\n"
                    "- Test oracle paths: tests/test_parser.py\n"
                    "- Assertion/test names: test_lowercase_no\n"
                    "- Symbol-like names: parseValue\n"
                    "- Constants / expected values: NO, no\n"
                    "- Required downstream checks: parser/value-conversion path\n"
                    "- Verifier-added test patch context is present in the task.\n\n"
                    "Semantic inspection neighborhood (inspect before editing or explicitly rule out):\n"
                    "- src/value_parser.py | reason=downstream consumer | source=parser/value-conversion path\n"
                    "- tests/test_value_parser.py | reason=nearby assertion file | source=test_lowercase_no\n\n"
                    "Relevant files for the current task:\n\n"
                    "- docs/irrelevant.md | score=1\n"
                ),
                priority_paths=["src/parser.py"],
                meta_extra={
                    "semantic_inspection_observability": {
                        "read_file_paths": [
                            "src/parser.py",
                            "tests/test_parser.py",
                            "tests/test_value_parser.py",
                        ],
                        "distinct_read_targets": ["parseValue", "NO sentinel handling"],
                    },
                },
                context_summary_extra={
                    "semanticInspectionHints": {
                        "entryPaths": ["src/parser.py"],
                        "testOraclePaths": ["tests/test_parser.py"],
                        "oracleNames": ["test_lowercase_no"],
                        "symbolLikeNames": ["parseValue"],
                        "constants": ["NO", "no"],
                        "downstreamTargets": ["parser/value-conversion path"],
                        "verifierPatchContextPresent": True,
                    },
                    "semanticInspectionNeighborhood": [
                        {
                            "sourceHint": "parser/value-conversion path",
                            "resolvedPath": "src/value_parser.py",
                            "reason": "downstream consumer",
                        },
                        {
                            "sourceHint": "test_lowercase_no",
                            "resolvedPath": "tests/test_value_parser.py",
                            "reason": "nearby assertion file",
                        },
                    ],
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["tests/test_value_parser.py"]},
            )

        main = report["main_results"]
        instance = report["instances"][0]
        self.assertEqual(main["priority_path_hit_count"], 0)
        self.assertEqual(main["referenced_file_hit_count"], 0)
        self.assertEqual(main["retrieval_only_top1_hit_count"], 0)
        self.assertEqual(main["retrieval_only_top5_hit_count"], 0)
        self.assertEqual(main["context_top1_hit_count"], 0)
        self.assertEqual(main["context_top5_hit_count"], 0)
        self.assertEqual(main["semantic_second_hop_hit_count"], 1)
        self.assertEqual(main["semantic_second_hop_candidates"], 2)
        self.assertEqual(main["semantic_second_hop_topk_hit_count"], 1)
        self.assertEqual(main["active_repo_context_hit_count"], 0)
        self.assertEqual(main["active_repo_context_candidates"], 0)
        self.assertEqual(main["active_repo_context_consumed_count"], 0)
        self.assertEqual(main["semantic_direct_hint_hit_count"], 0)
        self.assertEqual(main["semantic_direct_hint_candidates"], 1)
        self.assertEqual(main["semantic_combined_hit_count"], 1)
        self.assertEqual(main["semantic_combined_candidates"], 3)
        self.assertEqual(main["semantic_combined_topk_hit_count"], 1)
        self.assertEqual(main["semantic_neighborhood_present_count"], 1)
        self.assertEqual(main["semantic_neighborhood_hit_count"], 1)
        self.assertEqual(main["semantic_neighborhood_candidates"], 2)
        self.assertEqual(main["semantic_neighborhood_consumed_count"], 1)
        self.assertEqual(main["verifier_patch_context_present_count"], 1)
        self.assertEqual(main["semantic_inspection_hint_count"], 8)
        self.assertGreaterEqual(main["semantic_inspection_consumed_count"], 3)
        self.assertEqual(report["context_quality"]["semantic_second_hop_hit_count"], 1)
        self.assertEqual(report["context_quality"]["active_repo_context_hit_count"], 0)
        self.assertEqual(report["context_quality"]["semantic_direct_hint_hit_count"], 0)
        self.assertEqual(report["context_quality"]["semantic_second_hop_candidates"], 2)
        self.assertEqual(report["context_quality"]["semantic_combined_hit_count"], 1)
        self.assertEqual(report["context_quality"]["semantic_neighborhood_present_count"], 1)
        self.assertEqual(report["context_quality"]["semantic_neighborhood_hit_count"], 1)
        self.assertTrue(instance["semantic_second_hop_hit"])
        self.assertFalse(instance["active_repo_context_hit"])
        self.assertEqual(instance["active_repo_context_candidates"], [])
        self.assertFalse(instance["semantic_direct_hint_hit"])
        self.assertTrue(instance["semantic_combined_hit"])
        self.assertEqual(
            instance["semantic_second_hop_candidates"],
            ["src/value_parser.py", "tests/test_value_parser.py"],
        )
        self.assertEqual(instance["semantic_direct_hint_candidates"], ["tests/test_parser.py"])
        self.assertEqual(
            instance["semantic_second_hop_all_candidates"],
            ["src/value_parser.py", "tests/test_value_parser.py"],
        )
        self.assertEqual(
            instance["semantic_combined_candidates"],
            ["tests/test_parser.py", "src/value_parser.py", "tests/test_value_parser.py"],
        )
        self.assertEqual(
            instance["semantic_combined_all_candidates"],
            ["tests/test_parser.py", "src/value_parser.py", "tests/test_value_parser.py"],
        )
        self.assertEqual(
            instance["semantic_neighborhood_candidates"],
            ["src/value_parser.py", "tests/test_value_parser.py"],
        )
        self.assertTrue(instance["semantic_second_hop_topk_hit"])
        self.assertTrue(instance["semantic_combined_topk_hit"])
        self.assertTrue(instance["semantic_neighborhood_hit"])
        self.assertFalse(instance["retrieval_top1_hit"])
        self.assertFalse(instance["retrieval_top5_hit"])
        self.assertFalse(instance["context_top1_hit"])
        self.assertFalse(instance["context_top5_hit"])
        self.assertTrue(instance["verifier_patch_context_present"])

    def test_build_report_tracks_active_repo_context_neighborhood_separately(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__active",
                official_status=None,
                context_prompt=(
                    "Semantic inspection neighborhood (inspect before editing or explicitly rule out):\n"
                    "- src/consumer.py | reason=downstream consumer | source=impact:src/parser.py | origin=repository_impact_report | detail=depth=1\n"
                    "- tests/test_parser.py | reason=nearby assertion file | source=symbol:ParserEntry | origin=repository_symbol_graph | detail=usage=call\n"
                ),
                priority_paths=["src/parser.py"],
                meta_extra={
                    "semantic_inspection_observability": {
                        "read_file_paths": [
                            "src/consumer.py",
                            "tests/test_parser.py",
                        ],
                    },
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__active"],
                gold_changed_files={"repo__active": ["src/consumer.py"]},
            )

        main = report["main_results"]
        instance = report["instances"][0]
        markdown = render_markdown(report)
        self.assertEqual(main["semantic_second_hop_hit_count"], 0)
        self.assertEqual(main["semantic_second_hop_candidates"], 0)
        self.assertEqual(main["active_repo_context_hit_count"], 1)
        self.assertEqual(main["active_repo_context_candidates"], 2)
        self.assertEqual(main["active_repo_context_topk_hit_count"], 1)
        self.assertEqual(main["active_repo_context_consumed_count"], 2)
        self.assertEqual(main["semantic_combined_candidates"], 2)
        self.assertEqual(instance["semantic_second_hop_candidates"], [])
        self.assertEqual(
            instance["active_repo_context_candidates"],
            ["src/consumer.py", "tests/test_parser.py"],
        )
        self.assertTrue(instance["active_repo_context_hit"])
        self.assertTrue(instance["active_repo_context_topk_hit"])
        self.assertIn("| Active repo-context hit count | 1 |", markdown)
        self.assertIn("| Active repo-context consumed | 2 |", markdown)

    def test_build_report_counts_prompt_visible_neighborhood_over_summary_items(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            summary_items = [
                {
                    "resolvedPath": f"src/active_{index}.py",
                    "reason": "downstream consumer",
                    "sourceHint": "impact:src/parser.py",
                    "source": "repository_impact_report",
                }
                for index in range(12)
            ]
            prompt_items = summary_items[:5] + [
                {
                    "resolvedPath": "tests/test_parser.py",
                    "reason": "nearby assertion file",
                    "sourceHint": "test oracle",
                    "source": "retrieval_second_hop",
                }
            ]
            context_prompt = (
                "Semantic inspection neighborhood (inspect before editing or explicitly rule out):\n"
                + "\n".join(
                    "- {resolvedPath} | reason={reason} | source={sourceHint} | origin={source}".format(**item)
                    for item in prompt_items
                )
                + "\n"
            )
            write_instance(
                shard,
                "repo__visible",
                official_status=None,
                context_prompt=context_prompt,
                priority_paths=["src/parser.py"],
                context_summary_extra={
                    "semanticInspectionNeighborhood": {
                        "items": summary_items,
                    },
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__visible"],
                gold_changed_files={"repo__visible": ["src/active_10.py"]},
            )

        main = report["main_results"]
        instance = report["instances"][0]
        self.assertEqual(main["active_repo_context_candidates"], 5)
        self.assertEqual(main["semantic_second_hop_candidates"], 1)
        self.assertEqual(main["semantic_neighborhood_candidates"], 6)
        self.assertFalse(instance["active_repo_context_hit"])
        self.assertEqual(
            instance["active_repo_context_candidates"],
            [f"src/active_{index}.py" for index in range(5)],
        )
        self.assertEqual(instance["semantic_second_hop_candidates"], ["tests/test_parser.py"])

    def test_build_report_excludes_repository_context_errors_from_candidates(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__error",
                official_status=None,
                context_prompt=(
                    "Semantic inspection neighborhood (inspect before editing or explicitly rule out):\n"
                    "- src/gold.py | reason=downstream consumer | source=repository_context:getSymbolGraph:GoldSymbol | origin=repository_context_error | detail=failed:getSymbolGraph\n"
                ),
                priority_paths=[],
                meta_extra={
                    "semantic_inspection_observability": {
                        "read_file_paths": ["src/gold.py"],
                    },
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__error"],
                gold_changed_files={"repo__error": ["src/gold.py"]},
            )

        main = report["main_results"]
        instance = report["instances"][0]
        markdown = render_markdown(report)
        self.assertEqual(main["semantic_neighborhood_present_count"], 0)
        self.assertEqual(main["semantic_neighborhood_hit_count"], 0)
        self.assertEqual(main["semantic_neighborhood_candidates"], 0)
        self.assertEqual(main["semantic_neighborhood_consumed_count"], 0)
        self.assertEqual(main["repository_context_error_count"], 1)
        self.assertEqual(instance["semantic_neighborhood_candidates"], [])
        self.assertFalse(instance["semantic_neighborhood_present"])
        self.assertFalse(instance["semantic_neighborhood_hit"])
        self.assertEqual(instance["semantic_neighborhood_consumed_count"], 0)
        self.assertEqual(instance["repository_context_error_count"], 1)
        self.assertIn("| Repository context errors | 1 |", markdown)

    def test_build_report_uses_wrapper_spec_semantic_context_when_session_context_is_empty(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- docs/irrelevant.md | score=1\n",
                priority_paths=[],
                meta_extra={
                    "semantic_inspection_observability": {
                        "read_file_paths": [
                            "src/parser.py",
                            "src/value_parser.py",
                        ],
                        "distinct_read_targets": ["parseValue"],
                    },
                    "spec": {
                        "semantic_inspection_hints": {
                            "entry_paths": ["src/parser.py"],
                            "test_oracle_paths": ["tests/test_parser.py"],
                            "oracle_names": ["test_lowercase_no"],
                            "symbol_like_names": ["parseValue"],
                            "constants": ["NO"],
                            "downstream_targets": ["parser/value-conversion path"],
                            "verifier_patch_context_present": True,
                        },
                        "semantic_inspection_neighborhood": [
                            {
                                "resolved_path": "src/value_parser.py",
                                "reason": "downstream consumer",
                                "source_hint": "parser/value-conversion path",
                            }
                        ],
                    },
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/value_parser.py"]},
            )

        main = report["main_results"]
        instance = report["instances"][0]
        self.assertEqual(main["priority_path_hit_count"], 0)
        self.assertEqual(main["semantic_neighborhood_present_count"], 1)
        self.assertEqual(main["semantic_neighborhood_hit_count"], 1)
        self.assertEqual(main["semantic_combined_hit_count"], 1)
        self.assertEqual(main["verifier_patch_context_present_count"], 1)
        self.assertEqual(instance["semantic_inspection_hints_source"], "wrapper_spec")
        self.assertEqual(instance["semantic_neighborhood_source"], "wrapper_spec")
        self.assertEqual(instance["semantic_neighborhood_candidates"], ["src/value_parser.py"])
        self.assertTrue(instance["semantic_neighborhood_hit"])
        self.assertGreaterEqual(instance["semantic_inspection_consumed_count"], 2)
        self.assertEqual(instance["semantic_neighborhood_consumed_count"], 1)

    def test_build_report_artifact_quality_metrics_cover_failure_mode_fixture(self) -> None:
        cases = [
            {
                "instance_id": "astropy__astropy-14182",
                "entry": "astropy/io/ascii/rst.py",
                "oracle": "astropy/io/ascii/tests/test_rst.py",
                "oracle_name": "test_rst_with_header_rows",
                "neighbor": "astropy/io/ascii/core.py",
                "gold": "astropy/io/ascii/core.py",
                "downstream": "downstream layout/state consumer",
                "constant": "header_rows",
            },
            {
                "instance_id": "astropy__astropy-14365",
                "entry": "astropy/io/ascii/qdp.py",
                "oracle": "astropy/io/ascii/tests/test_qdp.py",
                "oracle_name": "test_lowercase_no_roundtrip",
                "neighbor": "astropy/io/ascii/core.py",
                "gold": "astropy/io/ascii/core.py",
                "downstream": "parser/value-conversion path",
                "constant": "NO",
            },
            {
                "instance_id": "django__django-11099",
                "entry": "django/contrib/auth/validators.py",
                "oracle": "tests/auth_tests/test_validators.py",
                "oracle_name": "test_unicode_username_validator_regex",
                "neighbor": "django/contrib/auth/validators.py",
                "gold": "django/contrib/auth/validators.py",
                "downstream": "nearby test assertion neighborhood",
                "constant": r"\A[\w.@+-]+\Z",
            },
            {
                "instance_id": "django__django-11564",
                "entry": "django/conf/__init__.py",
                "oracle": "tests/settings_tests/test_static.py",
                "oracle_name": "test_static_media_prefix",
                "neighbor": "django/templatetags/static.py",
                "gold": "django/templatetags/static.py",
                "downstream": "downstream settings/prefix consumer",
                "constant": "SCRIPT_NAME",
            },
            {
                "instance_id": "django__django-11630",
                "entry": "django/core/checks/model_checks.py",
                "oracle": "tests/check_framework/test_model_checks.py",
                "oracle_name": "test_collision_warning_type",
                "neighbor": "tests/check_framework/test_model_checks.py",
                "gold": "tests/check_framework/test_model_checks.py",
                "downstream": "error construction and assertion path",
                "constant": "Warning",
            },
        ]
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": len(cases),
                "output_roots": [str(shard)],
            })
            gold_changed_files: dict[str, list[str]] = {}
            for case in cases:
                instance_id = str(case["instance_id"])
                entry = str(case["entry"])
                oracle = str(case["oracle"])
                neighbor = str(case["neighbor"])
                oracle_name = str(case["oracle_name"])
                downstream = str(case["downstream"])
                constant = str(case["constant"])
                gold_changed_files[instance_id] = [str(case["gold"])]
                write_instance(
                    shard,
                    instance_id,
                    official_status=None,
                    context_prompt=(
                        "High-confidence entry files / priority paths:\n"
                        f"- {entry}\n"
                        f"- {oracle}\n\n"
                        f"Referenced file: {neighbor}\n"
                        "```text\n"
                        "1: referenced context\n"
                        "```\n\n"
                        "Semantic inspection hints:\n"
                        f"- Entry paths: {entry}\n"
                        f"- Test oracle paths: {oracle}\n"
                        f"- Assertion/test names: {oracle_name}\n"
                        f"- Constants / expected values: {constant}\n"
                        f"- Required downstream checks: {downstream}\n"
                        "- Verifier-added test patch context is present in the task.\n\n"
                        "Semantic inspection neighborhood (inspect before editing or explicitly rule out):\n"
                        f"- {neighbor} | reason=downstream consumer | source={downstream}\n\n"
                        "Relevant files for the current task:\n\n"
                        "- docs/noise.md | score=1\n"
                    ),
                    priority_paths=[entry, oracle],
                    meta_extra={
                        "semantic_inspection_observability": {
                            "read_file_paths": [entry, oracle, neighbor],
                            "distinct_read_targets": [oracle_name, constant, downstream],
                        },
                    },
                    context_summary_extra={
                        "semanticInspectionHints": {
                            "entryPaths": [entry],
                            "testOraclePaths": [oracle],
                            "oracleNames": [oracle_name],
                            "constants": [constant],
                            "downstreamTargets": [downstream],
                            "verifierPatchContextPresent": True,
                        },
                        "semanticInspectionNeighborhood": [
                            {
                                "sourceHint": downstream,
                                "resolvedPath": neighbor,
                                "reason": "downstream consumer",
                            },
                        ],
                    },
                )

            report = build_report(
                root=root,
                instance_ids=[str(case["instance_id"]) for case in cases],
                gold_changed_files=gold_changed_files,
            )
            markdown = render_markdown(report)

        main = report["main_results"]
        self.assertEqual(main["priority_path_hit_count"], 2)
        self.assertEqual(main["referenced_file_hit_count"], 5)
        self.assertEqual(main["semantic_direct_hint_hit_count"], 1)
        self.assertEqual(main["semantic_second_hop_hit_count"], 5)
        self.assertEqual(main["semantic_neighborhood_hit_count"], 5)
        self.assertEqual(main["semantic_second_hop_topk_hit_count"], 5)
        self.assertEqual(main["semantic_neighborhood_candidates"], 5)
        self.assertEqual(main["semantic_neighborhood_consumed_count"], 5)
        self.assertEqual(main["verifier_patch_context_present_count"], 5)
        self.assertGreaterEqual(main["semantic_inspection_consumed_count"], 20)
        self.assertEqual(report["context_quality"]["semantic_second_hop_hit_count"], 5)
        self.assertEqual(report["context_quality"]["referenced_file_hit_count"], 5)
        self.assertEqual(report["context_quality"]["semantic_direct_hint_hit_count"], 1)
        self.assertIn("| Priority path hit count | 2 |", markdown)
        self.assertIn("| Referenced file hit count | 5 |", markdown)
        self.assertIn("| Semantic direct hint hit count | 1 |", markdown)
        self.assertIn("| Semantic second-hop hit count | 5 |", markdown)
        self.assertIn("| Semantic neighborhood hit count | 5 |", markdown)

    def test_build_report_handles_incomplete_root_without_summary(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "incomplete"
            root.mkdir()
            write_instance(
                root,
                "repo__a",
                official_status=None,
                context_prompt=(
                    "Referenced file: src/parser.py\n"
                    "Semantic inspection neighborhood (inspect before editing or explicitly rule out):\n"
                    "- src/parser.py | reason=downstream consumer | source=parser/value-conversion path\n"
                ),
                priority_paths=["src/parser.py"],
                meta_extra={
                    "status": "resolved",
                    "patch_changed_files": ["src/parser.py"],
                    "semantic_inspection_observability": {
                        "read_file_paths": ["src/parser.py"],
                    },
                },
                context_summary_extra={
                    "semanticInspectionHints": {
                        "entryPaths": ["src/parser.py"],
                        "downstreamTargets": ["parser/value-conversion path"],
                    },
                    "semanticInspectionNeighborhood": [
                        {
                            "sourceHint": "parser/value-conversion path",
                            "resolvedPath": "src/parser.py",
                            "reason": "downstream consumer",
                        },
                    ],
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/parser.py"]},
            )

        main = report["main_results"]
        instance = report["instances"][0]
        self.assertEqual(report["total"], 1)
        self.assertEqual(main["patch_present_count"], 1)
        self.assertEqual(main["priority_path_hit_count"], 1)
        self.assertEqual(main["referenced_file_hit_count"], 1)
        self.assertEqual(main["semantic_neighborhood_present_count"], 1)
        self.assertEqual(main["semantic_neighborhood_hit_count"], 1)
        self.assertEqual(main["semantic_neighborhood_consumed_count"], 1)
        self.assertEqual(main["semantic_second_hop_hit_count"], 1)
        self.assertEqual(main["semantic_second_hop_candidates"], 1)
        self.assertEqual(main["semantic_second_hop_topk_hit_count"], 1)
        self.assertEqual(instance["semantic_second_hop_candidates"], ["src/parser.py"])
        self.assertTrue(instance["semantic_second_hop_hit"])
        self.assertTrue(instance["semantic_second_hop_topk_hit"])

    def test_build_report_uses_legacy_artifact_fallbacks_for_schema_fields(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
                "official": {"resolved_ids": ["repo__a"]},
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- src/a.py | score=1\n",
                priority_paths=[],
                meta_extra={
                    "patch_accepted": True,
                    "prediction_emitted": True,
                    "prediction_record": {"model_name": "test-model"},
                    "patch_path": "patch.diff",
                    "pre_submit_verification_results": [{"returncode": 0}],
                    "patch_acceptance_shadow_warnings": [
                        "multi_entry_api_closure_gap: missing entry point",
                    ],
                },
                context_summary_extra={
                    "retrievalQuery": {"mode": "full_task_fallback"},
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/a.py"]},
            )

        instance = report["instances"][0]
        self.assertTrue(instance["wrapper_accepted"])
        self.assertTrue(instance["prediction_submitted"])
        self.assertEqual(instance["pre_submit_status"], "passed")
        self.assertTrue(instance["pre_submit_passed"])
        self.assertTrue(instance["pre_submit_passed_for_submitted"])
        self.assertTrue(instance["patch_acceptance_hard_passed"])
        self.assertTrue(instance["patch_acceptance_shadow_only"])
        self.assertEqual(instance["shadow_warning_count"], 1)
        self.assertEqual(instance["shadow_gate_count"], 1)
        self.assertEqual(instance["retrieval_query_mode"], "full_task_fallback")
        self.assertEqual(report["full_task_fallback_count"], 1)
        self.assertEqual(report["full_task_fallback_rate"], 1.0)
        self.assertEqual(report["shadow_gate_counts"], {"multi_entry_api_closure_gap": 1})

    def test_build_report_prefers_latest_attempt_session_path(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- src/a.py | score=1\n",
                priority_paths=[],
                context_summary_extra={
                    "retrievalQuery": {"mode": "clean_query"},
                },
            )
            instance_dir = shard / "repo__a"
            latest_session = instance_dir / "attempt2-session.json"
            write_session(
                latest_session,
                "Relevant files for the current task:\n\n- src/b.py | score=1\n",
                [],
                {"retrievalQuery": {"mode": "full_task_fallback"}},
            )
            meta = json.loads((instance_dir / "meta.json").read_text(encoding="utf-8"))
            meta["latest_attempt_session_path"] = str(latest_session)
            write_json(instance_dir / "meta.json", meta)

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/b.py"]},
            )

        instance = report["instances"][0]
        self.assertEqual(instance["session_path"], str(latest_session))
        self.assertEqual(instance["retrieval_query_mode"], "full_task_fallback")
        self.assertEqual(report["full_task_fallback_count"], 1)

    def test_build_report_sorts_attempt_session_fallback_numerically(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            instance_dir = shard / "repo__a"
            root.mkdir()
            instance_dir.mkdir(parents=True)
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_json(instance_dir / "meta.json", {
                "status": "agent_failed",
                "prediction_emitted": False,
            })
            write_session(
                instance_dir / "attempt9-session.json",
                "Relevant files for the current task:\n\n- src/a.py | score=1\n",
                [],
                {"retrievalQuery": {"mode": "clean_query"}},
            )
            write_session(
                instance_dir / "attempt10-session.json",
                "Relevant files for the current task:\n\n- src/b.py | score=1\n",
                [],
                {"retrievalQuery": {"mode": "full_task_fallback"}},
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/b.py"]},
            )

        instance = report["instances"][0]
        self.assertTrue(instance["session_path"].endswith("attempt10-session.json"))
        self.assertEqual(instance["retrieval_query_mode"], "full_task_fallback")

    def test_build_report_resolves_relative_latest_source_session_path(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            instance_dir = shard / "repo__a"
            session_path = instance_dir / "sessions" / "selected.json"
            root.mkdir()
            session_path.parent.mkdir(parents=True)
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_json(instance_dir / "meta.json", {
                "status": "agent_failed",
                "prediction_emitted": False,
                "latest_attempt_source_session_path": "sessions/selected.json",
            })
            write_session(
                session_path,
                "Relevant files for the current task:\n\n- src/b.py | score=1\n",
                [],
                {"retrievalQuery": {"mode": "full_task_fallback"}},
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/b.py"]},
            )

        instance = report["instances"][0]
        self.assertEqual(instance["session_path"], str(session_path))
        self.assertEqual(instance["retrieval_query_mode"], "full_task_fallback")
        self.assertEqual(report["full_task_fallback_count"], 1)

    def test_build_report_falls_back_to_chain_aggregates_when_instances_missing(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            root.mkdir()
            write_json(root / "summary.json", {"total": 1})
            write_json(root / "chain-report.json", {
                "wrapper_accepted_count": 1,
                "prediction_submitted_count": 1,
                "pre_submit_passed_count": 2,
                "pre_submit_passed_count_any": 2,
                "pre_submit_passed_for_submitted_count": 1,
                "clean_query_used_count": 1,
                "full_task_fallback_count": 0,
                "full_task_fallback_rate": 0.0,
            })

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/a.py"]},
            )

        self.assertEqual(report["instances"], [])
        self.assertEqual(report["wrapper_accepted_count"], 1)
        self.assertEqual(report["prediction_submitted_count"], 1)
        self.assertEqual(report["pre_submit_passed_count"], 2)
        self.assertEqual(report["pre_submit_passed_count_any"], 2)
        self.assertEqual(report["pre_submit_passed_for_submitted_count"], 1)
        self.assertEqual(report["clean_query_used_count"], 1)

    def test_build_report_marks_legacy_environment_pre_submit_as_environment_blocked(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- src/a.py | score=1\n",
                priority_paths=[],
                meta_extra={
                    "patch_accepted": True,
                    "prediction_emitted": True,
                    "patch_path": "patch.diff",
                    "pre_submit_verification_results": [
                        {
                            "command": "pytest tests/test_issue.py",
                            "returncode": 1,
                            "failure_kind": "environment",
                        },
                    ],
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/a.py"]},
            )

        instance = report["instances"][0]
        self.assertEqual(instance["pre_submit_status"], "environment_blocked")
        self.assertFalse(instance["pre_submit_passed"])

    def test_build_report_does_not_hard_pass_legacy_export_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "merged"
            shard = Path(temp_dir) / "shard"
            root.mkdir()
            shard.mkdir()
            write_json(root / "summary.json", {
                "total": 1,
                "output_roots": [str(shard)],
            })
            write_instance(
                shard,
                "repo__a",
                official_status=None,
                context_prompt="Relevant files for the current task:\n\n- src/a.py | score=1\n",
                priority_paths=[],
                meta_extra={
                    "status": "wrapper_error",
                    "patch_path": "patch.diff",
                    "patch_error": "git diff failed",
                    "patch_acceptance_errors": [],
                },
            )

            report = build_report(
                root=root,
                instance_ids=["repo__a"],
                gold_changed_files={"repo__a": ["src/a.py"]},
            )

        instance = report["instances"][0]
        self.assertFalse(instance["patch_acceptance_hard_passed"])
        self.assertFalse(instance["patch_acceptance_shadow_only"])

    def test_has_hit_normalizes_windows_paths(self) -> None:
        self.assertTrue(has_hit(["src\\a.py"], ["src/a.py"], 1))


def write_instance(
    shard: Path,
    instance_id: str,
    *,
    official_status: str | None,
    context_prompt: str,
    priority_paths: list[str],
    meta_extra: dict[str, object] | None = None,
    context_summary_extra: dict[str, object] | None = None,
) -> None:
    instance_dir = shard / instance_id
    instance_dir.mkdir()
    session_path = instance_dir / "attempt1-session.json"
    meta = {
        "status": "resolved" if official_status == "resolved" else "agent_failed",
        "official_status": official_status,
        "prediction_emitted": official_status == "resolved",
        "patch_changed_files": ["src/a.py"] if official_status == "resolved" else [],
        "session_path": str(session_path),
    }
    if meta_extra:
        meta.update(meta_extra)
    write_json(instance_dir / "meta.json", meta)
    context_summary = {
        "priorityPaths": priority_paths,
    }
    if context_summary_extra:
        context_summary.update(context_summary_extra)
    write_json(session_path, {
        "taskRun": {
            "task": f"Task for {instance_id}",
            "contextPrompt": context_prompt,
            "contextSummary": context_summary,
        },
        "events": [
            {"role": "user", "content": "Please fix it."},
            {"role": "assistant", "content": "{\"type\":\"final\",\"summary\":\"done\"}"},
        ],
    })


def write_session(
    path: Path,
    context_prompt: str,
    priority_paths: list[str],
    context_summary_extra: dict[str, object] | None = None,
) -> None:
    context_summary = {
        "priorityPaths": priority_paths,
    }
    if context_summary_extra:
        context_summary.update(context_summary_extra)
    write_json(path, {
        "taskRun": {
            "task": f"Task for {path.stem}",
            "contextPrompt": context_prompt,
            "contextSummary": context_summary,
        },
        "events": [
            {"role": "user", "content": "Please fix it."},
        ],
    })


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value), encoding="utf-8")


if __name__ == "__main__":
    unittest.main()
