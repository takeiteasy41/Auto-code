from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.swebench_wrapper.run_batch import (
    build_arg_parser as build_batch_arg_parser,
    build_summary,
    main as run_batch_main,
    render_progress_bar,
    write_batch_progress,
)
from scripts.swebench_wrapper.run_instance import (
    AttemptOutcome,
    InstanceSpec,
    PreSubmitInstanceImageWarmupContext,
    WrapperConfig,
    _collect_expected_multi_entry_form_tags,
    _collect_layout_downstream_targets,
    build_arg_parser,
    _build_auto_pre_submit_commands,
    _build_autocode_command_with_steps,
    _build_patch_acceptance_diagnostics,
    _build_patch_change_observability,
    _build_retry_feedback,
    _build_retry_feedback_for_attempts,
    _build_retry_reason,
    _build_retry_reason_for_attempts,
    _build_structured_retry_target,
    _build_structured_retry_target_consumption_meta,
    _build_structured_retry_target_for_attempts,
    _build_recovery_request_transport_diagnostic,
    _collect_agent_diagnostics,
    _collect_attempt_flags,
    _looks_like_layout_downstream_read,
    _looks_like_layout_entrypoint_read,
    _evaluate_patch_acceptance,
    _extract_changed_files_from_patch,
    _extract_failed_summary_patch_acceptance_errors,
    _has_recovery_request_transport_failure,
    _is_model_transport_failure,
    _is_model_transport_only_failure,
    _patch_has_nonempty_file_diff,
    load_config,
    load_instance_spec,
    _resolve_pre_submit_verification_commands,
    _run_autocode_process_with_agent_trace,
    _run_pre_submit_verification_commands,
    _select_final_attempt,
    _summarize_model_transport_error,
    run_single_instance,
)
from scripts.swebench_wrapper.patch_utils import export_repo_patch
from scripts.swebench_wrapper.session_utils import SessionSummary


def _make_attempt(
    attempt: int,
    *,
    patch_text: str = "",
    patch_error: str | None = None,
    task_status: str | None = None,
) -> AttemptOutcome:
    return AttemptOutcome(
        attempt=attempt,
        max_steps=12,
        process=subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=0,
            stdout="",
            stderr="",
        ),
        source_session_path=None,
        session_summary=SessionSummary(
            session_path=None,
            task_status=task_status,
            final_verdict_status=None,
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
        ),
        patch_text=patch_text,
        patch_error=patch_error,
        patch_changed_files=[],
        patch_acceptance_errors=[],
        patch_acceptance_diagnostics=[],
        pre_submit_verification_results=[],
        agent_diagnostics=[],
        diagnostic_flags=[],
        task_path=Path(f"attempt{attempt}-task.txt"),
        stdout_path=Path(f"attempt{attempt}-stdout.txt"),
        stderr_path=Path(f"attempt{attempt}-stderr.txt"),
        agent_trace_path=Path(f"attempt{attempt}-agent-trace.jsonl"),
    )


class SelectFinalAttemptTests(unittest.TestCase):
    def test_preserves_earlier_patch_when_retry_loses_diff(self) -> None:
        selected, preservation_reason = _select_final_attempt([
            _make_attempt(1, patch_text="diff --git a/foo b/foo\n"),
            _make_attempt(2, task_status="failed"),
        ])

        self.assertEqual(selected.attempt, 1)
        self.assertIsNotNone(preservation_reason)
        self.assertIn("preserved the latest earlier patch-producing attempt", preservation_reason)

    def test_preserves_earlier_patch_when_retry_has_patch_error(self) -> None:
        selected, preservation_reason = _select_final_attempt([
            _make_attempt(1, patch_text="diff --git a/foo b/foo\n"),
            _make_attempt(2, patch_error="git diff failed"),
        ])

        self.assertEqual(selected.attempt, 1)
        self.assertIsNotNone(preservation_reason)
        self.assertIn("failed to export a repository diff", preservation_reason)

    def test_prefers_latest_attempt_when_it_still_has_patch(self) -> None:
        selected, preservation_reason = _select_final_attempt([
            _make_attempt(1, patch_text="diff --git a/foo b/foo\n"),
            _make_attempt(2, patch_text="diff --git a/bar b/bar\n"),
        ])

        self.assertEqual(selected.attempt, 2)
        self.assertIsNone(preservation_reason)

    def test_keeps_latest_attempt_when_no_patch_was_ever_emitted(self) -> None:
        selected, preservation_reason = _select_final_attempt([
            _make_attempt(1, task_status="failed"),
            _make_attempt(2, task_status="failed"),
        ])

        self.assertEqual(selected.attempt, 2)
        self.assertIsNone(preservation_reason)

    def test_preserves_rejected_patch_when_retry_loses_diff(self) -> None:
        rejected = _make_attempt(
            1,
            patch_text="diff --git a/src/foo.py b/src/foo.py\n+broken\n",
        )
        rejected.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:3:invalid syntax",
        ]

        selected, preservation_reason = _select_final_attempt([
            rejected,
            _make_attempt(2, task_status="failed"),
        ])

        self.assertEqual(selected.attempt, 1)
        self.assertIsNotNone(preservation_reason)
        self.assertIn("wrapper rejection evidence", preservation_reason)


class RetryFeedbackTests(unittest.TestCase):
    def _make_semantic_fail_to_pass_attempt(self) -> AttemptOutcome:
        outcome = _make_attempt(
            1,
            patch_text=(
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@ -10,6 +10,7 @@ class Foo:\n"
                "     def convert(self, xy, origin):\n"
                "+        return []\n"
                "         return func(xy, origin)\n"
            ),
        )
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            (
                "pre_submit_fail_to_pass_failed: python -m pytest "
                "tests/test_foo.py::test_empty | returncode: 1 | "
                "failed_tests: tests/test_foo.py::test_empty | "
                "exception_types: ValueError | "
                "assertion_excerpt: E ValueError: empty input | "
                "stdout_tail: tests/test_foo.py::test_empty FAILED"
            )
        ]
        outcome.pre_submit_verification_results = [
            {
                "command": "python -m pytest tests/test_foo.py::test_empty",
                "returncode": 1,
                "failure_kind": "test",
                "failure_summary": {
                    "failed_tests": ["tests/test_foo.py::test_empty"],
                    "exception_types": ["ValueError"],
                    "assertion_excerpt": "E ValueError: empty input",
                    "output_excerpt": "tests/test_foo.py::test_empty FAILED",
                },
            }
        ]
        outcome.session_summary.raw_events = [
            {
                "role": "tool",
                "toolResultOk": True,
                "toolCall": {
                    "toolName": "read_file",
                    "args": {
                        "path": "src/foo.py",
                        "symbol": "Foo.convert",
                    },
                },
                "content": (
                    "Tool read_file\n"
                    "Result:\n"
                    "FILE src/foo.py\n"
                    "SYMBOL Foo.convert\n"
                    "class Foo:\n"
                    "    def convert(self, xy, origin):\n"
                    "        return func(xy, origin)\n"
                ),
            },
            {
                "role": "tool",
                "toolCall": {
                    "toolName": "replace_range",
                    "args": {"path": "src/foo.py"},
                },
                "content": "Tool replace_range\nResult:\nOK",
            },
        ]
        return outcome

    def test_builds_semantic_retry_target_for_pre_submit_fail_to_pass_failure(self) -> None:
        outcome = self._make_semantic_fail_to_pass_attempt()
        outcome.verifier_test_patch_context = (
            "diff --git a/tests/test_foo.py b/tests/test_foo.py\n"
            "--- a/tests/test_foo.py\n"
            "+++ b/tests/test_foo.py\n"
            "@@ -1,2 +1,6 @@\n"
            "+def test_empty():\n"
            "+    assert result == expected\n"
        )

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        primary = target["primary_repair_target"]
        self.assertEqual(primary["retry_mode"], "semantic_verification_failure_repair")
        repair_target = primary["repair_target"]
        self.assertEqual(repair_target["kind"], "pre_submit_fail_to_pass_failed")
        self.assertEqual(repair_target["failed_tests"], ["tests/test_foo.py::test_empty"])
        self.assertEqual(repair_target["exception_types"], ["ValueError"])
        self.assertEqual(repair_target["previous_changed_files"], ["src/foo.py"])
        self.assertEqual(repair_target["implementation_context_reads"][0]["symbol"], "Foo.convert")

        self.assertIn("return func(xy, origin)", repair_target["implementation_context_reads"][0]["body_excerpt"])
        self.assertEqual(repair_target["previous_patch_shape"]["files"], ["src/foo.py"])
        self.assertEqual(repair_target["previous_patch_shape"]["added_lines"], 1)
        self.assertIn("test_empty", repair_target["verifier_test_patch_context"])
        self.assertIn("+        return []", repair_target["previous_patch_hunks"][0]["excerpt"])
        self.assertIn("failure_line_references", repair_target)
        self.assertIn("reread_exact_python_symbol_body", target["must_do_first"])
        self.assertIn("create_minimal_write_tool_diff", target["must_do_first"])
        self.assertIn("reuse_previous_patch_without_semantic_change", target["must_not_do"])
        self.assertIn("reuse_same_patch_shape", target["must_not_do"])
        self.assertIn("run_available_narrow_check", target["only_after_diff_exists"])
        self.assertIn(
            "the previous patch already produced a diff but did not satisfy the failing assertion",
            primary["acceptance_invariants"],
        )

    def test_structured_retry_target_consumption_meta_uses_latest_target_attempt(self) -> None:
        semantic = self._make_semantic_fail_to_pass_attempt()
        semantic.attempt = 1
        no_diff = _make_attempt(2)
        no_diff.agent_diagnostics = [
            {
                "kind": "edit_apply_without_effect",
                "message": "edit produced no repository diff",
            }
        ]

        meta = _build_structured_retry_target_consumption_meta(
            [semantic, no_diff],
            latest_outcome=no_diff,
        )

        self.assertEqual(meta["structured_retry_target_attempts"], [1, 2])
        self.assertEqual(meta["structured_retry_target_consumed_attempts"], [1])
        self.assertEqual(meta["structured_retry_target_unconsumed_attempts"], [2])
        self.assertFalse(meta["latest_structured_retry_target_consumed"])

    def test_semantic_retry_target_infers_component_wise_output_contract(self) -> None:
        outcome = self._make_semantic_fail_to_pass_attempt()
        outcome.patch_text = (
            "diff --git a/src/foo.py b/src/foo.py\n"
            "--- a/src/foo.py\n"
            "+++ b/src/foo.py\n"
            "@@ -10,6 +10,7 @@ class Foo:\n"
            "     def convert(self, xy, origin):\n"
            "-        output = func(xy, origin)\n"
            "+        output = np.zeros((0, self.naxis)) if xy.shape[0] == 0 else func(xy, origin)\n"
        )
        outcome.patch_acceptance_errors = [
            (
                "pre_submit_fail_to_pass_failed: python -m pytest "
                "tests/test_foo.py::test_componentwise | returncode: 1 | "
                "exception_types: AssertionError | "
                "assertion_excerpt: E AssertionError: E Arrays are not equal "
                "E (shapes (1,), (0,) mismatch) E x: array([1])"
            )
        ]
        outcome.pre_submit_verification_results = [
            {
                "command": "python -m pytest tests/test_foo.py::test_componentwise",
                "returncode": 1,
                "failure_kind": "test",
                "failure_summary": {
                    "exception_types": ["AssertionError"],
                    "assertion_excerpt": (
                        "E AssertionError: E Arrays are not equal "
                        "E (shapes (1,), (0,) mismatch) E x: array([1])"
                    ),
                    "output_excerpt": "tests/test_foo.py:42: AssertionError",
                },
            }
        ]
        outcome.verifier_test_patch_context = (
            "diff --git a/tests/test_foo.py b/tests/test_foo.py\n"
            "--- a/tests/test_foo.py\n"
            "+++ b/tests/test_foo.py\n"
            "@@ -1,2 +1,8 @@\n"
            "+def test_componentwise():\n"
            "+    inp = [], [1]\n"
            "+    result = transform([], [1])\n"
            "+    assert_array_equal(inp[0], result[0])\n"
            "+    assert_array_equal(inp[1], result[1])\n"
        )

        target = _build_structured_retry_target(outcome)
        feedback = _build_retry_feedback(outcome)

        repair_target = target["primary_repair_target"]["repair_target"]
        hints = repair_target["semantic_contract_hints"]
        self.assertTrue(any("component-wise" in hint for hint in hints))
        self.assertTrue(any("all-empty" in hint for hint in hints))
        self.assertIn("Semantic contract hint(s):", feedback)
        self.assertIn("component-wise", feedback)

    def test_semantic_retry_target_extracts_failure_line_reference(self) -> None:
        outcome = self._make_semantic_fail_to_pass_attempt()
        outcome.patch_acceptance_errors = [
            (
                "pre_submit_fail_to_pass_failed: python -m pytest "
                "tests/test_foo.py::test_empty | returncode: 1 | "
                "failed_tests: tests/test_foo.py::test_empty | "
                "assertion_excerpt: E AssertionError: shapes mismatch | "
                "stdout_tail: tests/test_foo.py:42: AssertionError"
            )
        ]

        target = _build_structured_retry_target(outcome)

        repair_target = target["primary_repair_target"]["repair_target"]
        self.assertEqual(
            repair_target["failure_line_references"],
            [
                {
                    "path": "tests/test_foo.py",
                    "line": 42,
                    "text": "AssertionError",
                }
            ],
        )

    def test_pre_submit_fail_to_pass_feedback_requires_semantic_correction(self) -> None:
        outcome = self._make_semantic_fail_to_pass_attempt()
        outcome.verifier_test_patch_context = (
            "diff --git a/tests/test_foo.py b/tests/test_foo.py\n"
            "+def test_empty():\n"
            "+    assert result == expected\n"
        )

        feedback = _build_retry_feedback(outcome)

        self.assertIn("previous patch already produced a diff", feedback)
        self.assertIn("did not satisfy the fail-to-pass assertion", feedback)
        self.assertIn("Do not reuse the same patch shape", feedback)
        self.assertIn("def test_empty", feedback)
        self.assertIn("+        return []", feedback)

    def test_semantic_retry_target_extracts_test_from_wrapper_managed_command(self) -> None:
        outcome = self._make_semantic_fail_to_pass_attempt()
        wrapper_command = (
            "wsl -d Ubuntu-24.04 sh -lc \"docker run --rm image /bin/bash -lc "
            "'git apply -v /tmp/swebench-test.patch && python -m pytest -xvs "
            "astropy/wcs/tests/test_wcs.py::test_zero_size_input'\""
        )
        outcome.patch_acceptance_errors = [
            (
                "pre_submit_fail_to_pass_failed: "
                + wrapper_command
                + " | returncode: 1 | exception_types: InconsistentAxisTypesError | "
                + "assertion_excerpt: E InconsistentAxisTypesError: empty input"
            )
        ]
        outcome.pre_submit_verification_results = [
            {
                "command": wrapper_command,
                "returncode": 1,
                "failure_kind": "test",
                "failure_summary": {
                    "exception_types": ["InconsistentAxisTypesError"],
                    "assertion_excerpt": "E InconsistentAxisTypesError: empty input",
                    "output_excerpt": "1 failed",
                },
            }
        ]

        target = _build_structured_retry_target(outcome)

        repair_target = target["primary_repair_target"]["repair_target"]
        self.assertEqual(
            repair_target["failed_tests"],
            ["astropy/wcs/tests/test_wcs.py::test_zero_size_input"],
        )
        self.assertIn("astropy/wcs/tests/test_wcs.py", target["focus_files"])
        self.assertNotIn("docker run", "\n".join(target["focus_files"]))

    def test_semantic_retry_target_survives_later_safety_and_transport_attempts(self) -> None:
        semantic_outcome = self._make_semantic_fail_to_pass_attempt()
        safety_outcome = _make_attempt(2, patch_text="")
        safety_outcome.agent_diagnostics = [
            {
                "kind": "python_edit_safety_violation",
                "reason": "missing_exact_symbol_read_before_python_edit",
                "path": "src/foo.py",
                "functionName": "Foo.convert",
                "startLine": 10,
                "endLine": 12,
                "message": "Python edit safety requires an exact symbol read.",
            }
        ]
        transport_outcome = _make_attempt(3, patch_text="")
        transport_outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="Task failed | Model returned empty content after 2 response attempts.",
            stderr="",
        )

        target = _build_structured_retry_target_for_attempts([
            semantic_outcome,
            safety_outcome,
            transport_outcome,
        ])

        self.assertIsNotNone(target)
        self.assertEqual(
            target["primary_repair_target"]["retry_mode"],
            "semantic_verification_failure_repair",
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["failed_tests"],
            ["tests/test_foo.py::test_empty"],
        )
        secondary_modes = [constraint["retry_mode"] for constraint in target["secondary_constraints"]]
        self.assertIn("python_boundary_safe_local_edit", secondary_modes)
        self.assertEqual(target["all_retry_modes"][0], "semantic_verification_failure_repair")
        self.assertIn("reread_exact_python_symbol_body", target["must_do_first"])
        self.assertIn("create_minimal_write_tool_diff", target["must_do_first"])
        self.assertIn("reuse_previous_patch_without_semantic_change", target["must_not_do"])

    def test_stronger_semantic_retry_target_keeps_patch_shape_over_later_no_diff_failure(self) -> None:
        semantic_outcome = self._make_semantic_fail_to_pass_attempt()
        no_diff_semantic_outcome = _make_attempt(2, patch_text="")
        no_diff_semantic_outcome.patch_acceptance_errors = [
            (
                "pre_submit_fail_to_pass_failed: python -m pytest "
                "tests/test_foo.py::test_empty | returncode: 1 | "
                "failed_tests: tests/test_foo.py::test_empty | "
                "exception_types: ValueError | "
                "assertion_excerpt: E ValueError: still failing"
            )
        ]
        no_diff_semantic_outcome.pre_submit_verification_results = [
            {
                "command": "python -m pytest tests/test_foo.py::test_empty",
                "returncode": 1,
                "failure_kind": "test",
                "failure_summary": {
                    "failed_tests": ["tests/test_foo.py::test_empty"],
                    "exception_types": ["ValueError"],
                    "assertion_excerpt": "E ValueError: still failing",
                    "output_excerpt": "1 failed",
                },
            }
        ]

        target = _build_structured_retry_target_for_attempts([
            semantic_outcome,
            no_diff_semantic_outcome,
        ])

        self.assertIsNotNone(target)
        primary_repair_target = target["primary_repair_target"]["repair_target"]
        self.assertEqual(primary_repair_target["previous_changed_files"], ["src/foo.py"])
        self.assertEqual(primary_repair_target["previous_patch_shape"]["files"], ["src/foo.py"])
        self.assertEqual(primary_repair_target["previous_patch_shape"]["added_lines"], 1)
        self.assertIn("return func(xy, origin)", primary_repair_target["implementation_context_reads"][0]["body_excerpt"])
        self.assertIn("src/foo.py", target["focus_files"])
        secondary_modes = [constraint["retry_mode"] for constraint in target["secondary_constraints"]]
        self.assertIn("semantic_verification_failure_repair", secondary_modes)

    def test_builds_structured_retry_target_for_duplicated_live_block(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/astropy/modeling/separable.py b/astropy/modeling/separable.py\n")
        outcome.patch_changed_files = ["astropy/modeling/separable.py"]
        outcome.patch_acceptance_errors = [
            (
                "duplicated_live_implementation_block: astropy/modeling/separable.py "
                "| function=_cstack | name=cright "
                "| targets=cright, cright[-right.shape[0]:, -right.shape[1]:] "
                "| added_new_start=244 | stale_context_start=246"
            ),
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(target["primary_repair_target"]["retry_mode"], "in_place_live_block_repair")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["file"], "astropy/modeling/separable.py")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["function"], "_cstack")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["stale_context_start"], 246)
        self.assertIn("replace_range", target["primary_repair_target"]["preferred_tools"])
        self.assertIn("stack_new_block_before_stale_block", target["primary_repair_target"]["disallowed_actions"])
        self.assertEqual(target["secondary_constraints"], [])
        self.assertEqual(target["all_retry_modes"], ["in_place_live_block_repair"])
        self.assertIn("restore_stale_block_from_head", target["must_do_first"])
        self.assertIn("stack_new_block_before_stale_block", target["must_not_do"])
        self.assertIn("run_verification", target["only_after_diff_exists"])

    def test_builds_structured_retry_target_for_definition_boundary_repair(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            "removed_python_definitions: function helper",
            "moved_python_definitions: helper -> other.helper",
            "missing_python_definitions: helper",
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(target["primary_repair_target"]["retry_mode"], "restore_definition_boundaries")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["kind"], "python_definition_boundary")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["files"], ["src/foo.py"])
        self.assertIn("function helper", target["primary_repair_target"]["repair_target"]["preserve_definitions"])
        self.assertIn("helper -> other.helper", target["primary_repair_target"]["repair_target"]["moved_definitions"])
        self.assertIn("definition_delete", target["primary_repair_target"]["disallowed_actions"])
        self.assertEqual(target["secondary_constraints"], [])
        self.assertIn("restore_missing_or_moved_definitions", target["must_do_first"])
        self.assertIn("definition_delete", target["must_not_do"])

    def test_builds_structured_retry_target_for_no_write_evidence(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.session_summary = SessionSummary(
            None,
            "blocked",
            "blocked",
            "Task appears to require a workspace change, but no write-tool evidence was produced.",
            [],
            None,
        )

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(target["primary_repair_target"]["retry_mode"], "force_minimal_write_evidence")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["kind"], "write_tool_evidence_missing")
        self.assertIn("replace_range", target["primary_repair_target"]["preferred_tools"])
        self.assertIn("verification_before_edit", target["primary_repair_target"]["disallowed_actions"])
        self.assertIn("create_minimal_write_tool_diff", target["must_do_first"])
        self.assertIn("verification_before_edit", target["must_not_do"])
        self.assertIn("emit_final_summary", target["only_after_diff_exists"])

    def test_builds_structured_retry_target_for_no_write_evidence_from_shell_write_intent(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "shell_write_intent_without_effect",
                "command_excerpt": "python -c \"Path('src/foo.py').write_text(text)\"",
                "message": "Shell command looked like it intended to modify workspace files.",
            }
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(
            target["primary_repair_target"]["retry_mode"],
            "force_minimal_write_evidence",
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["diagnostic_kind"],
            "shell_write_intent_without_effect",
        )

    def test_builds_structured_retry_target_for_final_before_tool_results_protocol_error(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "final_before_tool_results_protocol_error",
                "raw_excerpt": (
                    '{"type":"tool","tool":"replace_range","args":{"path":"src/foo.py"}}'
                    '{"type":"final","summary":"Done too early."}'
                ),
            }
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(target["primary_repair_target"]["retry_mode"], "tool_then_wait_protocol_repair")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["kind"], "protocol_turn_order")
        self.assertIn("tool:replace_range(src/foo.py)", target["primary_repair_target"]["repair_target"]["payload_sequence"])
        self.assertIn("final_with_tool_payload", target["primary_repair_target"]["disallowed_actions"])
        self.assertIn("emit_tool_only_turn", target["must_do_first"])
        self.assertIn("final_with_tool_payload", target["must_not_do"])

    def test_builds_structured_retry_target_for_python_edit_safety_violation(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "python_edit_safety_violation",
                "reason": "introduced_python_syntax_error",
                "path": "astropy/modeling/separable.py",
                "startLine": 244,
                "endLine": 246,
                "message": "Python boundary safety check failed",
            }
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(target["primary_repair_target"]["retry_mode"], "python_boundary_safe_local_edit")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["path"], "astropy/modeling/separable.py")
        self.assertEqual(target["primary_repair_target"]["repair_target"]["reason"], "introduced_python_syntax_error")
        self.assertIn("replace_range", target["primary_repair_target"]["preferred_tools"])
        self.assertIn("broad_python_rewrite", target["primary_repair_target"]["disallowed_actions"])
        self.assertIn("reread_exact_python_symbol_body", target["must_do_first"])
        self.assertIn("broad_python_rewrite", target["must_not_do"])

    def test_builds_structured_retry_target_for_docstring_live_code_boundary_repair(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/astropy/io/ascii/rst.py b/astropy/io/ascii/rst.py\n")
        outcome.patch_changed_files = ["astropy/io/ascii/rst.py"]
        outcome.patch_acceptance_errors = [
            (
                "non_live_implementation_change: astropy/io/ascii/rst.py "
                "| categories=docstring | changed_lines=4"
            ),
            (
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py "
                "| class_scope=RST | kwargs=header_rows"
            ),
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(
            target["primary_repair_target"]["retry_mode"],
            "docstring_boundary_live_code_repair",
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["path"],
            "astropy/io/ascii/rst.py",
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["function"],
            "RST",
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["kwargs"],
            ["header_rows"],
        )
        self.assertIn(
            "write_inside_docstring_block",
            target["primary_repair_target"]["disallowed_actions"],
        )
        self.assertIn(
            "insert_constructor_inside_docstring",
            target["primary_repair_target"]["disallowed_actions"],
        )
        self.assertIn(
            "restore_docstring_region_from_head_if_needed",
            target["must_do_first"],
        )
        self.assertIn(
            "apply_live_edit_after_docstring_boundary",
            target["must_do_first"],
        )

    def test_builds_structured_retry_target_for_wrapper_python_syntax_rejection(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:42:unexpected indent | context: L40:return x || >>L42:elif value:",
            "unsafe_implementation_boundary_hunk: src/foo.py | old_start=30,new_start=30 | span=48, changed_lines=18, touches_def_class",
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(
            target["primary_repair_target"]["retry_mode"],
            "python_boundary_safe_local_edit",
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["kind"],
            "python_syntax_error",
        )
        same_family = [
            constraint
            for constraint in target["secondary_constraints"]
            if constraint["retry_mode"] == "python_boundary_safe_local_edit"
        ]
        self.assertEqual(len(same_family), 1)
        self.assertEqual(
            same_family[0]["repair_target"]["kind"],
            "unsafe_implementation_boundary_hunk",
        )

    def test_keeps_multiple_same_family_python_boundary_constraints(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "python_edit_safety_violation",
                "reason": "introduced_python_syntax_error",
                "path": "src/foo.py",
                "startLine": 10,
                "endLine": 12,
                "message": "first",
            },
            {
                "kind": "python_edit_safety_violation",
                "reason": "unsafe_existing_python_full_write",
                "path": "src/bar.py",
                "startLine": 1,
                "endLine": 20,
                "message": "second",
            },
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["path"],
            "src/foo.py",
        )
        same_family = [
            constraint
            for constraint in target["secondary_constraints"]
            if constraint["retry_mode"] == "python_boundary_safe_local_edit"
        ]
        self.assertEqual(len(same_family), 1)
        self.assertEqual(
            same_family[0]["repair_target"]["path"],
            "src/bar.py",
        )

    def test_builds_multi_constraint_retry_target_with_python_primary(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.session_summary = SessionSummary(
            None,
            "blocked",
            "blocked",
            "Task appears to require a workspace change, but no write-tool evidence was produced.",
            [],
            None,
        )
        outcome.agent_diagnostics = [
            {
                "kind": "python_edit_safety_violation",
                "reason": "introduced_python_syntax_error",
                "path": "astropy/modeling/separable.py",
                "startLine": 244,
                "endLine": 251,
                "message": "Python boundary safety check failed",
            },
            {
                "kind": "final_before_tool_results_protocol_error",
                "raw_excerpt": (
                    '{"type":"tool","tool":"replace_range","args":{"path":"astropy/modeling/separable.py"}}'
                    '{"type":"final","summary":"Done too early."}'
                ),
            },
            {
                "kind": "verification_environment_failure",
                "environment_failure_kind": "python_dependency_missing",
                "missing_module": "hypothesis",
                "command_excerpt": "python -m pytest -xvs test_target.py",
            },
        ]

        target = _build_structured_retry_target(outcome)

        self.assertIsNotNone(target)
        self.assertEqual(target["primary_repair_target"]["retry_mode"], "python_boundary_safe_local_edit")
        secondary_modes = [constraint["retry_mode"] for constraint in target["secondary_constraints"]]
        self.assertIn("tool_then_wait_protocol_repair", secondary_modes)
        self.assertIn("force_minimal_write_evidence", secondary_modes)
        self.assertIn("verification_environment_guard", secondary_modes)
        self.assertEqual(
            target["all_retry_modes"],
            [
                "python_boundary_safe_local_edit",
                "tool_then_wait_protocol_repair",
                "force_minimal_write_evidence",
                "verification_environment_guard",
            ],
        )
        self.assertIn("reread_exact_python_symbol_body", target["must_do_first"])
        self.assertIn("create_minimal_write_tool_diff", target["must_do_first"])
        self.assertIn("emit_tool_only_turn", target["must_do_first"])
        self.assertIn("broad_python_rewrite", target["must_not_do"])
        self.assertIn("final_with_tool_payload", target["must_not_do"])
        self.assertIn("verification_before_edit", target["must_not_do"])
        self.assertIn("run_available_narrow_check", target["only_after_diff_exists"])
        self.assertIn("emit_final_summary", target["only_after_diff_exists"])

    def test_parses_duplicated_live_block_targets_with_embedded_commas(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/astropy/modeling/separable.py b/astropy/modeling/separable.py\n")
        outcome.patch_changed_files = ["astropy/modeling/separable.py"]
        outcome.patch_acceptance_errors = [
            (
                "duplicated_live_implementation_block: astropy/modeling/separable.py "
                "| function=_cstack | name=cright "
                "| targets_json=[\"cright\", \"cright[-right.shape[0]:, -right.shape[1]:]\"] "
                "| block_length=2 | added_new_start=244 | stale_context_start=246"
            ),
        ]

        target = _build_structured_retry_target(outcome)

        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["targets"],
            ["cright", "cright[-right.shape[0]:, -right.shape[1]:]"],
        )
        self.assertEqual(
            target["primary_repair_target"]["repair_target"]["stale_context_end"],
            247,
        )

    def test_missing_required_files_feedback_states_full_file_set_invariant(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/only.py b/src/only.py\n+patched\n")
        outcome.patch_changed_files = ["src/only.py"]
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py, src/also_required.py",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("Missing required changed files: src/required.py, src/also_required.py.", feedback)
        self.assertIn("hard invariant", feedback)
        self.assertIn("every listed file must have a non-empty diff", feedback)

    def test_no_patch_missing_required_files_feedback_prioritizes_editing(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py, src/also_required.py",
        ]
        outcome.diagnostic_flags = [
            "step_limit",
            "patch_missing_required_files",
            "patch_rejected",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("did not produce any repository diff", feedback)
        self.assertIn("Missing required changed files: src/required.py, src/also_required.py.", feedback)
        self.assertIn("do not spend more turns on broad exploration", feedback)
        self.assertIn("First create a minimal coherent diff", feedback)
        self.assertIn("touches every missing required file", feedback)

    def test_no_patch_patch_acceptance_retry_reason_is_accurate(self) -> None:
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="",
            patch_acceptance_errors=[
                "missing_required_changed_files: src/required.py",
            ],
        )

        self.assertIn("produced no repository diff", reason)
        self.assertIn("failed wrapper patch-acceptance checks", reason)
        self.assertNotIn("produced a repository diff", reason)

    def test_step_limit_no_diff_feedback_prioritizes_edit_before_verification(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.diagnostic_flags = ["step_limit"]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("hit the step limit", feedback)
        self.assertIn("first create a minimal non-empty repository diff", feedback)
        self.assertIn("git diff --name-only", feedback)
        self.assertIn("only then run the smallest available verification", feedback)

    def test_layout_semantic_closure_gap_feedback_requires_downstream_inspection(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.diagnostic_flags = ["step_limit"]
        outcome.agent_diagnostics = [
            {
                "kind": "layout_semantic_closure_gap",
                "observed_status": "single_read_target_only",
                "read_file_paths": ["pkg/layout.py"],
                "python_symbol_reads": [
                    {"path": "pkg/layout.py", "symbol": "LayoutWriter.__init__"},
                ],
            },
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("layout-affecting option", feedback)
        self.assertIn("only observed one read target", feedback)
        self.assertIn("pkg/layout.py", feedback)
        self.assertIn("LayoutWriter.__init__", feedback)
        self.assertIn("downstream reader, consumer, or test", feedback)

    def test_multi_entry_api_closure_gap_feedback_requires_sibling_forms(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.diagnostic_flags = ["step_limit"]
        outcome.agent_diagnostics = [
            {
                "kind": "multi_entry_api_closure_gap",
                "observed_status": "single_form_only",
                "distinct_read_targets": [
                    "pkg/api.py::normalize_value",
                    "pkg/tests/test_api.py::test_scalar_input",
                ],
                "test_related_read_targets": [
                    "pkg/tests/test_api.py::test_scalar_input",
                ],
            },
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("multi-entry API", feedback)
        self.assertIn("single observed form", feedback)
        self.assertIn("normalize_value", feedback)
        self.assertIn("test_scalar_input", feedback)
        self.assertIn("sibling entry forms", feedback)
        self.assertIn("list/array/scalar", feedback)

    def test_removed_definitions_feedback_is_actionable(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            "removed_python_definitions: helper",
            "python_syntax_error: src/foo.py:3:unterminated triple-quoted string literal",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("removed existing Python class/function definitions", feedback)
        self.assertIn("helper", feedback)
        self.assertIn("balanced string delimiters", feedback)
        self.assertIn("Use a surgical retry", feedback)
        self.assertIn("preserve the existing module and function boundary structure", feedback)
        self.assertIn("src/foo.py", feedback)
        self.assertIn("do not delete, rename, inline, or replace", feedback)

    def test_syntax_feedback_warns_against_function_boundary_bleed(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:42:unexpected indent | context: "
            "L40:return result || >>L42:elif isinstance(x, Model):",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("Use a surgical retry", feedback)
        self.assertIn("function or class boundaries", feedback)
        self.assertIn("after a return statement", feedback)
        self.assertIn("no unrelated def/class lines should be removed", feedback)

    def test_implementation_syntax_feedback_avoids_large_replace_range(self) -> None:
        large_patch = "\n".join([
            "diff --git a/src/foo.py b/src/foo.py",
            "--- a/src/foo.py",
            "+++ b/src/foo.py",
            "@@ -1,90 +1,90 @@",
            *("- old line" for _ in range(30)),
            *("+ new line" for _ in range(30)),
        ])
        outcome = _make_attempt(1, patch_text=large_patch)
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            "removed_python_definitions: function helper",
            "python_syntax_error: src/foo.py:30:unterminated triple-quoted string literal "
            "(detected at line 60) | context: "
            "L28:result = 1 || L29:doc = \"\"\" || >>L30:if value: || L31:return result",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("implementation-file syntax or AST boundary failures", feedback)
        self.assertIn("broad `replace_range` edits as unsafe", feedback)
        self.assertIn("do not replace a whole module, class, or function", feedback)
        self.assertIn("docstring delimiters", feedback)
        self.assertIn("smallest statement block", feedback)
        self.assertIn("git diff --function-context", feedback)

    def test_implementation_docstring_boundary_feedback_restores_docstring_first(self) -> None:
        patch = "\n".join([
            "diff --git a/pkg/mod.py b/pkg/mod.py",
            "--- a/pkg/mod.py",
            "+++ b/pkg/mod.py",
            "@@ -10,12 +10,12 @@ def helper(value):",
            "     Parameters",
            "-    \"\"\"",
            "+    if value:",
            "+        return 1",
            "     return value",
        ])
        outcome = _make_attempt(1, patch_text=patch)
        outcome.patch_changed_files = ["pkg/mod.py"]
        outcome.patch_acceptance_errors = [
            "python_syntax_error: pkg/mod.py:30:unterminated triple-quoted string literal "
            "(detected at line 40) | context: L28:return value || >>L30:\"\"\"",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("implementation diff touched docstring delimiter lines", feedback)
        self.assertIn("restore the original docstring text/delimiters first", feedback)
        self.assertIn("restore that surrounding region from `HEAD` first", feedback)
        self.assertIn("outside docstring blocks", feedback)
        self.assertIn("changed hunks containing", feedback)

    def test_implementation_function_boundary_feedback_keeps_range_inside_body(self) -> None:
        patch = "\n".join([
            "diff --git a/pkg/mod.py b/pkg/mod.py",
            "--- a/pkg/mod.py",
            "+++ b/pkg/mod.py",
            "@@ -20,18 +20,9 @@ def first(value):",
            "     if value:",
            "-        return value",
            "-    return None",
            " def second(value):",
            "     return value + 1",
        ])
        outcome = _make_attempt(1, patch_text=patch)
        outcome.patch_changed_files = ["pkg/mod.py"]
        outcome.patch_acceptance_errors = [
            "python_syntax_error: pkg/mod.py:22:expected an indented block",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("implementation hunk touched a `def`/`class` boundary", feedback)
        self.assertIn("do not paste a complete function or class", feedback)
        self.assertIn("wholly inside one existing function body", feedback)
        self.assertIn("before the next `def`/`class`", feedback)
        self.assertIn("nested helper `def`s or sibling `if`/`elif`/`else` branches", feedback)

    def test_local_assignment_guard_feedback_preserves_setup_lines(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            (
                "removed_local_assignment_with_later_use: src/foo.py | function=render | "
                "name=month | removed_old_line=24 | same_hunk_later_use | "
                "current_assignment_missing | first_current_load_line=28"
            ),
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("removed or moved a simple local assignment", feedback)
        self.assertIn("Preserve simple local assignment/context lines", feedback)
        self.assertIn("do not delete it or move its assignment past that use", feedback)
        self.assertIn("nearby `name = ...` setup lines", feedback)

    def test_local_assignment_cluster_feedback_preserves_regex_setup_block(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/astropy/io/ascii/qdp.py b/astropy/io/ascii/qdp.py\n")
        outcome.patch_changed_files = ["astropy/io/ascii/qdp.py"]
        outcome.patch_acceptance_errors = [
            (
                "rewrote_local_assignment_cluster: astropy/io/ascii/qdp.py | "
                "function=_line_type | old_start=69 | new_start=69 | "
                "names=_type_re, _line_type_re, line | removed_old_lines=70, 71, 72 | "
                "same_hunk_later_use_count=3"
            ),
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("rewrote a local setup-assignment cluster", feedback)
        self.assertIn("Keep local setup assignments in place", feedback)
        self.assertIn("Do not replace a whole regex/setup block", feedback)

    def test_non_live_implementation_feedback_requires_live_code_edit(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/astropy/io/ascii/rst.py b/astropy/io/ascii/rst.py\n")
        outcome.patch_changed_files = ["astropy/io/ascii/rst.py"]
        outcome.patch_acceptance_errors = [
            (
                "non_live_implementation_change: astropy/io/ascii/rst.py "
                "| categories=docstring | changed_lines=2"
            ),
            (
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py "
                "| class_scope=RST | kwargs=header_rows"
            ),
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("only changed non-live Python text", feedback)
        self.assertIn("existing docstring/comment block", feedback)
        self.assertIn("live `__init__` signature still does not accept", feedback)
        self.assertIn(
            "Do not insert live implementation statements such as `def __init__` into the RST docstring or `Example::` block",
            feedback,
        )
        self.assertIn(
            "place the real constructor/body edit after the closing docstring delimiter",
            feedback,
        )
        self.assertIn("smallest direct call or targeted test", feedback)

    def test_duplicated_live_block_feedback_forces_in_place_replacement(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/astropy/modeling/separable.py b/astropy/modeling/separable.py\n")
        outcome.patch_changed_files = ["astropy/modeling/separable.py"]
        outcome.patch_acceptance_errors = [
            (
                "duplicated_live_implementation_block: astropy/modeling/separable.py "
                "| function=_cstack | name=cright "
                "| targets=cright, cright[-right.shape[0]:, -right.shape[1]:] "
                "| added_new_start=244 | stale_context_start=246"
            ),
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "edit_apply_without_effect",
                "command_excerpt": (
                    "SUGGESTED_REPLACE_RANGE_CANDIDATE: "
                    "{\"path\":\"astropy/modeling/separable.py\",\"startLine\":242,\"endLine\":244}"
                ),
            }
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("inserted a new live assignment block", feedback)
        self.assertIn("stale live block immediately after it unchanged", feedback)
        self.assertIn("restore the stale live block from `HEAD` first", feedback)
        self.assertIn("replace the original stale block in place", feedback)
        self.assertIn("exact stale/new line range", feedback)
        self.assertIn("do not broaden to a full-function or neighboring-definition rewrite", feedback)

    def test_control_flow_boundary_feedback_preserves_branch_headers(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            (
                "python_syntax_error: src/foo.py:12:expected an indented block after 'else' "
                "statement on line 11 | context: L10:if flag: || L11:else: || >>L12:return value"
            ),
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("broke a local control-flow header/body boundary", feedback)
        self.assertIn("`if`/`elif`/`else`/`try`/`except`/`finally`", feedback)
        self.assertIn("first statement inside each branch aligned together", feedback)

    def test_control_flow_boundary_feedback_handles_post_return_branch_tail(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            (
                "python_syntax_error: src/foo.py:18:unexpected indent | context: "
                "L15:return helper(value) || >>L18:value = normalize(value) || "
                "L19:except Exception: || L20:raise TypeError("
            ),
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("broke a local control-flow header/body boundary", feedback)
        self.assertIn("nested helper `def`s or sibling `if`/`elif`/`else` branches", feedback)
        self.assertIn("branch aligned together", feedback)

    def test_boundary_retry_feedback_compresses_preserved_diagnostic_context(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_changed_files = ["src/foo.py"]
        outcome.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:10:invalid syntax",
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "serial_tool_batch_truncated",
                "executed_count": 2,
                "total_count": 3,
                "reason": "productive step budget reached",
            },
            {
                "kind": "tool_output_truncated",
                "tool_name": "shell",
                "output_name": "stdout",
                "original_lines": 500,
                "returned_lines": 200,
            },
            {
                "kind": "final_before_tool_results_protocol_error",
                "raw_excerpt": (
                    '{"type":"tool","tool":"replace_range","args":{"path":"src/foo.py",'
                    '"content":"large"}}{"type":"final","summary":"Done too early."}'
                ),
            },
            {
                "kind": "verification_environment_failure",
                "missing_module": "asgiref",
                "failure_excerpt": "ModuleNotFoundError: No module named 'asgiref'",
            },
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("Protocol diagnostic summary", feedback)
        self.assertNotIn("asgiref", feedback)
        self.assertNotIn("serial tool batch", feedback)
        self.assertNotIn("Output budget", feedback)

    def test_test_file_syntax_feedback_preserves_literal_boundaries(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/tests/test_rst.py b/tests/test_rst.py\n")
        outcome.patch_changed_files = ["astropy/io/ascii/tests/test_rst.py"]
        outcome.patch_acceptance_errors = [
            "python_syntax_error: astropy/io/ascii/tests/test_rst.py:149:invalid syntax | context: "
            "L146:\"   ==== ==== ====  \\n\" || L147:\"    3    3.4  foo\\n\" || "
            "L148:\"    1    4.5  bar\\n\" || >>L149:def test_write_normal():",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("For test-file syntax errors", feedback)
        self.assertIn("list/table literal", feedback)
        self.assertIn("quoted expected-output / fixture-data literal content", feedback)
        self.assertIn("Restore the surrounding literal exactly first", feedback)
        self.assertIn("top-level function or class-method boundary", feedback)
        self.assertIn("python -m py_compile", feedback)

    def test_pre_submit_retry_feedback_prioritizes_failure_excerpt(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/foo.py b/src/foo.py\n")
        outcome.patch_acceptance_errors = [
            "pre_submit_verification_failed: "
            + "docker run --rm very-long-image-name /bin/bash -lc 'python -m pytest tests/test_target.py'"
            + " | stdout_tail: FAILED tests/test_target.py::test_target ValueError: boom"
            + " | stderr_tail: warning noise"
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("stdout_tail: FAILED tests/test_target.py::test_target ValueError: boom", feedback)
        self.assertIn("stderr_tail: warning noise", feedback)
        self.assertNotIn("docker run --rm very-long-image-name", feedback)

    def test_windows_heredoc_failure_feedback_sets_shell_invariant(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py",
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "windows_shell_heredoc_unsupported",
                "message": "<< was unexpected at this time.",
                "command_excerpt": "python - <<'PY'",
            }
        ]
        outcome.diagnostic_flags = [
            "windows_shell_heredoc_unsupported",
            "patch_missing_required_files",
            "patch_rejected",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("Unix heredoc syntax", feedback)
        self.assertIn("Windows/PowerShell", feedback)
        self.assertIn("do not use `python - <<'PY'`", feedback)
        self.assertIn("replace_range", feedback)
        self.assertIn("do not spend more steps on shell-based file reads", feedback)
        self.assertIn("one narrow `read_file` range", feedback)
        self.assertIn("git diff --name-only", feedback)

    def test_shell_write_intent_without_effect_feedback_sets_edit_tool_invariant(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py",
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "shell_write_intent_without_effect",
                "message": "Shell command looked like it intended to modify workspace files.",
                "command_excerpt": "python -c \"Path('src/required.py').write_text(text)\"",
                "write_intent_signals": ["python_path_write_text"],
                "observed_paths": [],
            }
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("looked like it intended to modify", feedback)
        self.assertIn("no repository diff", feedback)
        self.assertIn("python_path_write_text", feedback)
        self.assertIn("do not use shell commands to modify files", feedback)
        self.assertIn("replace_range", feedback)
        self.assertIn("git diff --name-only", feedback)

    def test_edit_apply_without_effect_feedback_uses_line_range_edit(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "edit_apply_without_effect",
                "message": "Exact-string patching is brittle after CRLF mismatch.",
                "command_excerpt": "SUGGESTED_REPLACE_RANGE_CANDIDATE: src/foo.py lines 10-12",
            }
        ]

        feedback = _build_retry_feedback(outcome)
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "blocked", "blocked", None, [], None),
            patch_text="",
            patch_acceptance_errors=[],
            agent_diagnostics=outcome.agent_diagnostics,
        )

        self.assertIn("edit/apply mismatch", feedback)
        self.assertIn("SUGGESTED_REPLACE_RANGE_CANDIDATE", feedback)
        self.assertIn("replace_range", feedback)
        self.assertIn("Do not retry the same exact-string patch", feedback)
        self.assertIn("Do not include a final/summary payload in the same response", feedback)
        self.assertIn("git diff --name-only", feedback)
        self.assertIn("edit/apply mismatch", reason)

    def test_verification_environment_failure_feedback_prioritizes_source_diff(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: django/utils/http.py",
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "verification_environment_failure",
                "missing_module": "asgiref",
                "failure_excerpt": "ModuleNotFoundError: No module named 'asgiref'",
                "command_excerpt": (
                    'python -m pytest -xvs tests/utils_tests/test_http.py '
                    '-k "test_parsing_rfc850"'
                ),
            }
        ]

        feedback = _build_retry_feedback(outcome)
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="",
            patch_acceptance_errors=outcome.patch_acceptance_errors,
            agent_diagnostics=outcome.agent_diagnostics,
        )

        self.assertIn("import/collection", feedback)
        self.assertIn("asgiref", feedback)
        self.assertIn("do not rerun the same unavailable verification command", feedback)
        self.assertIn("First produce a non-empty source diff", feedback)
        self.assertIn("import/collection", reason)
        self.assertIn("stop repeating the unavailable verification command", reason)

    def test_verification_environment_failure_feedback_names_missing_docker_image(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "verification_environment_failure",
                "environment_failure_kind": "docker_image_missing",
                "failure_excerpt": "No such image: sweb.eval.x86_64.repo__issue:latest",
                "command_excerpt": "wsl -d Ubuntu-24.04 sh -lc \"docker image inspect ...\"",
            }
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("configured SWE-bench Docker image is unavailable", feedback)
        self.assertIn("No such image", feedback)
        self.assertIn("do not rerun the same unavailable verification command", feedback)

    def test_final_before_tool_results_protocol_feedback_waits_for_tools(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "final_before_tool_results_protocol_error",
                "raw_excerpt": (
                    '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
                    '{"type":"final","summary":"Done."}'
                ),
            }
        ]
        outcome.diagnostic_flags = [
            "protocol_error",
            "final_before_tool_results_protocol_error",
        ]

        feedback = _build_retry_feedback(outcome)
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="",
            patch_acceptance_errors=[],
            agent_diagnostics=outcome.agent_diagnostics,
        )

        self.assertIn("mixed tool action payloads with a final/summary payload", feedback)
        self.assertIn("wait for their results", feedback)
        self.assertIn("git diff --name-only", feedback)
        self.assertIn("same assistant response", reason)
        self.assertIn("wait for tool results", reason)

    def test_protocol_feedback_summarizes_large_tool_payloads(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "final_before_tool_results_protocol_error",
                "raw_excerpt": (
                    '{"type":"tool","tool":"replace_range","args":'
                    '{"path":"src/foo.py","content":"'
                    + ("line\\n" * 80)
                    + '"}}{"type":"final","summary":"Done too early."}'
                ),
            }
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("Protocol diagnostic summary", feedback)
        self.assertIn("tool:replace_range(src/foo.py)", feedback)
        self.assertIn("final/summary", feedback)
        self.assertNotIn('"content"', feedback)
        self.assertNotIn("line\\nline\\nline", feedback)

    def test_collect_agent_diagnostics_extracts_edit_apply_without_effect(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "SUGGESTED_REPLACE_RANGE_CANDIDATE:\n"
                "{\"path\":\"src/foo.py\",\"startLine\":10,\"endLine\":12}\n"
                "HINT: Exact-string patching is brittle after formatting drift or CRLF/LF mismatches.\n"
            ),
            stderr="",
            session_summary=SessionSummary(None, "blocked", "blocked", None, [], None),
        )
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "blocked", "blocked", None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=diagnostics,
        )

        self.assertEqual(diagnostics[0]["kind"], "edit_apply_without_effect")
        self.assertIn("SUGGESTED_REPLACE_RANGE_CANDIDATE", diagnostics[0]["command_excerpt"])
        self.assertIn("edit_apply_without_effect", flags)

    def test_collect_agent_diagnostics_extracts_verification_environment_failure(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "COMMAND:\n"
                "python -m pytest -xvs tests/utils_tests/test_http.py -k \"target\"\n\n"
                "STDOUT:\n"
                "ImportError while importing test module 'tests/utils_tests/test_http.py'.\n"
                "django\\db\\utils.py:5: in <module>\n"
                "    from asgiref.local import Local\n"
                "E   ModuleNotFoundError: No module named 'asgiref'\n"
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=diagnostics,
        )

        self.assertEqual(diagnostics[0]["kind"], "verification_environment_failure")
        self.assertEqual(diagnostics[0]["missing_module"], "asgiref")
        self.assertIn("python -m pytest", diagnostics[0]["command_excerpt"])
        self.assertIn("verification_environment_failed", flags)

    def test_collect_agent_diagnostics_extracts_docker_image_missing_environment_kind(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "COMMAND:\n"
                "wsl -d Ubuntu-24.04 sh -lc \"docker image inspect sweb.eval.x86_64.repo__issue:latest\"\n\n"
                "STDERR:\n"
                "No such image: sweb.eval.x86_64.repo__issue:latest\n"
                "docker: Error response from daemon: pull access denied.\n"
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )

        self.assertEqual(diagnostics[0]["kind"], "verification_environment_failure")
        self.assertEqual(diagnostics[0]["environment_failure_kind"], "docker_image_missing")

    def test_collect_agent_diagnostics_extracts_final_before_tool_results_protocol(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "[assistant raw]\n"
                '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
                '{"type":"final","summary":"Done before the tool result."}\n'
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=diagnostics,
        )

        self.assertEqual(diagnostics[0]["kind"], "final_before_tool_results_protocol_error")
        self.assertIn("read_file", diagnostics[0]["raw_excerpt"])
        self.assertIn("final_before_tool_results_protocol_error", flags)
        self.assertIn("protocol_error", flags)

    def test_collect_agent_diagnostics_ignores_autocode_salvaged_same_turn_summary(self) -> None:
        stdout = (
            "[assistant raw]\n"
            '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
            '{"summary":""}\n\n'
            "[tool]\n"
            "Tool protocol\n"
            "Rationale: Same-turn final/summary content was ignored because tool calls must run first.\n"
            "Result:\n"
            "Ignored the same-turn final/summary payload and preserved the executable tool call(s). "
            "Continue only after the tool results are available.\n"
        )
        diagnostics = _collect_agent_diagnostics(
            stdout=stdout,
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )
        flags = _collect_attempt_flags(
            stdout=stdout,
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=diagnostics,
        )

        self.assertFalse(
            any(
                diagnostic["kind"] == "final_before_tool_results_protocol_error"
                for diagnostic in diagnostics
            )
        )
        self.assertNotIn("final_before_tool_results_protocol_error", flags)
        self.assertNotIn("protocol_error", flags)

    def test_collect_agent_diagnostics_keeps_structured_protocol_error(self) -> None:
        structured = json.dumps({
            "kind": "final_before_tool_results_protocol_error",
            "raw_excerpt": (
                '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
                '{"summary":""}'
            ),
        })
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "[assistant raw]\n"
                '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
                '{"summary":""}\n'
                "[tool]\n"
                "Tool protocol\n"
                "Rationale: Same-turn final/summary content was ignored because tool calls must run first.\n"
                f"DIAGNOSTIC_JSON: {structured}\n"
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )

        self.assertEqual(
            [diagnostic["kind"] for diagnostic in diagnostics],
            ["final_before_tool_results_protocol_error"],
        )

    def test_collect_agent_diagnostics_ignores_wrapper_retry_feedback_noise(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "Wrapper retry feedback:\n"
                "Edit/apply diagnostic excerpt: SUGGESTED_REPLACE_RANGE_CANDIDATE: "
                "src/foo.py lines 10-12\n"
                "Environment failure excerpt: ModuleNotFoundError: No module named 'asgiref'\n"
                "Protocol diagnostic excerpt: "
                '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
                '{"type":"final","summary":"already reported"}\n'
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )

        self.assertEqual(diagnostics, [])

    def test_collect_agent_diagnostics_compresses_repeated_protocol_and_environment_noise(self) -> None:
        raw_protocol = (
            '{"type":"tool","tool":"read_file","args":{"path":"README.md"}}'
            '{"type":"final","summary":"Done before tool output."}'
        )
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "COMMAND:\n"
                "python -m pytest tests/test_http.py\n"
                "STDOUT:\n"
                "E   ModuleNotFoundError: No module named 'asgiref'\n"
            ),
            stderr="E   ModuleNotFoundError: No module named 'asgiref'\n",
            session_summary=SessionSummary(
                None,
                "failed",
                None,
                None,
                [],
                None,
                raw_events=[
                    {"content": f"[assistant raw]\n{raw_protocol}\n"},
                    {"content": f"[assistant raw]\n{raw_protocol}\n"},
                ],
            ),
        )

        kinds = [diagnostic["kind"] for diagnostic in diagnostics]
        self.assertEqual(kinds.count("final_before_tool_results_protocol_error"), 1)
        self.assertEqual(kinds.count("verification_environment_failure"), 1)
        environment = next(
            diagnostic
            for diagnostic in diagnostics
            if diagnostic["kind"] == "verification_environment_failure"
        )
        self.assertEqual(environment["missing_module"], "asgiref")

    def test_collect_agent_diagnostics_ignores_protocol_feedback_text_without_raw_payload(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "The previous attempt mixed tool action payloads with a final/summary "
                "payload in the same assistant response."
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )

        self.assertEqual(diagnostics, [])

    def test_tool_output_truncation_feedback_avoids_missing_result_interpretation(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py",
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "tool_output_truncated",
                "tool_name": "read_file",
                "output_name": "file content",
                "path": "src/large.py",
                "requested_range": "full file",
                "original_lines": 1200,
                "returned_lines": 420,
                "original_chars": 90000,
                "returned_chars": 32000,
            }
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("partial result, not that the result was missing", feedback)
        self.assertIn("returned 420/1200 lines", feedback)
        self.assertIn("Path: src/large.py (full file).", feedback)
        self.assertIn("do not abandon editing because the transcript was truncated", feedback)
        self.assertIn("smaller read_file ranges", feedback)
        self.assertIn("use `grep` to locate the exact symbol", feedback)
        self.assertIn("first produce a minimal non-empty diff in every required file", feedback)

    def test_retry_reason_prefers_tool_output_truncation(self) -> None:
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="",
            patch_acceptance_errors=[
                "missing_required_changed_files: src/required.py",
            ],
            agent_diagnostics=[
                {
                    "kind": "tool_output_truncated",
                    "tool_name": "shell",
                    "output_name": "stdout",
                    "original_chars": 90000,
                    "returned_chars": 36000,
                }
            ],
        )

        self.assertIn("oversized tool output", reason)
        self.assertIn("targeted reads/searches", reason)
        self.assertNotIn("failed wrapper patch-acceptance checks", reason)

    def test_retry_reason_prefers_shell_write_intent_without_effect(self) -> None:
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="",
            patch_acceptance_errors=[
                "missing_required_changed_files: src/required.py",
            ],
            agent_diagnostics=[
                {
                    "kind": "shell_write_intent_without_effect",
                    "command_excerpt": "python -c \"Path('src/required.py').write_text(text)\"",
                }
            ],
        )

        self.assertIn("appeared to edit repository files", reason)
        self.assertIn("observed no content changes", reason)
        self.assertNotIn("failed wrapper patch-acceptance checks", reason)

    def test_model_transport_retry_reason_is_not_patch_acceptance_generic(self) -> None:
        reason = _build_retry_reason(
            stdout="",
            stderr=(
                'Task failed:\nModel network request failed for provider "auto-code" '
                'model "gpt-5.4" at https://gateway.example.test: fetch failed'
            ),
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="",
            patch_acceptance_errors=[
                "missing_required_changed_files: src/required.py",
            ],
        )

        self.assertIn("model transport error", reason)
        self.assertIn("fetch failed", reason)
        self.assertNotIn("failed wrapper patch-acceptance checks", reason)

    def test_model_transport_summary_does_not_echo_raw_tool_json(self) -> None:
        summary = _summarize_model_transport_error(
            stdout="",
            stderr=(
                '{"type":"tool","tool":"read_file","args":{"path":"README.md"}} '
                'Model network request failed for provider "auto-code" model "gpt-5.4": fetch failed'
            ),
        )

        self.assertIn("Model network request failed", summary)
        self.assertIn("fetch failed", summary)
        self.assertNotIn('"type":"tool"', summary)
        self.assertNotIn("read_file", summary)

    def test_model_transport_detection_ignores_tool_timeout_args(self) -> None:
        flags = _collect_attempt_flags(
            stdout=(
                "[assistant raw]\n"
                '{"type":"tool","tool":"shell","args":{"command":"pytest","timeoutMs":120000}}'
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
        )

        self.assertNotIn("network_error", flags)
        self.assertNotIn("model_transport_error", flags)

    def test_model_transport_detection_ignores_retry_feedback_echo(self) -> None:
        flags = _collect_attempt_flags(
            stdout=(
                "Wrapper retry feedback:\n"
                'Model transport error: Model network request failed for provider "auto-code": timeout.\n'
                "The previous attempt produced no usable repository diff."
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
        )

        self.assertNotIn("network_error", flags)
        self.assertNotIn("model_transport_error", flags)

    def test_model_transport_detection_accepts_task_status_stdout(self) -> None:
        flags = _collect_attempt_flags(
            stdout="[task]\nfailed | Model returned empty content after 2 response attempts.",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
        )

        self.assertIn("network_error", flags)
        self.assertIn("model_transport_error", flags)
        self.assertIn("provider_empty_content", flags)

    def test_provider_transport_flags_classify_sanitized_adapter_diagnostic(self) -> None:
        diagnostic = json.dumps({
            "requestMode": "non-stream",
            "requestProvider": "openai",
            "httpStatus": 502,
            "contentType": "application/json",
            "isSse": False,
            "providerError": {
                "type": "api_error",
                "code": "api_error",
                "message": "Upstream stream ended without a terminal response event",
            },
        })
        flags = _collect_attempt_flags(
            stdout="",
            stderr=(
                'Task failed:\nModel request failed for provider "auto-code" model '
                f'"gpt-5.4" at https://gateway.example.test: 502 response_body=provider_error_payload '
                f"PROVIDER_TRANSPORT_DIAGNOSTIC {diagnostic}"
            ),
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
        )

        self.assertIn("model_transport_error", flags)
        self.assertIn("provider_http_5xx", flags)
        self.assertIn("provider_upstream_api_error", flags)

    def test_provider_transport_flags_classify_empty_content_diagnostic(self) -> None:
        diagnostic = json.dumps({
            "requestMode": "stream",
            "requestProvider": "openai",
            "httpStatus": 200,
            "contentType": "text/event-stream",
            "isSse": True,
            "emptyContentAttemptIndex": 1,
        })
        flags = _collect_attempt_flags(
            stdout=(
                "[task]\nfailed | Model returned empty content after 2 response attempts. "
                f"PROVIDER_TRANSPORT_DIAGNOSTIC {diagnostic}"
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
        )

        self.assertIn("network_error", flags)
        self.assertIn("model_transport_error", flags)
        self.assertIn("provider_empty_content", flags)

    def test_provider_transport_flags_classify_fetch_and_timeout(self) -> None:
        flags = _collect_attempt_flags(
            stdout="",
            stderr=(
                'Task failed:\nModel network request failed for provider "auto-code" '
                'model "gpt-5.4" at https://gateway.example.test: fetch failed; '
                "The operation was aborted due to timeout"
            ),
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
        )

        self.assertIn("network_error", flags)
        self.assertIn("model_transport_error", flags)
        self.assertIn("provider_fetch_error", flags)
        self.assertIn("provider_timeout", flags)

    def test_failed_summary_syntax_evidence_becomes_patch_acceptance_error(self) -> None:
        summary = (
            "Single-agent run failed.\n"
            "Wrapper retry feedback:\n"
            "The previous attempt produced a patch that failed wrapper patch-acceptance checks.\n"
            "Python syntax validation failed for: django/utils/http.py:186:invalid syntax | "
            "context: L183:else: || >>L186:else: || L189:day = int(m.group('day')).\n"
            "Before producing the next patch, inspect the exact reported file and line."
        )

        errors = _extract_failed_summary_patch_acceptance_errors(summary)
        outcome = _make_attempt(1, patch_text="")
        outcome.patch_acceptance_errors = errors

        feedback = _build_retry_feedback(outcome)

        self.assertEqual(len(errors), 1)
        self.assertEqual(
            errors[0],
            "python_syntax_error: django/utils/http.py:186:invalid syntax | "
            "context: L183:else: || >>L186:else: || L189:day = int(m.group('day'))",
        )
        self.assertIn("Python syntax validation failed for", feedback)
        self.assertIn("python -m py_compile", feedback)
        self.assertIn("django/utils/http.py", feedback)

    def test_transport_retry_feedback_preserves_latest_useful_diagnostics(self) -> None:
        useful = _make_attempt(1, patch_text="")
        useful.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py",
        ]
        useful.agent_diagnostics = [
            {
                "kind": "serial_tool_batch_truncated",
                "executed_count": 2,
                "total_count": 3,
                "reason": "productive step budget reached",
                "remaining_tools": ["grep"],
            }
        ]
        useful.diagnostic_flags = [
            "serial_tool_batch_truncated",
            "serial_tool_batch_truncated_by_step_budget",
            "patch_missing_required_files",
            "patch_rejected",
        ]
        transport = _make_attempt(2, patch_text="")
        transport.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr="Model network request failed for provider auto-code model gpt-5.4: fetch failed",
        )
        transport.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py",
        ]
        transport.diagnostic_flags = [
            "network_error",
            "model_transport_error",
            "patch_missing_required_files",
            "patch_rejected",
        ]

        feedback = _build_retry_feedback_for_attempts([useful, transport])
        reason = _build_retry_reason_for_attempts([useful, transport])

        self.assertTrue(_is_model_transport_only_failure(transport))
        self.assertIn("model request hit a transport error", feedback)
        self.assertIn("attempt 1", feedback)
        self.assertIn("executed 2/3", feedback)
        self.assertIn("productive step budget reached", feedback)
        self.assertIn("preserving retry context from attempt 1", reason)

    def test_transport_retry_feedback_materializes_partial_read_context(self) -> None:
        transport = _make_attempt(1, patch_text="")
        transport.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr="Model network request failed for provider auto-code model gpt-5.4: fetch failed",
        )
        transport.agent_diagnostics = [
            {
                "kind": "multi_entry_api_closure_gap",
                "observed_status": "no_multi_form_read_evidence",
            }
        ]
        transport.session_summary.raw_events = [
            {
                "role": "assistant",
                "content": (
                    '{"type":"tool","tool":"read_file",'
                    '"args":{"path":"src/foo.py","symbol":"Widget.fix"}}'
                ),
            },
            {
                "role": "tool",
                "toolCall": {
                    "toolName": "read_file",
                    "args": {
                        "path": "src/foo.py",
                        "symbol": "Widget.fix",
                    },
                },
                "toolResultOk": True,
                "content": (
                    "Tool read_file\n"
                    "Result:\n"
                    "FILE /repo/src/foo.py\n"
                    "10: def fix(self, value):\n"
                    "11:     return self.convert(value)\n"
                ),
            },
        ]

        feedback = _build_retry_feedback_for_attempts([transport])

        self.assertFalse(_is_model_transport_only_failure(transport))
        self.assertIn("model request hit a transport error", feedback)
        self.assertIn("Materialized repository context already read", feedback)
        self.assertIn("read_file src/foo.py::Widget.fix", feedback)
        self.assertIn("def fix(self, value):", feedback)
        self.assertIn("smallest auditable edit", feedback)

    def test_round_trip_contract_observability_feedback_is_non_blocking(self) -> None:
        outcome = _make_attempt(1, patch_text="")
        outcome.agent_diagnostics = [
            {
                "kind": "round_trip_contract_observability_gap",
                "observed_status": "single_path_only",
                "format": "ascii.rst",
                "option_name": "header_rows",
                "option_values": ["name", "unit", "dtype"],
                "expected_symbols": ["RST.__init__", "RST.write"],
                "observed_symbols": ["RST.__init__"],
            }
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("round-trip contract for `ascii.rst`", feedback)
        self.assertIn("only one of the expected parse/emit live paths", feedback)
        self.assertIn("Expected live symbols: RST.__init__, RST.write.", feedback)
        self.assertIn("Observed live symbols: RST.__init__.", feedback)
        self.assertIn("do not block progress solely on this observability gap", feedback)

    def test_no_patch_retry_preserves_prior_patch_acceptance_context(self) -> None:
        syntax_failure = _make_attempt(
            1,
            patch_text="\n".join([
                "diff --git a/src/foo.py b/src/foo.py",
                "--- a/src/foo.py",
                "+++ b/src/foo.py",
                "@@ -10,7 +10,7 @@ def helper():",
                "-    \"\"\"",
                "+    return 1",
            ]),
        )
        syntax_failure.patch_changed_files = ["src/foo.py"]
        syntax_failure.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:30:unterminated triple-quoted string literal "
            "(detected at line 40) | context: >>L30:\"\"\"",
        ]
        no_patch = _make_attempt(2, patch_text="", task_status="failed")
        no_patch.agent_diagnostics = [
            {
                "kind": "verification_environment_failure",
                "missing_module": "hypothesis",
                "failure_excerpt": "ModuleNotFoundError: No module named 'hypothesis'",
            }
        ]
        no_patch.diagnostic_flags = [
            "verification_environment_failed",
        ]

        feedback = _build_retry_feedback_for_attempts([syntax_failure, no_patch])
        reason = _build_retry_reason_for_attempts([syntax_failure, no_patch])

        self.assertIn("preserving wrapper rejection feedback from attempt 1", feedback)
        self.assertIn("docstring delimiter lines", feedback)
        self.assertIn("restore the original docstring", feedback)
        self.assertNotIn("hypothesis", feedback)
        self.assertIn("preserving wrapper rejection context from attempt 1", reason)

    def test_no_patch_retry_materializes_latest_attempt_symbol_read_context(self) -> None:
        syntax_failure = _make_attempt(
            1,
            patch_text="\n".join([
                "diff --git a/src/foo.py b/src/foo.py",
                "--- a/src/foo.py",
                "+++ b/src/foo.py",
                "@@ -10,7 +10,7 @@ def helper():",
                '-    """',
                "+    return 1",
            ]),
        )
        syntax_failure.patch_changed_files = ["src/foo.py"]
        syntax_failure.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:30:unterminated triple-quoted string literal "
            "(detected at line 40) | context: >>L30:\"\"\"",
        ]
        no_patch = _make_attempt(2, patch_text="", task_status="failed")
        no_patch.agent_diagnostics = [
            {
                "kind": "verification_environment_failure",
                "missing_module": "hypothesis",
                "failure_excerpt": "ModuleNotFoundError: No module named 'hypothesis'",
            }
        ]
        no_patch.session_summary.raw_events = [
            {
                "role": "tool",
                "toolCall": {
                    "toolName": "read_file",
                    "args": {
                        "path": "src/foo.py",
                        "symbol": "Foo.convert",
                    },
                },
                "toolResultOk": True,
                "content": (
                    "Tool read_file\n"
                    "Result:\n"
                    "FILE src/foo.py\n"
                    "SYMBOL Foo.convert | kind=function | lines=10-12\n"
                    "10: def convert(self, value):\n"
                    "11:     result = normalize(value)\n"
                    "12:     return result\n"
                ),
            },
        ]

        feedback = _build_retry_feedback_for_attempts([syntax_failure, no_patch])

        self.assertIn("preserving wrapper rejection feedback from attempt 1", feedback)
        self.assertIn(
            "Materialized repository context already read before the previous attempt ended:",
            feedback,
        )
        self.assertIn("read_file src/foo.py::Foo.convert", feedback)
        self.assertIn("def convert(self, value):", feedback)

    def test_transport_after_no_patch_preserves_prior_patch_acceptance_context(self) -> None:
        syntax_failure = _make_attempt(
            1,
            patch_text="\n".join([
                "diff --git a/src/foo.py b/src/foo.py",
                "--- a/src/foo.py",
                "+++ b/src/foo.py",
                "@@ -20,8 +20,8 @@ def helper():",
                "-    \"\"\"",
                "+    return 1",
            ]),
        )
        syntax_failure.patch_changed_files = ["src/foo.py"]
        syntax_failure.patch_acceptance_errors = [
            "python_syntax_error: src/foo.py:30:unterminated triple-quoted string literal "
            "(detected at line 40) | context: >>L30:\"\"\"",
        ]
        no_patch = _make_attempt(2, patch_text="", task_status="failed")
        no_patch.agent_diagnostics = [
            {
                "kind": "verification_environment_failure",
                "missing_module": "hypothesis",
                "failure_excerpt": "ModuleNotFoundError: No module named 'hypothesis'",
            }
        ]
        transport = _make_attempt(3, patch_text="")
        transport.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr="Model network request failed for provider auto-code model gpt-5.4: fetch failed",
        )
        transport.diagnostic_flags = [
            "network_error",
            "model_transport_error",
        ]

        feedback = _build_retry_feedback_for_attempts([syntax_failure, no_patch, transport])
        reason = _build_retry_reason_for_attempts([syntax_failure, no_patch, transport])

        self.assertIn("model request hit a transport error", feedback)
        self.assertIn("attempt 1", feedback)
        self.assertIn("docstring delimiter lines", feedback)
        self.assertNotIn("hypothesis", feedback)
        self.assertIn("preserving retry context from attempt 1", reason)

    def test_batch_step_budget_truncation_feedback_is_actionable(self) -> None:
        outcome = _make_attempt(1, patch_text="diff --git a/src/only.py b/src/only.py\n+patched\n")
        outcome.patch_acceptance_errors = [
            "missing_required_changed_files: src/required.py",
        ]
        outcome.patch_changed_files = ["src/only.py"]
        outcome.agent_diagnostics = [
            {
                "kind": "serial_tool_batch_truncated",
                "executed_count": 2,
                "total_count": 9,
                "reason": "productive step budget reached",
                "executed_tools": ["read_file", "grep"],
                "remaining_tools": ["replace_range", "shell"],
            }
        ]
        outcome.diagnostic_flags = [
            "step_limit",
            "serial_tool_batch_truncated",
            "serial_tool_batch_truncated_by_step_budget",
            "patch_missing_required_files",
            "patch_rejected",
        ]

        feedback = _build_retry_feedback(outcome)

        self.assertIn("serial tool batch", feedback)
        self.assertIn("executed 2/9", feedback)
        self.assertIn("productive step budget reached", feedback)
        self.assertIn("Unexecuted tool kinds included: replace_range, shell.", feedback)
        self.assertIn("executed prefix was dominated by read/search/output tools", feedback)
        self.assertIn("complete the required-file edits earlier", feedback)

    def test_retry_reason_prefers_batch_step_budget_truncation(self) -> None:
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="diff --git a/src/only.py b/src/only.py\n+patched\n",
            patch_acceptance_errors=[
                "missing_required_changed_files: src/required.py",
            ],
            agent_diagnostics=[
                {
                    "kind": "serial_tool_batch_truncated",
                    "executed_count": 2,
                    "total_count": 9,
                    "reason": "productive step budget reached",
                }
            ],
        )

        self.assertIn("serial tool batch", reason)
        self.assertIn("productive step budget", reason)

    def test_retry_reason_prefers_item_limit_batch_truncation(self) -> None:
        reason = _build_retry_reason(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_text="diff --git a/src/only.py b/src/only.py\n+patched\n",
            patch_acceptance_errors=[
                "missing_required_changed_files: src/required.py",
            ],
            agent_diagnostics=[
                {
                    "kind": "serial_tool_batch_truncated",
                    "executed_count": 3,
                    "total_count": 4,
                    "reason": "serial batch item limit reached",
                }
            ],
        )

        self.assertIn("per-turn batch item cap", reason)
        self.assertIn("at most three calls", reason)
        self.assertNotIn("failed wrapper patch-acceptance checks", reason)

    def test_collect_agent_diagnostics_extracts_batch_json_and_windows_heredoc(self) -> None:
        session = SessionSummary(
            session_path=None,
            task_status="failed",
            final_verdict_status=None,
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "content": (
                        "Tool batch\n"
                        "DIAGNOSTIC_JSON: "
                        '{"kind":"serial_tool_batch_truncated","executed_count":2,'
                        '"total_count":9,"reason":"productive step budget reached",'
                        '"remaining_tools":["replace_range"]}'
                    ),
                    "diagnostics": [
                        {
                            "kind": "serial_tool_batch_truncated",
                            "executed_count": 2,
                            "total_count": 9,
                            "reason": "productive step budget reached",
                            "remaining_tools": ["replace_range"],
                        }
                    ],
                }
            ],
        )

        diagnostics = _collect_agent_diagnostics(
            stdout="COMMAND:\npython - <<'PY'\nSTDERR:\n<< was unexpected at this time.",
            stderr="",
            session_summary=session,
        )

        self.assertIn(
            {
                "kind": "serial_tool_batch_truncated",
                "executed_count": 2,
                "total_count": 9,
                "reason": "productive step budget reached",
                "executed_tools": [],
                "remaining_tools": ["replace_range"],
            },
            diagnostics,
        )
        self.assertTrue(any(
            diagnostic.get("kind") == "windows_shell_heredoc_unsupported"
            for diagnostic in diagnostics
        ))

    def test_collect_agent_diagnostics_normalizes_shell_write_intent_without_effect(self) -> None:
        session = SessionSummary(
            session_path=None,
            task_status="failed",
            final_verdict_status=None,
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "content": (
                        "Tool shell\n"
                        "DIAGNOSTIC_JSON: "
                        '{"kind":"shell_write_intent_without_effect",'
                        '"message":"no content changes",'
                        '"command_excerpt":"python -c write_text",'
                        '"write_intent_signals":["python_path_write_text"],'
                        '"observed_paths":[]}'
                    ),
                    "diagnostics": [
                        {
                            "kind": "shell_write_intent_without_effect",
                            "message": "no content changes",
                            "command_excerpt": "python -c write_text",
                            "write_intent_signals": ["python_path_write_text"],
                            "observed_paths": [],
                        }
                    ],
                }
            ],
        )

        diagnostics = _collect_agent_diagnostics(
            stdout="",
            stderr="",
            session_summary=session,
        )

        self.assertEqual(diagnostics, [
            {
                "kind": "shell_write_intent_without_effect",
                "message": "no content changes",
                "command_excerpt": "python -c write_text",
                "write_intent_signals": ["python_path_write_text"],
                "observed_paths": [],
                "invariant": "",
            }
        ])

    def test_collect_agent_diagnostics_normalizes_tool_output_truncation(self) -> None:
        session = SessionSummary(
            session_path=None,
            task_status="failed",
            final_verdict_status=None,
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "content": (
                        "Tool read_file\n"
                        "DIAGNOSTIC_JSON: "
                        '{"kind":"tool_output_truncated","tool_name":"read_file",'
                        '"output_name":"file content","path":"src/large.py",'
                        '"requested_range":"full file","original_lines":1200,'
                        '"returned_lines":420,"original_chars":90000,'
                        '"returned_chars":32000}'
                    ),
                }
            ],
        )

        diagnostics = _collect_agent_diagnostics(
            stdout="",
            stderr="",
            session_summary=session,
        )

        self.assertEqual(diagnostics, [
            {
                "kind": "tool_output_truncated",
                "tool_name": "read_file",
                "output_name": "file content",
                "path": "src/large.py",
                "command_excerpt": "",
                "requested_range": "full file",
                "original_chars": 90000,
                "returned_chars": 32000,
                "original_lines": 1200,
                "returned_lines": 420,
                "limit_chars": None,
                "limit_lines": None,
                "message": "",
                "invariant": "",
            }
        ])

    def test_collect_agent_diagnostics_extracts_legacy_only_batch_truncation(self) -> None:
        diagnostics = _collect_agent_diagnostics(
            stdout=(
                "Tool batch\n"
                "Executed 3 of 4 requested tool calls.\n"
                "Reason: serial batch item limit reached.\n"
            ),
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
        )

        self.assertEqual(diagnostics, [
            {
                "kind": "serial_tool_batch_truncated",
                "executed_count": 3,
                "total_count": 4,
                "reason": "serial batch item limit reached",
                "executed_tools": [],
                "remaining_tools": [],
            }
        ])

    def test_collect_agent_diagnostics_dedupes_real_batch_content_semantically(self) -> None:
        content = (
            "Tool batch\n"
            "Executed 2 of 9 requested tool calls.\n"
            "Reason: productive step budget reached.\n"
            "Remaining tools: replace_range, shell.\n"
            "DIAGNOSTIC_JSON: "
            '{"kind":"serial_tool_batch_truncated","executed_count":2,'
            '"total_count":9,"reason":"productive step budget reached",'
            '"executed_tools":["replace_range","replace_range"],'
            '"remaining_tools":["replace_range","shell"]}'
        )
        session = SessionSummary(
            session_path=None,
            task_status="failed",
            final_verdict_status=None,
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "content": content,
                    "diagnostics": [
                        {
                            "kind": "serial_tool_batch_truncated",
                            "executed_count": 2,
                            "total_count": 9,
                            "reason": "productive step budget reached",
                            "executed_tools": ["replace_range", "replace_range"],
                            "remaining_tools": ["replace_range", "shell"],
                        }
                    ],
                }
            ],
        )

        diagnostics = _collect_agent_diagnostics(
            stdout=content,
            stderr="",
            session_summary=session,
        )

        batch_diagnostics = [
            diagnostic for diagnostic in diagnostics
            if diagnostic.get("kind") == "serial_tool_batch_truncated"
        ]
        self.assertEqual(batch_diagnostics, [
            {
                "kind": "serial_tool_batch_truncated",
                "executed_count": 2,
                "total_count": 9,
                "reason": "productive step budget reached",
                "executed_tools": ["replace_range", "replace_range"],
                "remaining_tools": ["replace_range", "shell"],
            }
        ])

    def test_collect_attempt_flags_includes_agent_diagnostic_flags(self) -> None:
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=[
                {
                    "kind": "serial_tool_batch_truncated",
                    "reason": "productive step budget reached",
                },
                {
                    "kind": "windows_shell_heredoc_unsupported",
                },
            ],
        )

        self.assertIn("serial_tool_batch_truncated", flags)
        self.assertIn("serial_tool_batch_truncated_by_step_budget", flags)
        self.assertIn("windows_shell_heredoc_unsupported", flags)

    def test_collect_attempt_flags_includes_shell_write_intent_without_effect(self) -> None:
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=[
                {
                    "kind": "shell_write_intent_without_effect",
                },
            ],
        )

        self.assertIn("shell_write_intent_without_effect", flags)

    def test_collect_attempt_flags_includes_tool_output_truncation(self) -> None:
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=[
                {
                    "kind": "tool_output_truncated",
                    "tool_name": "read_file",
                },
            ],
        )

        self.assertIn("tool_output_truncated", flags)
        self.assertIn("read_file_output_truncated", flags)

    def test_collect_attempt_flags_includes_model_transport_error(self) -> None:
        flags = _collect_attempt_flags(
            stdout="",
            stderr='Model network request failed for provider "auto-code": fetch failed',
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=[],
        )

        self.assertIn("network_error", flags)
        self.assertIn("model_transport_error", flags)

    def test_model_transport_detection_uses_persisted_failure_telemetry(self) -> None:
        outcome = _make_attempt(1)
        outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr="Task failed:\nModel request failed for provider auto-code: upstream 500\n",
        )
        outcome.session_summary.raw_task_run = {
            "failureTelemetry": {"model_transport_error": True}
        }
        flags = _collect_attempt_flags(
            stdout=outcome.process.stdout,
            stderr=outcome.process.stderr,
            session_summary=outcome.session_summary,
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=[],
        )

        self.assertTrue(_is_model_transport_failure(outcome))
        self.assertTrue(_is_model_transport_only_failure(outcome))
        self.assertIn("model_transport_error", flags)

    def test_transport_failure_with_successful_read_is_not_transport_only(self) -> None:
        outcome = _make_attempt(1)
        outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr='Task failed:\nModel network request failed for provider "auto-code": timeout\n',
        )
        outcome.session_summary.raw_events = [
            {
                "role": "tool",
                "toolResultOk": True,
                "toolCall": {
                    "toolName": "read_file",
                    "args": {"path": "src/foo.py", "symbol": "Foo.convert"},
                },
                "content": (
                    "Tool read_file\n"
                    "Result:\n"
                    "FILE src/foo.py\n"
                    "SYMBOL Foo.convert\n"
                    "class Foo:\n"
                    "    def convert(self, value):\n"
                    "        return value\n"
                ),
            }
        ]

        feedback = _build_retry_feedback_for_attempts([outcome])

        self.assertTrue(_is_model_transport_failure(outcome))
        self.assertFalse(_is_model_transport_only_failure(outcome))
        self.assertIn("Materialized repository context already read", feedback)
        self.assertIn("read_file src/foo.py::Foo.convert", feedback)

    def test_recovery_request_transport_failure_after_final_gate_is_transport_only(self) -> None:
        outcome = _make_attempt(1)
        outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr=(
                'Task failed:\nModel network request failed for provider "auto-code" '
                "model \"gpt-5.4\": The operation was aborted due to timeout\n"
            ),
        )
        outcome.session_summary.raw_events = [
            {
                "role": "tool",
                "toolResultOk": True,
                "toolCall": {
                    "toolName": "read_file",
                    "args": {"path": "src/foo.py", "symbol": "Foo.convert"},
                },
                "content": "Tool read_file\nResult:\nclass Foo:\n    pass\n",
            },
            {
                "role": "tool",
                "toolResultOk": False,
                "content": (
                    "Tool final_write_evidence_gate\n"
                    "DIAGNOSTIC_JSON: "
                    '{"kind":"final_without_write_tool_evidence",'
                    '"action":"recover_before_final",'
                    '"trigger":"abandoned_change_after_post_inspection"}'
                ),
                "diagnostics": [
                    {
                        "kind": "final_without_write_tool_evidence",
                        "action": "recover_before_final",
                        "trigger": "abandoned_change_after_post_inspection",
                    }
                ],
            },
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "final_without_write_tool_evidence",
                "action": "recover_before_final",
                "trigger": "abandoned_change_after_post_inspection",
            }
        ]

        self.assertTrue(_is_model_transport_failure(outcome))
        self.assertTrue(_has_recovery_request_transport_failure(outcome))
        self.assertTrue(_is_model_transport_only_failure(outcome))

    def test_recovery_request_transport_failure_after_post_inspection_gate_is_transport_only(self) -> None:
        outcome = _make_attempt(1)
        outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr=(
                'Task failed:\nModel network request failed for provider "auto-code" '
                'model "gpt-5.4": fetch failed\n'
            ),
        )
        outcome.session_summary.raw_events = [
            {
                "role": "tool",
                "toolResultOk": True,
                "toolCall": {
                    "toolName": "read_file",
                    "args": {"path": "src/foo.py", "symbol": "Foo.convert"},
                },
                "content": "Tool read_file\nResult:\nclass Foo:\n    pass\n",
            },
            {
                "role": "tool",
                "toolResultOk": False,
                "content": (
                    "Tool post_inspection_edit_decision_gate\n"
                    "DIAGNOSTIC_JSON: "
                    '{"kind":"post_inspection_edit_decision_gate",'
                    '"action":"block_repeated_read_after_implementation_and_test_read",'
                    '"blockedTool":"read_file"}'
                ),
                "diagnostics": [
                    {
                        "kind": "post_inspection_edit_decision_gate",
                        "action": "block_repeated_read_after_implementation_and_test_read",
                        "blockedTool": "read_file",
                    }
                ],
            },
        ]
        outcome.agent_diagnostics = [
            {
                "kind": "post_inspection_edit_decision_gate",
                "action": "block_repeated_read_after_implementation_and_test_read",
                "blockedTool": "read_file",
            }
        ]

        self.assertTrue(_is_model_transport_failure(outcome))
        self.assertTrue(_has_recovery_request_transport_failure(outcome))
        self.assertTrue(_is_model_transport_only_failure(outcome))

    def test_recovery_request_transport_trace_null_prevents_stale_gate_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            trace_path = Path(temp_dir) / "attempt1-agent-trace.jsonl"
            trace_path.write_text(
                "\n".join([
                    json.dumps({
                        "kind": "model_request",
                        "turnIndex": 1,
                        "recoveryRequestAfterGate": None,
                    }),
                    json.dumps({
                        "kind": "model_complete_error",
                        "turnIndex": 1,
                        "error": {"message": "fetch failed"},
                    }),
                ]),
                encoding="utf-8",
            )
            summary = SessionSummary(
                session_path=None,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
                raw_task_run=None,
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": False,
                        "diagnostics": [
                            {
                                "kind": "final_without_write_tool_evidence",
                                "action": "recover_before_final",
                            }
                        ],
                    }
                ],
            )

            diagnostic = _build_recovery_request_transport_diagnostic(
                stdout="",
                stderr='Task failed:\nModel network request failed for provider "auto-code": fetch failed\n',
                session_summary=summary,
                agent_trace_path=trace_path,
                agent_diagnostics=[],
            )

        self.assertIsNone(diagnostic)

    def test_transport_failure_with_no_layout_read_evidence_stays_transport_only(self) -> None:
        outcome = _make_attempt(1)
        outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr="Task failed:\nModel request failed for provider auto-code: upstream 502\n",
        )
        outcome.session_summary.raw_task_run = {
            "failureTelemetry": {"model_transport_error": True}
        }
        outcome.agent_diagnostics = [
            {
                "kind": "layout_semantic_closure_gap",
                "observed_status": "no_layout_read_evidence",
                "read_file_paths": [],
                "distinct_read_targets": [],
                "python_symbol_reads": [],
                "cross_target_read_observed": False,
            }
        ]

        self.assertTrue(_is_model_transport_failure(outcome))
        self.assertTrue(_is_model_transport_only_failure(outcome))

    def test_transport_failure_with_only_round_trip_gap_stays_transport_only(self) -> None:
        outcome = _make_attempt(1)
        outcome.process = subprocess.CompletedProcess(
            args=["auto-code", "run"],
            returncode=1,
            stdout="",
            stderr="Task failed:\nModel request failed for provider auto-code: upstream 502\n",
        )
        outcome.session_summary.raw_task_run = {
            "failureTelemetry": {"model_transport_error": True}
        }
        outcome.agent_diagnostics = [
            {
                "kind": "round_trip_contract_observability_gap",
                "observed_status": "no_symbol_read_evidence",
                "observed_symbols": [],
            }
        ]

        self.assertTrue(_is_model_transport_failure(outcome))
        self.assertTrue(_is_model_transport_only_failure(outcome))

    def test_collect_attempt_flags_includes_item_limit_flag(self) -> None:
        flags = _collect_attempt_flags(
            stdout="",
            stderr="",
            session_summary=SessionSummary(None, "failed", None, None, [], None),
            patch_acceptance_errors=[],
            pre_submit_verification_results=[],
            agent_diagnostics=[
                {
                    "kind": "serial_tool_batch_truncated",
                    "reason": "serial batch item limit reached",
                },
            ],
        )

        self.assertIn("serial_tool_batch_truncated", flags)
        self.assertIn("serial_tool_batch_truncated_by_item_limit", flags)


class PreSubmitVerificationCommandTests(unittest.TestCase):
    def _make_image_warmup_context(self) -> PreSubmitInstanceImageWarmupContext:
        return PreSubmitInstanceImageWarmupContext(
            instance_id="repo__issue",
            wsl_distro="Ubuntu-24.04",
            dataset_name="SWE-bench/SWE-bench_Lite",
            dataset_split="test",
            image_namespace=None,
            instance_image_tag="latest",
            env_image_tag="latest",
            enabled=True,
        )

    def test_reuses_cached_external_environment_failure_for_same_command(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            output_dir = temp_root / "output"
            output_dir.mkdir()
            cache: dict[str, dict[str, object]] = {}
            command = (
                'wsl -d Ubuntu-24.04 sh -lc "docker image inspect '
                'sweb.eval.x86_64.repo__issue:latest >/dev/null 2>&1 || '
                "(echo 'No such image: sweb.eval.x86_64.repo__issue:latest' >&2; exit 127); "
                'docker run --rm image /bin/bash -lc \\"python -m pytest -xvs tests/test_target.py\\""'
            )
            process = subprocess.CompletedProcess(
                args=[command],
                returncode=127,
                stdout="",
                stderr=(
                    "No such image: sweb.eval.x86_64.repo__issue:latest\n"
                    "docker: Error response from daemon: pull access denied.\n"
                ),
            )

            with patch("subprocess.run", return_value=process) as run_mock:
                first_results = _run_pre_submit_verification_commands(
                    repo_path=temp_root,
                    commands=[command],
                    output_dir=output_dir,
                    attempt_label="attempt1",
                    environment_failure_cache=cache,
                )

            self.assertEqual(run_mock.call_count, 1)
            self.assertEqual(first_results[0]["failure_kind"], "environment")
            self.assertEqual(
                first_results[0]["environment_failure_kind"],
                "docker_image_missing",
            )
            self.assertFalse(first_results[0].get("reused_environment_failure", False))
            self.assertIn(command, cache)
            self.assertTrue(Path(first_results[0]["stderr_path"]).exists())
            self.assertIn("failure_summary", first_results[0])

            with patch(
                "subprocess.run",
                side_effect=AssertionError("cached environment failure should skip rerun"),
            ):
                second_results = _run_pre_submit_verification_commands(
                    repo_path=temp_root,
                    commands=[command],
                    output_dir=output_dir,
                    attempt_label="attempt2",
                    environment_failure_cache=cache,
                )

            self.assertEqual(second_results[0]["failure_kind"], "environment")
            self.assertEqual(
                second_results[0]["environment_failure_kind"],
                "docker_image_missing",
            )
            self.assertTrue(second_results[0]["reused_environment_failure"])
            self.assertTrue(Path(second_results[0]["stderr_path"]).exists())
            self.assertEqual(
                second_results[0].get("failure_summary"),
                first_results[0].get("failure_summary"),
            )

    def test_does_not_cache_docker_daemon_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            output_dir = temp_root / "output"
            output_dir.mkdir()
            cache: dict[str, dict[str, object]] = {}
            command = (
                'wsl -d Ubuntu-24.04 sh -lc "docker run --rm image '
                '/bin/bash -lc \\"python -m pytest -xvs tests/test_target.py\\""'
            )
            process = subprocess.CompletedProcess(
                args=[command],
                returncode=125,
                stdout="",
                stderr="Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n",
            )

            with patch("subprocess.run", side_effect=[process, process]) as run_mock:
                first_results = _run_pre_submit_verification_commands(
                    repo_path=temp_root,
                    commands=[command],
                    output_dir=output_dir,
                    attempt_label="attempt1",
                    environment_failure_cache=cache,
                )
                second_results = _run_pre_submit_verification_commands(
                    repo_path=temp_root,
                    commands=[command],
                    output_dir=output_dir,
                    attempt_label="attempt2",
                    environment_failure_cache=cache,
                )

            self.assertEqual(run_mock.call_count, 2)
            self.assertEqual(
                first_results[0]["environment_failure_kind"],
                "docker_daemon_unavailable",
            )
            self.assertEqual(
                second_results[0]["environment_failure_kind"],
                "docker_daemon_unavailable",
            )
            self.assertFalse(first_results[0].get("reused_environment_failure", False))
            self.assertFalse(second_results[0].get("reused_environment_failure", False))
            self.assertNotIn(command, cache)

    def test_warms_missing_instance_image_and_reruns_command(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            output_dir = temp_root / "output"
            output_dir.mkdir()
            cache: dict[str, dict[str, object]] = {}
            command = (
                'wsl -d Ubuntu-24.04 sh -lc "docker image inspect '
                'sweb.eval.x86_64.repo__issue:latest >/dev/null 2>&1 || '
                "(echo 'No such image: sweb.eval.x86_64.repo__issue:latest' >&2; exit 127); "
                'docker run --rm image /bin/bash -lc \\"python -m pytest -xvs tests/test_target.py\\""'
            )
            first_process = subprocess.CompletedProcess(
                args=[command],
                returncode=127,
                stdout="",
                stderr="No such image: sweb.eval.x86_64.repo__issue:latest\n",
            )
            second_process = subprocess.CompletedProcess(
                args=[command],
                returncode=0,
                stdout="1 passed\n",
                stderr="",
            )

            with (
                patch(
                    "subprocess.run",
                    side_effect=[first_process, second_process],
                ) as run_mock,
                patch(
                    "scripts.swebench_wrapper.run_instance._attempt_pre_submit_instance_image_warmup",
                    return_value={"ok": True},
                ) as warm_mock,
            ):
                results = _run_pre_submit_verification_commands(
                    repo_path=temp_root,
                    commands=[command],
                    output_dir=output_dir,
                    attempt_label="attempt1",
                    environment_failure_cache=cache,
                    instance_image_warmup_context=self._make_image_warmup_context(),
                )

            self.assertEqual(run_mock.call_count, 2)
            self.assertEqual(warm_mock.call_count, 1)
            self.assertEqual(results[0]["returncode"], 0)
            self.assertNotIn("failure_kind", results[0])
            self.assertTrue(results[0]["instance_image_warmup_attempted"])
            self.assertTrue(results[0]["instance_image_warmup_succeeded"])
            self.assertNotIn(command, cache)

    def test_preserves_environment_failure_when_image_warmup_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            output_dir = temp_root / "output"
            output_dir.mkdir()
            cache: dict[str, dict[str, object]] = {}
            command = (
                'wsl -d Ubuntu-24.04 sh -lc "docker image inspect '
                'sweb.eval.x86_64.repo__issue:latest >/dev/null 2>&1 || '
                "(echo 'No such image: sweb.eval.x86_64.repo__issue:latest' >&2; exit 127); "
                'docker run --rm image /bin/bash -lc \\"python -m pytest -xvs tests/test_target.py\\""'
            )
            process = subprocess.CompletedProcess(
                args=[command],
                returncode=127,
                stdout="",
                stderr="No such image: sweb.eval.x86_64.repo__issue:latest\n",
            )

            with (
                patch("subprocess.run", return_value=process) as run_mock,
                patch(
                    "scripts.swebench_wrapper.run_instance._attempt_pre_submit_instance_image_warmup",
                    return_value={"ok": False, "reason": "build_failed"},
                ) as warm_mock,
            ):
                results = _run_pre_submit_verification_commands(
                    repo_path=temp_root,
                    commands=[command],
                    output_dir=output_dir,
                    attempt_label="attempt1",
                    environment_failure_cache=cache,
                    instance_image_warmup_context=self._make_image_warmup_context(),
                )

            self.assertEqual(run_mock.call_count, 1)
            self.assertEqual(warm_mock.call_count, 1)
            self.assertEqual(results[0]["failure_kind"], "environment")
            self.assertEqual(
                results[0]["environment_failure_kind"],
                "docker_image_missing",
            )
            self.assertTrue(results[0]["instance_image_warmup_attempted"])
            self.assertFalse(results[0]["instance_image_warmup_succeeded"])
            self.assertNotIn(command, cache)


class ConfigTests(unittest.TestCase):
    def test_load_config_defaults_to_patch_acceptance_and_removed_def_retries(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            config_path = Path(temp_dir) / "config.json"
            config_path.write_text(
                json.dumps(
                    {
                        "auto_code_entry": "dist/index.js",
                        "model_name_or_path": "auto-code+test",
                    }
                ),
                encoding="utf-8",
            )

            config = load_config(config_path)

        self.assertTrue(config.reject_removed_python_definitions)
        self.assertTrue(config.retry_on_no_patch)
        self.assertTrue(config.retry_on_patch_acceptance_failure)
        self.assertTrue(config.auto_pre_submit_verification)
        self.assertEqual(config.auto_pre_submit_runner, "wsl_docker_instance_apply_patch")
        self.assertTrue(config.pre_submit_apply_test_patch)
        self.assertTrue(config.auto_pre_submit_warm_instance_image_on_missing)
        self.assertEqual(config.pre_submit_dataset_name, "SWE-bench/SWE-bench_Lite")
        self.assertEqual(config.pre_submit_dataset_split, "test")
        self.assertIsNone(config.pre_submit_image_namespace)
        self.assertEqual(config.pre_submit_instance_image_tag, "latest")
        self.assertEqual(config.pre_submit_env_image_tag, "latest")
        self.assertEqual(config.extra_auto_code_args, [])

    def test_load_config_reads_extra_experiment_args(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            config_path = Path(temp_dir) / "config.json"
            config_path.write_text(
                json.dumps(
                    {
                        "auto_code_entry": "dist/index.js",
                        "model_name_or_path": "auto-code+test",
                        "extra_auto_code_args": [
                            "--context-compaction-mode",
                            "focused",
                        ],
                    }
                ),
                encoding="utf-8",
            )

            config = load_config(config_path)

        self.assertEqual(config.extra_auto_code_args, [
            "--context-compaction-mode",
            "focused",
        ])


class BatchSummaryTests(unittest.TestCase):
    def test_summary_includes_prediction_aliases_and_missing_ids(self) -> None:
        summary = build_summary([
            {
                "instance_id": "repo__accepted",
                "status": "resolved",
                "prediction_record": {"model_patch": "diff"},
                "patch_accepted": True,
            },
            {
                "instance_id": "repo__missing",
                "status": "rejected_patch",
                "prediction_record": None,
                "patch_accepted": False,
            },
        ])

        self.assertEqual(summary["prediction_count"], 1)
        self.assertEqual(summary["prediction_emitted_count"], 1)
        self.assertEqual(summary["patch_accepted_count"], 1)
        self.assertEqual(summary["wrapper_accepted_count"], 1)
        self.assertEqual(summary["prediction_emitted_instance_ids"], ["repo__accepted"])
        self.assertEqual(summary["patch_accepted_instance_ids"], ["repo__accepted"])
        self.assertEqual(summary["wrapper_accepted_instance_ids"], ["repo__accepted"])
        self.assertEqual(summary["missing_prediction_ids"], ["repo__missing"])
        self.assertEqual(summary["wrapper_outcome_counts"], {"unknown": 2})
        self.assertEqual(summary["legacy_resolved_instance_ids"], ["repo__accepted"])
        self.assertEqual(summary["resolved_instance_ids"], ["repo__accepted"])

    def test_summary_aliases_prefer_explicit_fields_over_legacy_record(self) -> None:
        summary = build_summary([
            {
                "instance_id": "repo__explicit_emitted",
                "status": "resolved",
                "prediction_emitted": True,
                "patch_accepted": True,
            },
            {
                "instance_id": "repo__explicit_missing",
                "status": "resolved",
                "prediction_emitted": False,
                "patch_accepted": False,
                "prediction_record": {"model_patch": "legacy-record"},
            },
        ])

        self.assertEqual(summary["prediction_emitted_instance_ids"], ["repo__explicit_emitted"])
        self.assertEqual(summary["patch_accepted_instance_ids"], ["repo__explicit_emitted"])
        self.assertEqual(summary["wrapper_accepted_instance_ids"], ["repo__explicit_emitted"])
        self.assertEqual(summary["missing_prediction_ids"], ["repo__explicit_missing"])

    def test_summary_counts_patch_reporting_statuses(self) -> None:
        summary = build_summary([
            {
                "instance_id": "repo__accepted",
                "status": "resolved",
                "patch_candidate_status": "accepted",
                "local_verification_status": "environment_blocked",
                "semantic_confidence": "unknown",
            },
            {
                "instance_id": "repo__failed",
                "status": "rejected_patch",
                "patch_candidate_status": "rejected",
                "local_verification_status": "failed",
                "semantic_confidence": "known_failed",
            },
        ])

        self.assertEqual(
            summary["patch_candidate_status_counts"],
            {"accepted": 1, "rejected": 1},
        )
        self.assertEqual(
            summary["local_verification_status_counts"],
            {"environment_blocked": 1, "failed": 1},
        )
        self.assertEqual(
            summary["semantic_confidence_counts"],
            {"unknown": 1, "known_failed": 1},
        )

    def test_summary_counts_official_statuses(self) -> None:
        summary = build_summary([
            {
                "instance_id": "repo__wrapper_only",
                "status": "resolved",
                "official_status": None,
            },
            {
                "instance_id": "repo__official_resolved",
                "status": "resolved",
                "official_status": "resolved",
            },
        ])

        self.assertEqual(
            summary["official_status_counts"],
            {"unset": 1, "resolved": 1},
        )

    def test_summary_aggregates_structured_retry_target_gate_observability(self) -> None:
        summary = build_summary([
            {
                "instance_id": "repo__one",
                "status": "resolved",
                "structured_retry_target_gate_observability": {
                    "read_only_loop_before_diff": 2,
                    "verification_before_diff": 1,
                    "verification_before_diff_inspection": 1,
                    "final_before_diff": 0,
                    "final_before_diff_inspection": 0,
                },
                "latest_attempt_structured_retry_target_gate_observability": {
                    "read_only_loop_before_diff": 1,
                    "verification_before_diff": 0,
                    "verification_before_diff_inspection": 0,
                    "final_before_diff": 0,
                    "final_before_diff_inspection": 0,
                },
            },
            {
                "instance_id": "repo__two",
                "status": "failed",
                "structured_retry_target_gate_observability": {
                    "read_only_loop_before_diff": 0,
                    "verification_before_diff": 0,
                    "verification_before_diff_inspection": 1,
                    "final_before_diff": 1,
                    "final_before_diff_inspection": 1,
                },
                "latest_attempt_structured_retry_target_gate_observability": {
                    "read_only_loop_before_diff": 0,
                    "verification_before_diff": 0,
                    "verification_before_diff_inspection": 1,
                    "final_before_diff": 1,
                    "final_before_diff_inspection": 1,
                },
            },
        ])

        self.assertEqual(
            summary["structured_retry_target_gate_observability_totals"],
            {
                "read_only_loop_before_diff": 2,
                "verification_before_diff": 1,
                "verification_before_diff_inspection": 2,
                "final_before_diff": 1,
                "final_before_diff_inspection": 1,
            },
        )
        self.assertEqual(
            summary["latest_attempt_structured_retry_target_gate_observability_totals"],
            {
                "read_only_loop_before_diff": 1,
                "verification_before_diff": 0,
                "verification_before_diff_inspection": 1,
                "final_before_diff": 1,
                "final_before_diff_inspection": 1,
            },
        )


class BatchPreflightTests(unittest.TestCase):
    def test_preflight_success_is_excluded_from_formal_statistics_and_reruns_formal_set(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            config_path, manifest_path, output_root, predictions_path = (
                self._write_batch_inputs(temp_root)
            )
            calls: list[tuple[str, Path]] = []

            def fake_run_single_instance(_config, spec, output_dir):
                calls.append((spec.instance_id, output_dir))
                run_kind = "preflight" if "_preflight" in output_dir.parts else "formal"
                output_dir.mkdir(parents=True, exist_ok=True)
                (output_dir / "meta.json").write_text(
                    json.dumps({
                        "instance_id": spec.instance_id,
                        "status": "resolved",
                        "run_kind": run_kind,
                    }),
                    encoding="utf-8",
                )
                return {
                    "instance_id": spec.instance_id,
                    "status": "resolved",
                    "prediction_record": {
                        "instance_id": spec.instance_id,
                        "model_patch": f"diff-{run_kind}-{spec.instance_id}",
                    },
                    "prediction_emitted": True,
                    "patch_accepted": True,
                    "run_kind": run_kind,
                }

            with (
                patch("sys.argv", [
                    "run_batch.py",
                    "--config", str(config_path),
                    "--manifest", str(manifest_path),
                    "--output-root", str(output_root),
                    "--predictions-path", str(predictions_path),
                    "--preflight-instance-id", "repo__one",
                ]),
                patch(
                    "scripts.swebench_wrapper.run_batch.run_single_instance",
                    side_effect=fake_run_single_instance,
                ),
                patch("builtins.print"),
            ):
                exit_code = run_batch_main()

            self.assertEqual(exit_code, 0)
            self.assertEqual(
                [instance_id for instance_id, _output_dir in calls],
                ["repo__one", "repo__one", "repo__two"],
            )
            self.assertEqual(calls[0][1], output_root / "_preflight" / "repo__one")
            self.assertEqual(calls[1][1], output_root / "repo__one")
            self.assertEqual(calls[2][1], output_root / "repo__two")

            summary = json.loads((output_root / "summary.json").read_text(encoding="utf-8"))
            self.assertEqual(summary["total"], 2)
            self.assertEqual(
                [result["run_kind"] for result in summary["results"]],
                ["formal", "formal"],
            )
            predictions = [
                json.loads(line)
                for line in predictions_path.read_text(encoding="utf-8").splitlines()
            ]
            self.assertEqual(len(predictions), 2)
            self.assertTrue(all("preflight" not in item["model_patch"] for item in predictions))

            preflight_summary = json.loads(
                (output_root / "_preflight" / "summary.json").read_text(encoding="utf-8")
            )
            self.assertTrue(preflight_summary["preflight"])
            self.assertTrue(preflight_summary["formal_statistics_excluded"])
            self.assertEqual(preflight_summary["total"], 1)
            self.assertEqual(preflight_summary["results"][0]["run_kind"], "preflight")
            self.assertEqual(
                sorted(path.parent.name for path in output_root.glob("*/meta.json")),
                ["repo__one", "repo__two"],
            )

    def test_manifest_loader_accepts_utf8_bom_for_windows_generated_jsonl(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            config_path, manifest_path, output_root, predictions_path = (
                self._write_batch_inputs(temp_root)
            )
            original_manifest = manifest_path.read_text(encoding="utf-8")
            manifest_path.write_text(original_manifest, encoding="utf-8-sig")
            calls: list[str] = []

            def fake_run_single_instance(_config, spec, output_dir):
                calls.append(spec.instance_id)
                output_dir.mkdir(parents=True, exist_ok=True)
                return {
                    "instance_id": spec.instance_id,
                    "status": "resolved",
                    "prediction_record": {
                        "instance_id": spec.instance_id,
                        "model_patch": f"diff-{spec.instance_id}",
                    },
                    "prediction_emitted": True,
                    "patch_accepted": True,
                }

            with (
                patch("sys.argv", [
                    "run_batch.py",
                    "--config", str(config_path),
                    "--manifest", str(manifest_path),
                    "--output-root", str(output_root),
                    "--predictions-path", str(predictions_path),
                    "--preflight-instance-id", "repo__one",
                ]),
                patch(
                    "scripts.swebench_wrapper.run_batch.run_single_instance",
                    side_effect=fake_run_single_instance,
                ),
                patch("builtins.print"),
            ):
                exit_code = run_batch_main()

            self.assertEqual(exit_code, 0)
            self.assertEqual(calls, ["repo__one", "repo__one", "repo__two"])

    def test_preflight_wrapper_error_aborts_before_formal_batch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            config_path, manifest_path, output_root, predictions_path = (
                self._write_batch_inputs(temp_root)
            )
            calls: list[str] = []

            def fake_run_single_instance(_config, spec, _output_dir):
                calls.append(spec.instance_id)
                return {
                    "instance_id": spec.instance_id,
                    "status": "wrapper_error",
                    "prediction_record": None,
                    "prediction_emitted": False,
                    "patch_accepted": False,
                }

            with (
                patch("sys.argv", [
                    "run_batch.py",
                    "--config", str(config_path),
                    "--manifest", str(manifest_path),
                    "--output-root", str(output_root),
                    "--predictions-path", str(predictions_path),
                    "--preflight-instance-id", "repo__one",
                ]),
                patch(
                    "scripts.swebench_wrapper.run_batch.run_single_instance",
                    side_effect=fake_run_single_instance,
                ),
                patch("builtins.print"),
            ):
                exit_code = run_batch_main()

            self.assertEqual(exit_code, 1)
            self.assertEqual(calls, ["repo__one"])
            self.assertFalse((output_root / "summary.json").exists())
            self.assertFalse(predictions_path.exists())
            progress = json.loads((output_root / "progress.json").read_text(encoding="utf-8"))
            self.assertEqual(progress["status"], "preflight_failed")
            self.assertEqual(progress["completed"], 0)
            self.assertEqual(progress["total"], 2)
            self.assertEqual(progress["last_instance_id"], "repo__one")
            self.assertIn("wrapper_error", progress["error_message"])
            preflight_summary = json.loads(
                (output_root / "_preflight" / "summary.json").read_text(encoding="utf-8")
            )
            self.assertEqual(preflight_summary["status_counts"], {"wrapper_error": 1})

    def test_missing_preflight_instance_id_fails_fast_without_running_instances(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            config_path, manifest_path, output_root, predictions_path = (
                self._write_batch_inputs(temp_root)
            )

            with (
                patch("sys.argv", [
                    "run_batch.py",
                    "--config", str(config_path),
                    "--manifest", str(manifest_path),
                    "--output-root", str(output_root),
                    "--predictions-path", str(predictions_path),
                    "--preflight-instance-id", "repo__missing",
                ]),
                patch("scripts.swebench_wrapper.run_batch.run_single_instance") as run_mock,
                patch("builtins.print"),
            ):
                exit_code = run_batch_main()

            self.assertEqual(exit_code, 1)
            run_mock.assert_not_called()
            self.assertFalse((output_root / "summary.json").exists())
            self.assertFalse(predictions_path.exists())
            progress = json.loads((output_root / "progress.json").read_text(encoding="utf-8"))
            self.assertEqual(progress["status"], "preflight_failed")
            self.assertEqual(progress["last_instance_id"], "repo__missing")
            self.assertIn("not found", progress["error_message"])

    def _write_batch_inputs(self, temp_root: Path) -> tuple[Path, Path, Path, Path]:
        config_path = temp_root / "config.json"
        config_path.write_text(
            json.dumps({
                "auto_code_entry": "dist/index.js",
                "model_name_or_path": "auto-code+test",
            }),
            encoding="utf-8",
        )
        repo_path = temp_root / "repo"
        repo_path.mkdir()
        manifest_path = temp_root / "manifest.jsonl"
        records = [
            {
                "instance_id": "repo__one",
                "repo_path": str(repo_path),
                "problem_statement": "Fix one.",
            },
            {
                "instance_id": "repo__two",
                "repo_path": str(repo_path),
                "problem_statement": "Fix two.",
            },
        ]
        manifest_path.write_text(
            "".join(json.dumps(record) + "\n" for record in records),
            encoding="utf-8",
        )
        return (
            config_path,
            manifest_path,
            temp_root / "batch",
            temp_root / "predictions.jsonl",
        )


class PatchAcceptanceTests(unittest.TestCase):
    def test_python_syntax_error_includes_source_context(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "broken.py"
            source_path.parent.mkdir()
            source_path.write_text(
                "def ok():\n"
                "    return 1\n"
                "\n"
                "def broken():\n"
                "    if True:\n"
                "return 2\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=(
                    "diff --git a/src/broken.py b/src/broken.py\n"
                    "--- a/src/broken.py\n"
                    "+++ b/src/broken.py\n"
                    "@@\n"
                    "-def broken():\n"
                    "+def broken():\n"
                ),
                changed_files=["src/broken.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertEqual(len(errors), 1)
        self.assertIn("python_syntax_error: src/broken.py", errors[0])
        self.assertIn("context:", errors[0])
        self.assertIn(">>L6:return 2", errors[0])

    def test_rejects_noise_only_patch_as_no_credible_source_diff(self) -> None:
        patch_text = (
            "diff --git a/.pytest_cache/v/cache/nodeids b/.pytest_cache/v/cache/nodeids\n"
            "--- a/.pytest_cache/v/cache/nodeids\n"
            "+++ b/.pytest_cache/v/cache/nodeids\n"
            "@@\n"
            "+tests/test_example.py::test_one\n"
            "diff --git a/build/autocode-run.zip b/build/autocode-run.zip\n"
            "--- a/build/autocode-run.zip\n"
            "+++ b/build/autocode-run.zip\n"
            "@@\n"
            "+binary-bytes\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            "no_credible_source_diff: .pytest_cache/v/cache/nodeids, build/autocode-run.zip",
            errors,
        )
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertEqual(diagnostics[0]["kind"], "no_credible_source_diff")
        self.assertEqual(
            diagnostics[0]["changed_files"],
            [".pytest_cache/v/cache/nodeids", "build/autocode-run.zip"],
        )

    def test_rejects_readme_only_patch_as_no_credible_source_diff(self) -> None:
        patch_text = (
            "diff --git a/README.md b/README.md\n"
            "--- a/README.md\n"
            "+++ b/README.md\n"
            "@@\n"
            "-Old usage text\n"
            "+New usage text\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn("no_credible_source_diff: README.md", errors)

    def test_rejects_docs_only_python_diffs_as_no_credible_source_diff(self) -> None:
        patch_text = (
            "diff --git a/docs/conf.py b/docs/conf.py\n"
            "--- a/docs/conf.py\n"
            "+++ b/docs/conf.py\n"
            "@@\n"
            "-extensions = []\n"
            "+extensions = ['sphinx.ext.autodoc']\n"
            "diff --git a/docs/example.py b/docs/example.py\n"
            "--- a/docs/example.py\n"
            "+++ b/docs/example.py\n"
            "@@\n"
            "-VALUE = 1\n"
            "+VALUE = 2\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn("no_credible_source_diff: docs/conf.py, docs/example.py", errors)

    def test_rejects_mode_only_patch_as_no_credible_source_diff(self) -> None:
        patch_text = (
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "old mode 100644\n"
            "new mode 100755\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn("no_credible_source_diff: src/fixed.py", errors)

    def test_accepts_pyproject_patch_as_credible_source_diff(self) -> None:
        patch_text = (
            "diff --git a/pyproject.toml b/pyproject.toml\n"
            "--- a/pyproject.toml\n"
            "+++ b/pyproject.toml\n"
            "@@\n"
            "-requires = [\"setuptools>=65\"]\n"
            "+requires = [\"setuptools>=68\"]\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(error.startswith("no_credible_source_diff:") for error in errors))

    def test_accepts_patch_when_source_diff_exists_beside_noise(self) -> None:
        patch_text = (
            "diff --git a/.pytest_cache/v/cache/nodeids b/.pytest_cache/v/cache/nodeids\n"
            "--- a/.pytest_cache/v/cache/nodeids\n"
            "+++ b/.pytest_cache/v/cache/nodeids\n"
            "@@\n"
            "+tests/test_example.py::test_one\n"
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "--- a/src/fixed.py\n"
            "+++ b/src/fixed.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "fixed.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertNotIn(
            "no_credible_source_diff: .pytest_cache/v/cache/nodeids, src/fixed.py",
            errors,
        )
        self.assertFalse(any(error.startswith("no_credible_source_diff:") for error in errors))

    def test_rejects_patch_without_same_session_write_tool_provenance(self) -> None:
        patch_text = (
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "--- a/src/fixed.py\n"
            "+++ b/src/fixed.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="blocked",
            final_verdict_status="blocked",
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "read_file",
                        "args": {"path": "src/fixed.py"},
                    },
                    "content": "Tool read_file\nResult:\nFILE src/fixed.py\n",
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "fixed.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        provenance_errors = [
            error
            for error in errors
            if error.startswith("patch_without_write_tool_provenance:")
        ]
        self.assertEqual(len(provenance_errors), 1)
        self.assertIn("src/fixed.py", provenance_errors[0])
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertEqual(
            diagnostics[-1]["kind"],
            "patch_without_write_tool_provenance",
        )
        self.assertEqual(diagnostics[-1]["changed_files"], ["src/fixed.py"])
        self.assertEqual(diagnostics[-1]["write_evidence_files"], [])

    def test_accepts_patch_with_matching_replace_range_write_provenance(self) -> None:
        patch_text = (
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "--- a/src/fixed.py\n"
            "+++ b/src/fixed.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="blocked",
            final_verdict_status="blocked",
            final_summary=None,
            changed_files=["src/fixed.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "replace_range",
                        "args": {"path": "src/fixed.py"},
                    },
                    "changeLedgerEntry": {
                        "kind": "replace_range",
                        "executionStatus": "succeeded",
                        "affectedFiles": ["src/fixed.py"],
                        "fileChanges": [{"path": "src/fixed.py"}],
                    },
                    "content": "Tool replace_range\nResult:\nPATCHED src/fixed.py\n",
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "fixed.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=_extract_changed_files_from_patch(patch_text),
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(
            any(error.startswith("patch_without_write_tool_provenance:") for error in errors)
        )

    def test_rejects_added_assignment_overridden_by_later_stale_assignment(self) -> None:
        patch_text = (
            "diff --git a/django/contrib/auth/validators.py b/django/contrib/auth/validators.py\n"
            "--- a/django/contrib/auth/validators.py\n"
            "+++ b/django/contrib/auth/validators.py\n"
            "@@ -1,3 +1,4 @@\n"
            " class UnicodeUsernameValidator:\n"
            "+    regex = r'\\A[\\w.@+-]+\\Z'\n"
            "     regex = r'^[\\w.@+-]+$'\n"
            "     message = 'Enter a valid username.'\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "django" / "contrib" / "auth" / "validators.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class UnicodeUsernameValidator:\n"
                "    regex = r'\\A[\\w.@+-]+\\Z'\n"
                "    regex = r'^[\\w.@+-]+$'\n"
                "    message = 'Enter a valid username.'\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/contrib/auth/validators.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("stale_assignment_override:")
            and "target=regex" in error
            for error in errors
        ))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertTrue(any(
            diagnostic["kind"] == "stale_assignment_override"
            for diagnostic in diagnostics
        ))

    def test_accepts_default_assignment_overridden_only_inside_control_flow(self) -> None:
        patch_text = (
            "diff --git a/src/settings.py b/src/settings.py\n"
            "--- a/src/settings.py\n"
            "+++ b/src/settings.py\n"
            "@@ -1,4 +1,5 @@\n"
            " def resolve(flag):\n"
            "+    value = 'default'\n"
            "     if flag:\n"
            "         value = 'flagged'\n"
            "     return value\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "settings.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def resolve(flag):\n"
                "    value = 'default'\n"
                "    if flag:\n"
                "        value = 'flagged'\n"
                "    return value\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/settings.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("stale_assignment_override:")
            for error in errors
        ))

    def test_rejects_removed_decorator_before_unchanged_definition(self) -> None:
        patch_text = (
            "diff --git a/django/contrib/auth/validators.py b/django/contrib/auth/validators.py\n"
            "--- a/django/contrib/auth/validators.py\n"
            "+++ b/django/contrib/auth/validators.py\n"
            "@@ -1,4 +1,3 @@\n"
            "-@deconstructible\n"
            " class UnicodeUsernameValidator:\n"
            "     regex = r'^[\\w.@+-]+$'\n"
            "     message = 'Enter a valid username.'\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "django" / "contrib" / "auth" / "validators.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class UnicodeUsernameValidator:\n"
                "    regex = r'^[\\w.@+-]+$'\n"
                "    message = 'Enter a valid username.'\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/contrib/auth/validators.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("removed_python_decorator:")
            and "decorator=@deconstructible" in error
            for error in errors
        ))

    def test_accepts_replaced_decorator_before_unchanged_definition(self) -> None:
        patch_text = (
            "diff --git a/src/validators.py b/src/validators.py\n"
            "--- a/src/validators.py\n"
            "+++ b/src/validators.py\n"
            "@@ -1,3 +1,3 @@\n"
            "-@old_decorator\n"
            "+@new_decorator\n"
            " class Validator:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "validators.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "@new_decorator\n"
                "class Validator:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/validators.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("removed_python_decorator:")
            for error in errors
        ))

    def test_accepts_removed_decorator_when_definition_is_changed(self) -> None:
        patch_text = (
            "diff --git a/src/validators.py b/src/validators.py\n"
            "--- a/src/validators.py\n"
            "+++ b/src/validators.py\n"
            "@@ -1,3 +1,2 @@\n"
            "-@old_decorator\n"
            "-class OldValidator:\n"
            "+class NewValidator:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "validators.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class NewValidator:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/validators.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("removed_python_decorator:")
            for error in errors
        ))

    def test_rejects_added_internal_import_for_missing_symbol(self) -> None:
        patch_text = (
            "diff --git a/django/core/files/storage.py b/django/core/files/storage.py\n"
            "--- a/django/core/files/storage.py\n"
            "+++ b/django/core/files/storage.py\n"
            "@@ -1,2 +1,3 @@\n"
            "+from django.utils.http import is_absolute_uri\n"
            " class Storage:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            http_path = temp_root / "django" / "utils" / "http.py"
            http_path.parent.mkdir(parents=True)
            http_path.write_text(
                "def urlquote(value):\n"
                "    return value\n",
                encoding="utf-8",
            )
            storage_path = temp_root / "django" / "core" / "files" / "storage.py"
            storage_path.parent.mkdir(parents=True)
            storage_path.write_text(
                "from django.utils.http import is_absolute_uri\n"
                "class Storage:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/core/files/storage.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("missing_internal_import_symbol:")
            and "symbols=is_absolute_uri" in error
            for error in errors
        ))

    def test_rejects_missing_symbol_appended_to_existing_multiline_import(self) -> None:
        patch_text = (
            "diff --git a/django/core/files/storage.py b/django/core/files/storage.py\n"
            "--- a/django/core/files/storage.py\n"
            "+++ b/django/core/files/storage.py\n"
            "@@ -1,5 +1,6 @@\n"
            " from django.utils.http import (\n"
            "     urlquote,\n"
            "+    is_absolute_uri,\n"
            " )\n"
            " class Storage:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            http_path = temp_root / "django" / "utils" / "http.py"
            http_path.parent.mkdir(parents=True)
            http_path.write_text(
                "def urlquote(value):\n"
                "    return value\n",
                encoding="utf-8",
            )
            storage_path = temp_root / "django" / "core" / "files" / "storage.py"
            storage_path.parent.mkdir(parents=True)
            storage_path.write_text(
                "from django.utils.http import (\n"
                "    urlquote,\n"
                "    is_absolute_uri,\n"
                ")\n"
                "class Storage:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/core/files/storage.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("missing_internal_import_symbol:")
            and "symbols=is_absolute_uri" in error
            for error in errors
        ))

    def test_accepts_multiline_internal_import_for_existing_symbols(self) -> None:
        patch_text = (
            "diff --git a/django/core/files/storage.py b/django/core/files/storage.py\n"
            "--- a/django/core/files/storage.py\n"
            "+++ b/django/core/files/storage.py\n"
            "@@ -1,2 +1,5 @@\n"
            "+from django.utils.http import (\n"
            "+    urlquote,\n"
            "+)\n"
            " class Storage:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            http_path = temp_root / "django" / "utils" / "http.py"
            http_path.parent.mkdir(parents=True)
            http_path.write_text(
                "def urlquote(value):\n"
                "    return value\n",
                encoding="utf-8",
            )
            storage_path = temp_root / "django" / "core" / "files" / "storage.py"
            storage_path.parent.mkdir(parents=True)
            storage_path.write_text(
                "from django.utils.http import (\n"
                "    urlquote,\n"
                ")\n"
                "class Storage:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/core/files/storage.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("missing_internal_import_symbol:")
            for error in errors
        ))

    def test_accepts_internal_import_symbol_declared_in_all(self) -> None:
        patch_text = (
            "diff --git a/django/core/files/storage.py b/django/core/files/storage.py\n"
            "--- a/django/core/files/storage.py\n"
            "+++ b/django/core/files/storage.py\n"
            "@@ -1,2 +1,3 @@\n"
            "+from django.utils.http import is_absolute_uri\n"
            " class Storage:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            http_path = temp_root / "django" / "utils" / "http.py"
            http_path.parent.mkdir(parents=True)
            http_path.write_text(
                "__all__ = ['is_absolute_uri']\n",
                encoding="utf-8",
            )
            storage_path = temp_root / "django" / "core" / "files" / "storage.py"
            storage_path.parent.mkdir(parents=True)
            storage_path.write_text(
                "from django.utils.http import is_absolute_uri\n"
                "class Storage:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/core/files/storage.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("missing_internal_import_symbol:")
            for error in errors
        ))

    def test_accepts_internal_import_from_dynamic_export_module(self) -> None:
        patch_text = (
            "diff --git a/django/core/files/storage.py b/django/core/files/storage.py\n"
            "--- a/django/core/files/storage.py\n"
            "+++ b/django/core/files/storage.py\n"
            "@@ -1,2 +1,3 @@\n"
            "+from django.utils.http import is_absolute_uri\n"
            " class Storage:\n"
            "     pass\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            http_path = temp_root / "django" / "utils" / "http.py"
            http_path.parent.mkdir(parents=True)
            http_path.write_text(
                "def __getattr__(name):\n"
                "    raise AttributeError(name)\n",
                encoding="utf-8",
            )
            storage_path = temp_root / "django" / "core" / "files" / "storage.py"
            storage_path.parent.mkdir(parents=True)
            storage_path.write_text(
                "from django.utils.http import is_absolute_uri\n"
                "class Storage:\n"
                "    pass\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/core/files/storage.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("missing_internal_import_symbol:")
            for error in errors
        ))

    def test_rejects_edit_recovery_without_content_diff_inspection(self) -> None:
        patch_text = (
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "--- a/src/fixed.py\n"
            "+++ b/src/fixed.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="completed",
            final_verdict_status="passed",
            final_summary=None,
            changed_files=["src/fixed.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "toolCall": {
                        "toolName": "apply_patch",
                        "args": {"patch": "bad patch"},
                    },
                    "diagnostics": [{"kind": "edit_apply_without_effect"}],
                    "content": "Tool apply_patch\nResult:\nERROR:\npatch did not apply\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "replace_range",
                        "args": {"path": "src/fixed.py"},
                    },
                    "changeLedgerEntry": {
                        "kind": "replace_range",
                        "executionStatus": "succeeded",
                        "affectedFiles": ["src/fixed.py"],
                        "fileChanges": [{"path": "src/fixed.py"}],
                    },
                    "content": "Tool replace_range\nResult:\nPATCHED src/fixed.py\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "shell",
                        "args": {"command": "git diff --name-only"},
                    },
                    "content": "Tool shell\nResult:\nsrc/fixed.py\n",
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "fixed.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/fixed.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            "missing_diff_content_inspection_after_edit_recovery: src/fixed.py",
            errors,
        )

    def test_rejects_edit_recovery_with_diff_command_without_output_hunk(self) -> None:
        patch_text = (
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "--- a/src/fixed.py\n"
            "+++ b/src/fixed.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="completed",
            final_verdict_status="passed",
            final_summary=None,
            changed_files=["src/fixed.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "toolCall": {
                        "toolName": "apply_patch",
                        "args": {"patch": "bad patch"},
                    },
                    "diagnostics": [{"kind": "edit_apply_without_effect"}],
                    "content": "Tool apply_patch\nResult:\nERROR:\npatch did not apply\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "replace_range",
                        "args": {"path": "src/fixed.py"},
                    },
                    "changeLedgerEntry": {
                        "kind": "replace_range",
                        "executionStatus": "succeeded",
                        "affectedFiles": ["src/fixed.py"],
                        "fileChanges": [{"path": "src/fixed.py"}],
                    },
                    "content": "Tool replace_range\nResult:\nPATCHED src/fixed.py\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "shell",
                        "args": {
                            "command": "git diff --function-context -- src/fixed.py"
                        },
                    },
                    "content": "Tool shell\nResult:\ndiff --git a/src/fixed.py b/src/fixed.py\n",
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "fixed.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/fixed.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            "missing_diff_content_inspection_after_edit_recovery: src/fixed.py",
            errors,
        )

    def test_rejects_edit_recovery_decorator_deletion_with_only_changed_file_presence(self) -> None:
        patch_text = (
            "diff --git a/django/contrib/auth/validators.py b/django/contrib/auth/validators.py\n"
            "--- a/django/contrib/auth/validators.py\n"
            "+++ b/django/contrib/auth/validators.py\n"
            "@@ -1,4 +1,3 @@\n"
            "-@deconstructible\n"
            " class UnicodeUsernameValidator:\n"
            "     regex = r'^[\\w.@+-]+$'\n"
            "     message = 'Enter a valid username.'\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="completed",
            final_verdict_status="passed",
            final_summary=None,
            changed_files=["django/contrib/auth/validators.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "toolCall": {
                        "toolName": "apply_patch",
                        "args": {"patch": "bad patch"},
                    },
                    "diagnostics": [{"kind": "edit_apply_without_effect"}],
                    "content": "Tool apply_patch\nResult:\nERROR:\npatch did not apply\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "replace_range",
                        "args": {"path": "django/contrib/auth/validators.py"},
                    },
                    "changeLedgerEntry": {
                        "kind": "replace_range",
                        "executionStatus": "succeeded",
                        "affectedFiles": ["django/contrib/auth/validators.py"],
                        "fileChanges": [{"path": "django/contrib/auth/validators.py"}],
                    },
                    "content": "Tool replace_range\nResult:\nPATCHED django/contrib/auth/validators.py\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "shell",
                        "args": {"command": "git diff --name-only"},
                    },
                    "content": "Tool shell\nResult:\ndjango/contrib/auth/validators.py\n",
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "django" / "contrib" / "auth" / "validators.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class UnicodeUsernameValidator:\n"
                "    regex = r'^[\\w.@+-]+$'\n"
                "    message = 'Enter a valid username.'\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/contrib/auth/validators.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("removed_python_decorator:")
            for error in errors
        ))
        self.assertIn(
            "missing_diff_content_inspection_after_edit_recovery: django/contrib/auth/validators.py",
            errors,
        )

    def test_rejects_edit_recovery_stale_assignment_override_with_only_changed_file_presence(self) -> None:
        patch_text = (
            "diff --git a/django/contrib/auth/validators.py b/django/contrib/auth/validators.py\n"
            "--- a/django/contrib/auth/validators.py\n"
            "+++ b/django/contrib/auth/validators.py\n"
            "@@ -1,3 +1,4 @@\n"
            " class UnicodeUsernameValidator:\n"
            "+    regex = r'\\A[\\w.@+-]+\\Z'\n"
            "     regex = r'^[\\w.@+-]+$'\n"
            "     message = 'Enter a valid username.'\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="completed",
            final_verdict_status="passed",
            final_summary=None,
            changed_files=["django/contrib/auth/validators.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "toolCall": {
                        "toolName": "apply_patch",
                        "args": {"patch": "bad patch"},
                    },
                    "diagnostics": [{"kind": "edit_apply_without_effect"}],
                    "content": "Tool apply_patch\nResult:\nERROR:\npatch did not apply\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "replace_range",
                        "args": {"path": "django/contrib/auth/validators.py"},
                    },
                    "changeLedgerEntry": {
                        "kind": "replace_range",
                        "executionStatus": "succeeded",
                        "affectedFiles": ["django/contrib/auth/validators.py"],
                        "fileChanges": [{"path": "django/contrib/auth/validators.py"}],
                    },
                    "content": "Tool replace_range\nResult:\nPATCHED django/contrib/auth/validators.py\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "shell",
                        "args": {"command": "git diff --name-only"},
                    },
                    "content": "Tool shell\nResult:\ndjango/contrib/auth/validators.py\n",
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "django" / "contrib" / "auth" / "validators.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class UnicodeUsernameValidator:\n"
                "    regex = r'\\A[\\w.@+-]+\\Z'\n"
                "    regex = r'^[\\w.@+-]+$'\n"
                "    message = 'Enter a valid username.'\n",
                encoding="utf-8",
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["django/contrib/auth/validators.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("stale_assignment_override:")
            for error in errors
        ))
        self.assertIn(
            "missing_diff_content_inspection_after_edit_recovery: django/contrib/auth/validators.py",
            errors,
        )

    def test_accepts_edit_recovery_with_function_context_diff_inspection(self) -> None:
        patch_text = (
            "diff --git a/src/fixed.py b/src/fixed.py\n"
            "--- a/src/fixed.py\n"
            "+++ b/src/fixed.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="completed",
            final_verdict_status="passed",
            final_summary=None,
            changed_files=["src/fixed.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "toolCall": {
                        "toolName": "apply_patch",
                        "args": {"patch": "bad patch"},
                    },
                    "diagnostics": [{"kind": "edit_apply_without_effect"}],
                    "content": "Tool apply_patch\nResult:\nERROR:\npatch did not apply\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "replace_range",
                        "args": {"path": "src/fixed.py"},
                    },
                    "changeLedgerEntry": {
                        "kind": "replace_range",
                        "executionStatus": "succeeded",
                        "affectedFiles": ["src/fixed.py"],
                        "fileChanges": [{"path": "src/fixed.py"}],
                    },
                    "content": "Tool replace_range\nResult:\nPATCHED src/fixed.py\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "shell",
                        "args": {
                            "command": "git diff --function-context -- src/fixed.py"
                        },
                    },
                    "content": (
                        "Tool shell\nResult:\n"
                        "diff --git a/src/fixed.py b/src/fixed.py\n"
                        "--- a/src/fixed.py\n"
                        "+++ b/src/fixed.py\n"
                        "@@ def fixed():\n"
                        "-    return 1\n"
                        "+    return 2\n"
                    ),
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "fixed.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/fixed.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("missing_diff_content_inspection_after_edit_recovery:")
            for error in errors
        ))

    def test_accepts_edit_recovery_with_quoted_path_diff_inspection(self) -> None:
        patch_text = (
            'diff --git "a/src/space name.py" "b/src/space name.py"\n'
            "--- a/src/space name.py\n"
            "+++ b/src/space name.py\n"
            "@@\n"
            "-def fixed():\n"
            "-    return 1\n"
            "+def fixed():\n"
            "+    return 2\n"
        )
        session_summary = SessionSummary(
            session_path=None,
            task_status="completed",
            final_verdict_status="passed",
            final_summary=None,
            changed_files=["src/space name.py"],
            raw_task_run=None,
            raw_events=[
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "toolCall": {
                        "toolName": "apply_patch",
                        "args": {"patch": "bad patch"},
                    },
                    "diagnostics": [{"kind": "edit_apply_without_effect"}],
                    "content": "Tool apply_patch\nResult:\nERROR:\npatch did not apply\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "shell",
                        "args": {
                            "command": "git diff --function-context -- 'src/space name.py'"
                        },
                    },
                    "content": (
                        "Tool shell\nResult:\n"
                        'diff --git "a/src/space name.py" "b/src/space name.py"\n'
                        "--- a/src/space name.py\n"
                        "+++ b/src/space name.py\n"
                        "@@ def fixed():\n"
                        "-    return 1\n"
                        "+    return 2\n"
                    ),
                },
            ],
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "space name.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def fixed():\n    return 2\n", encoding="utf-8")

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/space name.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                output_dir=temp_root,
                attempt_label="attempt1",
                session_summary=session_summary,
            )

        self.assertEqual(verification_results, [])
        self.assertFalse(any(
            error.startswith("missing_diff_content_inspection_after_edit_recovery:")
            for error in errors
        ))

    def test_extracts_quoted_changed_files_and_binary_required_diff(self) -> None:
        patch_text = (
            'diff --git "a/src/space name.bin" "b/src/space name.bin"\n'
            "new file mode 100644\n"
            "index 0000000..1234567\n"
            "GIT binary patch\n"
            "literal 1\n"
            "KcmZQzU|?Vb00000\n"
        )

        self.assertEqual(_extract_changed_files_from_patch(patch_text), ["src/space name.bin"])
        self.assertTrue(_patch_has_nonempty_file_diff(patch_text, "src/space name.bin"))

    def test_removed_class_fallback_runs_before_syntax_rejection(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "broken.py"
            source_path.parent.mkdir()
            source_path.write_text("class Existing:\n    def method(self):\nreturn 1\n", encoding="utf-8")
            patch_text = (
                "diff --git a/src/broken.py b/src/broken.py\n"
                "@@\n"
                "-class Existing:\n"
                "-    pass\n"
                "+VALUE = 1\n"
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/broken.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn("removed_python_definitions: class Existing", errors)
        self.assertTrue(any(error.startswith("python_syntax_error:") for error in errors))

    def test_removed_definition_fallback_is_kind_aware(self) -> None:
        patch_text = (
            "diff --git a/src/foo.py b/src/foo.py\n"
            "@@\n"
            "-class Foo:\n"
            "-    pass\n"
            "+def Foo():\n"
            "+    return None\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, _verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=[],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertIn("removed_python_definitions: class Foo", errors)

    def test_rejects_when_pre_submit_verification_changes_patch(self) -> None:
        before_patch = "diff --git a/src/foo.py b/src/foo.py\n+before\n"
        after_patch = "diff --git a/src/foo.py b/src/foo.py\n+after\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                    return_value=[
                        {
                            "command": "python -c pass",
                            "returncode": 0,
                            "stdout_path": str(temp_root / "stdout.txt"),
                            "stderr_path": str(temp_root / "stderr.txt"),
                        }
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=after_patch,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=before_patch,
                    changed_files=["src/foo.py"],
                    required_changed_files=["src/foo.py"],
                    pre_submit_verification_commands=["python -c pass"],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 1)
        self.assertIn(
            "pre_submit_modified_patch: repository diff changed while running pre-submit verification commands",
            errors,
        )

    def test_does_not_reject_when_pre_submit_environment_is_missing_dependency(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=4,
                        stdout="",
                        stderr="ModuleNotFoundError: No module named 'hypothesis'\n",
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -m pytest tests/test_target.py"],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(errors, [])
        self.assertEqual(verification_results[0]["failure_kind"], "environment")

    def test_rejects_pre_submit_environment_when_strict_gate_is_enabled(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=4,
                        stdout="",
                        stderr="ModuleNotFoundError: No module named 'hypothesis'\n",
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -m pytest tests/test_target.py"],
                    reject_pre_submit_environment_failures=True,
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 1)
        self.assertEqual(verification_results[0]["failure_kind"], "environment")
        self.assertEqual(len(errors), 1)
        self.assertIn("pre_submit_environment_failed: python -m pytest tests/test_target.py", errors[0])

    def test_pre_submit_failure_feedback_includes_output_excerpt(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=1,
                        stdout="collected 1 item\nFAILED tests/test_target.py::test_target\nValueError: boom\n",
                        stderr="",
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -m pytest tests/test_target.py"],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 1)
        self.assertEqual(len(errors), 1)
        self.assertIn("pre_submit_verification_failed: python -m pytest tests/test_target.py", errors[0])
        self.assertIn("stdout_tail:", errors[0])
        self.assertIn("ValueError: boom", errors[0])

    def test_pre_submit_fail_to_pass_failure_is_classified_for_retry(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=1,
                        stdout=(
                            "collected 1 item\n"
                            "FAILED tests/test_target.py::test_target\n"
                            "E   AssertionError: expected fixed behavior\n"
                        ),
                        stderr="",
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -m pytest tests/test_target.py::test_target"],
                    fail_to_pass=["tests/test_target.py::test_target"],
                    pass_to_pass=[],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 1)
        self.assertEqual(len(errors), 1)
        self.assertTrue(errors[0].startswith("pre_submit_fail_to_pass_failed:"))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertEqual(diagnostics[0]["kind"], "pre_submit_fail_to_pass_failed")

        outcome = _make_attempt(1, patch_text=patch_text)
        outcome.patch_acceptance_errors = errors
        feedback = _build_retry_feedback(outcome)

        self.assertIn("FAIL_TO_PASS verification still failed", feedback)
        self.assertIn("semantic evidence", feedback)
        self.assertIn("target fail-to-pass test", feedback)

    def test_pre_submit_environment_failure_with_fail_to_pass_evidence_is_promoted(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=1,
                        stdout=(
                            "collected 1 item\n"
                            "FAILED tests/test_target.py::test_target\n"
                            "E   AssertionError: expected fixed behavior\n"
                        ),
                        stderr="ModuleNotFoundError: No module named 'asgiref'\n",
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -m pytest tests/test_target.py::test_target"],
                    fail_to_pass=["tests/test_target.py::test_target"],
                    pass_to_pass=[],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 1)
        self.assertEqual(verification_results[0]["failure_kind"], "environment")
        self.assertEqual(len(errors), 1)
        self.assertTrue(errors[0].startswith("pre_submit_fail_to_pass_failed:"))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertEqual(diagnostics[0]["kind"], "pre_submit_fail_to_pass_failed")

    def test_pre_submit_pass_to_pass_failure_is_classified_as_regression(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=1,
                        stdout=(
                            "collected 1 item\n"
                            "FAILED tests/test_regression.py::test_existing_behavior\n"
                            "E   AssertionError: regression\n"
                        ),
                        stderr="",
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, _verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=[
                        "python -m pytest tests/test_regression.py::test_existing_behavior"
                    ],
                    fail_to_pass=["tests/test_target.py::test_target"],
                    pass_to_pass=["tests/test_regression.py::test_existing_behavior"],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(errors), 1)
        self.assertTrue(errors[0].startswith("pre_submit_pass_to_pass_regressed:"))

        outcome = _make_attempt(1, patch_text=patch_text)
        outcome.patch_acceptance_errors = errors
        feedback = _build_retry_feedback(outcome)

        self.assertIn("PASS_TO_PASS regression failed", feedback)
        self.assertIn("preserve existing passing behavior", feedback)
        self.assertIn("smallest regression selector", feedback)

    def test_oracle_rule_verification_fails_on_wrong_datetime_rollover(self) -> None:
        patch_text = "diff --git a/samplepkg/httpmod.py b/samplepkg/httpmod.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            package_dir = temp_root / "samplepkg"
            package_dir.mkdir()
            (package_dir / "__init__.py").write_text("", encoding="utf-8")
            (package_dir / "httpmod.py").write_text(
                "import calendar\n"
                "import datetime\n"
                "def parse_http_date(value):\n"
                "    result = datetime.datetime(3970, 11, 10, 8, 49, 37)\n"
                "    return calendar.timegm(result.utctimetuple())\n",
                encoding="utf-8",
            )
            with patch(
                "scripts.swebench_wrapper.run_instance.export_repo_patch",
                return_value=patch_text,
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=["samplepkg/httpmod.py"],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -c pass"],
                    oracle_rules=[{
                        "kind": "datetime_two_digit_year_rollover",
                        "examples": [{
                            "input_http_date": "Tuesday, 10-Nov-70 08:49:37 GMT",
                            "parsed_two_digit_year": 70,
                            "expected_full_year": 1970,
                            "future_full_year": 3970,
                            "preserved_components": {
                                "month": 11,
                                "day": 10,
                                "hour": 8,
                                "minute": 49,
                                "second": 37,
                            },
                        }],
                    }],
                    problem_statement="samplepkg.httpmod.parse_http_date two digit year check is incorrect",
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 2)
        self.assertNotIn("source", verification_results[0])
        self.assertEqual(verification_results[0]["returncode"], 0)
        self.assertEqual(verification_results[1]["source"], "oracle_rule")
        self.assertEqual(verification_results[1]["returncode"], 1)
        self.assertEqual(len(errors), 1)
        self.assertTrue(errors[0].startswith("oracle_rule_verification_failed:"))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertEqual(diagnostics[0]["kind"], "oracle_rule_verification_failed")

        outcome = _make_attempt(1, patch_text=patch_text)
        outcome.patch_acceptance_errors = errors
        feedback = _build_retry_feedback(outcome)
        self.assertIn("oracle-rule verification failed", feedback)
        self.assertIn("structured oracle constraint", feedback)

    def test_oracle_rule_verification_is_skipped_when_pre_submit_does_not_pass(self) -> None:
        patch_text = "diff --git a/samplepkg/httpmod.py b/samplepkg/httpmod.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with patch(
                "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                return_value=[
                    {
                        "command": "python -m pytest tests/test_target.py",
                        "returncode": 4,
                        "stdout_path": str(temp_root / "stdout.txt"),
                        "stderr_path": str(temp_root / "stderr.txt"),
                        "failure_kind": "environment",
                        "failure_summary": {"returncode": 4},
                    }
                ],
            ), patch(
                "scripts.swebench_wrapper.run_instance.export_repo_patch",
                return_value=patch_text,
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=["samplepkg/httpmod.py"],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python -m pytest tests/test_target.py"],
                    oracle_rules=[{
                        "kind": "datetime_two_digit_year_rollover",
                        "examples": [{
                            "input_http_date": "Tuesday, 10-Nov-70 08:49:37 GMT",
                            "parsed_two_digit_year": 70,
                            "expected_full_year": 1970,
                            "future_full_year": 3970,
                            "preserved_components": {
                                "month": 11,
                                "day": 10,
                                "hour": 8,
                                "minute": 49,
                                "second": 37,
                            },
                        }],
                    }],
                    problem_statement="samplepkg.httpmod.parse_http_date two digit year check is incorrect",
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(errors, [])
        self.assertEqual(len(verification_results), 1)
        self.assertNotIn("source", verification_results[0])

    def test_pre_submit_failure_summary_extracts_django_error_code(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"
        stderr = (
            "FAIL: test_choices_in_max_length "
            "(invalid_models_tests.test_ordinary_fields.CharFieldTests)\n"
            "----------------------------------------------------------------------\n"
            "django.core.management.base.SystemCheckError: SystemCheckError: "
            "System check identified some issues:\n"
            "ERRORS:\n"
            "admin.LogEntry.action_flag: (fields.E005) \"choices\" contains a group named 1 "
            "with items that are not 2-tuples.\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "tests/runtests.py"],
                        returncode=1,
                        stdout="Testing against Django installed in '/testbed/django'\n",
                        stderr=stderr,
                    ),
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=[],
                    required_changed_files=[],
                    pre_submit_verification_commands=["python tests/runtests.py invalid_models_tests"],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(errors), 1)
        summary = verification_results[0]["failure_summary"]
        self.assertEqual(summary["returncode"], 1)
        self.assertIn(
            "invalid_models_tests.test_ordinary_fields.CharFieldTests.test_choices_in_max_length",
            summary["failed_tests"],
        )
        self.assertIn("SystemCheckError", summary["exception_types"])
        self.assertIn("fields.E005", summary["error_codes"])
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertEqual(diagnostics[0]["returncode"], 1)
        self.assertIn(
            "invalid_models_tests.test_ordinary_fields.CharFieldTests.test_choices_in_max_length",
            diagnostics[0]["failed_tests"],
        )
        self.assertIn("SystemCheckError", diagnostics[0]["exception_types"])
        self.assertIn("fields.E005", diagnostics[0]["error_codes"])

    def test_rejects_ast_definition_boundary_move(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "django" / "db" / "models" / "fields" / "__init__.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class Field:\n"
                "    def _check_choices(self):\n"
                "        def is_value(value):\n"
                "            return True\n"
                "        return is_value(1)\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "class Field:\n"
                "    def is_value(self, value):\n"
                "        return True\n"
                "\n"
                "    def _check_choices(self):\n"
                "        return self.is_value(1)\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["django/db/models/fields/__init__.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            "moved_python_definitions: Field._check_choices.is_value -> Field.is_value",
            errors,
        )

    def test_rejects_removed_python_definitions_when_guard_enabled(self) -> None:
        patch_text = (
            "diff --git a/src/foo.py b/src/foo.py\n"
            "@@ class Foo:\n"
            "-    def existing(self):\n"
            "-        return 1\n"
            "+    def check(self):\n"
            "+        return 2\n"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            errors, _verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=[],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertIn("removed_python_definitions: function existing", errors)

    def test_rejects_non_live_docstring_only_implementation_change(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "pkg" / "mod.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def existing(value):\n"
                "    \"\"\"Keep this docstring.\"\"\"\n"
                "    return value\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def existing(value):\n"
                "    \"\"\"Changed guidance text only.\"\"\"\n"
                "    return value\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["pkg/mod.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("non_live_implementation_change: pkg/mod.py")
            and "categories=docstring" in error
            for error in errors
        ))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertTrue(any(
            diagnostic["kind"] == "non_live_implementation_change"
            for diagnostic in diagnostics
        ))

    def test_accepts_live_code_change_on_line_with_inline_comment(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "pkg" / "mod.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def existing():\n"
                "    value = 1  # keep note\n"
                "    return value\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def existing():\n"
                "    value = 2  # keep note\n"
                "    return value\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["pkg/mod.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertEqual(errors, [])

    def test_rejects_non_docstring_example_string_literal_only_change(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class RST:\n"
                "    \"\"\"Example usage.\"\"\"\n"
                "    \"\"\"\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n"
                "    value = '# inside string, not a comment'\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "class RST:\n"
                "    \"\"\"Example usage.\"\"\"\n"
                "    \"\"\"\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "    value = '# inside string, not a comment'\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/rst.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("non_live_implementation_change: astropy/io/ascii/rst.py")
            and "string_literal" in error
            for error in errors
        ))

    def test_accepts_live_assigned_string_literal_change(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "pkg" / "mod.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def existing() -> str:\n"
                "    message = 'old value'\n"
                "    return message\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def existing() -> str:\n"
                "    message = 'new value'\n"
                "    return message\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["pkg/mod.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertEqual(errors, [])

    def test_accepts_live_code_change_on_line_sharing_standalone_string_literal(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "pkg" / "mod.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def existing() -> int:\n"
                "    value = 1; 'old example text'\n"
                "    return value\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def existing() -> int:\n"
                "    value = 2; 'new example text'\n"
                "    return value\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["pkg/mod.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertEqual(errors, [])

    def test_rejects_inline_comment_only_implementation_change(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "pkg" / "mod.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def existing():\n"
                "    value = 1  # old note\n"
                "    return value\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def existing():\n"
                "    value = 1  # new note\n"
                "    return value\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["pkg/mod.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("non_live_implementation_change: pkg/mod.py")
            and "categories=comment" in error
            for error in errors
        ))

    def test_rejects_constructor_kwarg_claim_when_live_signature_is_unchanged(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class RST:\n"
                "    \"\"\"\n"
                "    Example usage.\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "class RST:\n"
                "    \"\"\"\n"
                "    Example usage.\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/rst.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith(
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py"
            )
            and "header_rows" in error
            for error in errors
        ))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertTrue(any(
            diagnostic["kind"] == "constructor_signature_missing_claimed_kwargs"
            and "header_rows" in diagnostic.get("kwargs", [])
            and diagnostic.get("class_scope") == "RST"
            for diagnostic in diagnostics
        ))

    def test_rejects_constructor_kwarg_claim_even_when_patch_also_changes_live_code(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class RST:\n"
                "    \"\"\"\n"
                "    Example usage.\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.value = 1\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "class RST:\n"
                "    \"\"\"\n"
                "    Example usage.\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.value = 2\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/rst.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            (
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py "
                "| class_scope=RST | kwargs=header_rows"
            ),
            errors,
        )
        self.assertFalse(any(
            error.startswith("non_live_implementation_change:")
            for error in errors
        ))

    def test_rejects_quoted_constructor_kwarg_claim_inside_string_literal(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class RST:\n"
                "    (\n"
                "        'Example usage:\\n'\n"
                "    )\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "class RST:\n"
                "    (\n"
                "        'Example usage:\\n'\n"
                "        \"def __init__(self, header_rows=None):\\n\"\n"
                "    )\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/rst.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            (
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py "
                "| class_scope=RST | kwargs=header_rows"
            ),
            errors,
        )

    def test_rejects_module_scope_quoted_constructor_claim_without_file_wide_masking(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "'Example usage\\n'\n"
                "\n"
                "class Helper:\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "\n"
                "class RST:\n"
                "    def __init__(self):\n"
                "        self.value = 1\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "'Example usage: def __init__(self, header_rows=None):\\n'\n"
                "\n"
                "class Helper:\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "\n"
                "class RST:\n"
                "    def __init__(self):\n"
                "        self.value = 2\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/rst.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            (
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py "
                "| class_scope=RST | kwargs=header_rows"
            ),
            errors,
        )

    def test_rejects_constructor_kwarg_claim_using_target_class_scope_not_file_wide_scope(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "class Helper:\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "\n"
                "class RST:\n"
                "    \"\"\"\n"
                "    Example usage.\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "class Helper:\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "\n"
                "class RST:\n"
                "    \"\"\"\n"
                "    Example usage.\n"
                "    def __init__(self, header_rows=None):\n"
                "        self.header_rows = header_rows\n"
                "    \"\"\"\n"
                "\n"
                "    def __init__(self):\n"
                "        self.header_rows = ()\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/rst.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertIn(
            (
                "constructor_signature_missing_claimed_kwargs: astropy/io/ascii/rst.py "
                "| class_scope=RST | kwargs=header_rows"
            ),
            errors,
        )

    def test_rejects_unsafe_large_implementation_boundary_hunk(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "src" / "foo.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def existing(value):\n"
                "    \"\"\"Keep this docstring.\"\"\"\n"
                "    return value\n",
                encoding="utf-8",
            )
            patch_lines = [
                "diff --git a/src/foo.py b/src/foo.py",
                "--- a/src/foo.py",
                "+++ b/src/foo.py",
                "@@ -1,60 +1,60 @@",
                " def existing(value):",
                "-    \"\"\"Keep this docstring.\"\"\"",
                "+    \"\"\"Changed docstring.\"\"\"",
            ]
            for index in range(6):
                patch_lines.extend([
                    f"-    old_value_{index} = value",
                    f"+    new_value_{index} = value",
                ])
            patch_text = "\n".join(patch_lines) + "\n"

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=temp_root,
                patch_text=patch_text,
                changed_files=["src/foo.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        unsafe_errors = [
            error
            for error in errors
            if error.startswith("unsafe_implementation_boundary_hunk:")
        ]
        self.assertEqual(len(unsafe_errors), 1)
        self.assertIn("touches_def_class", unsafe_errors[0])
        self.assertIn("touches_docstring", unsafe_errors[0])
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertTrue(any(
            diagnostic["kind"] == "unsafe_implementation_boundary_hunk"
            for diagnostic in diagnostics
        ))

    def test_rejects_removed_local_assignment_with_later_use(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "django" / "utils" / "http.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def render_date(day):\n"
                "    month = 'Jan'\n"
                "    return f'{day} {month}'\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def render_date(day):\n"
                "    return f'{day} {month}'\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["django/utils/http.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        local_assignment_errors = [
            error
            for error in errors
            if error.startswith("removed_local_assignment_with_later_use:")
        ]
        self.assertEqual(len(local_assignment_errors), 1)
        self.assertIn("function=render_date", local_assignment_errors[0])
        self.assertIn("name=month", local_assignment_errors[0])
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertTrue(any(
            diagnostic["kind"] == "removed_local_assignment_with_later_use"
            for diagnostic in diagnostics
        ))

    def test_rejects_rewritten_local_assignment_cluster(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "io" / "ascii" / "qdp.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def _line_type(line):\n"
                "    _type_re = 'TYPE'\n"
                "    _line_type_re = _type_re + '-LINE'\n"
                "    line = line.strip()\n"
                "    return _line_type_re, line\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def _line_type(line):\n"
                "    type_re = {\n"
                "        'comment': _type_re,\n"
                "    }\n"
                "    return line\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/io/ascii/qdp.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("rewrote_local_assignment_cluster: astropy/io/ascii/qdp.py")
            and "function=_line_type" in error
            and "_type_re" in error
            and "_line_type_re" in error
            and "line" in error
            for error in errors
        ))
        diagnostics = _build_patch_acceptance_diagnostics(errors)
        self.assertTrue(any(
            diagnostic["kind"] == "rewrote_local_assignment_cluster"
            for diagnostic in diagnostics
        ))

    def test_rejects_removed_local_assignment_with_later_use_even_when_current_file_is_syntax_invalid(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "modeling" / "separable.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def render(flag):\n"
                "    if flag:\n"
                "        value = 1\n"
                "    else:\n"
                "        value = 2\n"
                "    return value\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def render(flag):\n"
                "    if flag:\n"
                "        value = 1\n"
                "    else:\n"
                "    return value\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/modeling/separable.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("removed_local_assignment_with_later_use:")
            and "current_function_unparseable_or_missing" in error
            and "name=value" in error
            for error in errors
        ))
        self.assertTrue(any(
            error.startswith("python_syntax_error:")
            for error in errors
        ))

    def test_rejects_patch_that_inserts_new_live_block_without_removing_stale_lines(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "astropy" / "modeling" / "separable.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text(
                "def _cstack(flag, right):\n"
                "    if flag:\n"
                "        cright = normalize(right)\n"
                "    else:\n"
                "        cright = zeros(right)\n"
                "        cright[-1] = 1\n"
                "    return cright\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run(["git", "add", "."], cwd=repo_path, check=True, capture_output=True, text=True)
            subprocess.run(
                ["git", "commit", "-m", "base"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )
            source_path.write_text(
                "def _cstack(flag, right):\n"
                "    if flag:\n"
                "        cright = normalize(right)\n"
                "    else:\n"
                "        cright = zeros(right)\n"
                "        cright[-1] = right\n"
                "        cright = zeros(right)\n"
                "        cright[-1] = 1\n"
                "    return cright\n",
                encoding="utf-8",
            )
            diff_process = subprocess.run(
                ["git", "diff", "--binary"],
                cwd=repo_path,
                check=True,
                capture_output=True,
                text=True,
            )

            errors, verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=diff_process.stdout,
                changed_files=["astropy/modeling/separable.py"],
                required_changed_files=[],
                pre_submit_verification_commands=[],
                reject_removed_python_definitions=True,
                output_dir=temp_root,
                attempt_label="attempt1",
            )

        self.assertEqual(verification_results, [])
        self.assertTrue(any(
            error.startswith("duplicated_live_implementation_block:")
            and "function=_cstack" in error
            and "name=cright" in error
            for error in errors
        ))

    def test_accepts_when_pre_submit_verification_keeps_patch_stable(self) -> None:
        patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                    return_value=[
                        {
                            "command": "python -c pass",
                            "returncode": 0,
                            "stdout_path": str(temp_root / "stdout.txt"),
                            "stderr_path": str(temp_root / "stderr.txt"),
                        }
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                errors, verification_results = _evaluate_patch_acceptance(
                    repo_path=temp_root,
                    patch_text=patch_text,
                    changed_files=["src/foo.py"],
                    required_changed_files=["src/foo.py"],
                    pre_submit_verification_commands=["python -c pass"],
                    output_dir=temp_root,
                    attempt_label="attempt1",
                )

        self.assertEqual(len(verification_results), 1)
        self.assertEqual(errors, [])


class RunSingleInstanceTests(unittest.TestCase):
    def test_run_autocode_process_with_agent_trace_sets_env_only_for_call(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            trace_path = temp_root / "output" / "attempt1-agent-trace.jsonl"
            config = self._make_config()
            previous_trace = os.environ.get("AUTO_CODE_AGENT_TRACE_PATH")
            os.environ["AUTO_CODE_AGENT_TRACE_PATH"] = "preserve-this-trace"
            seen_env: dict[str, str | None] = {}

            def fake_run(
                command: list[str],
                *,
                cwd: Path,
                env: dict[str, str],
                capture_output: bool,
                text: bool,
                encoding: str,
                errors: str,
                check: bool,
            ) -> subprocess.CompletedProcess[str]:
                seen_env["trace"] = env.get("AUTO_CODE_AGENT_TRACE_PATH")
                return subprocess.CompletedProcess(
                    args=command,
                    returncode=0,
                    stdout="",
                    stderr="",
                )

            try:
                with patch("scripts.swebench_wrapper.run_instance.subprocess.run", side_effect=fake_run):
                    result = _run_autocode_process_with_agent_trace(
                        config,
                        repo_path,
                        "task",
                        max_steps=1,
                        task_file=temp_root / "task.txt",
                        agent_trace_path=trace_path,
                    )
            finally:
                if previous_trace is None:
                    os.environ.pop("AUTO_CODE_AGENT_TRACE_PATH", None)
                else:
                    os.environ["AUTO_CODE_AGENT_TRACE_PATH"] = previous_trace

            self.assertEqual(result.returncode, 0)
            self.assertEqual(seen_env["trace"], str(trace_path))
            self.assertTrue(trace_path.parent.exists())
            self.assertEqual(os.environ.get("AUTO_CODE_AGENT_TRACE_PATH"), previous_trace)

    def test_collect_expected_multi_entry_form_tags_ignores_hint_noise(self) -> None:
        spec = InstanceSpec(
            instance_id="repo__matrix",
            repo_path="E:/tmp/repo",
            problem_statement=(
                "Make scalar and list arguments behave consistently so both forms "
                "honor the same contract."
            ),
            hints_text=(
                "Versions: Numpy arrays. Mailing list follow-up mentioned plural "
                "and sequence handling in unrelated discussion."
            ),
        )

        self.assertEqual(
            _collect_expected_multi_entry_form_tags(spec),
            ["scalar", "list"],
        )

    def test_layout_entrypoint_read_requires_layout_or_option_cues(self) -> None:
        self.assertFalse(_looks_like_layout_entrypoint_read(
            target="pkg/layout.py::__init__",
            body="def __init__(self):\n    pass\n",
        ))
        self.assertTrue(_looks_like_layout_entrypoint_read(
            target="pkg/layout.py:35-70",
            body=(
                "def __init__(self, header_rows=None):\n"
                "    super().__init__(header_rows=header_rows)\n"
            ),
        ))

    def test_layout_downstream_read_requires_layout_relevant_cues(self) -> None:
        self.assertFalse(_looks_like_layout_downstream_read(
            target="pkg/tests/test_api.py::test_anything",
            body="def test_anything():\n    assert helper(value)\n",
        ))
        self.assertTrue(_looks_like_layout_downstream_read(
            target="pkg/tests/test_layout.py::test_header_rows",
            body=(
                "def test_header_rows():\n"
                "    assert reader.parse_rows(lines)[0] == 'name'\n"
            ),
        ))

    def test_collect_layout_downstream_targets_does_not_count_unrelated_test_path(self) -> None:
        targets = _collect_layout_downstream_targets(
            [
                {
                    "target": "pkg/layout.py::LayoutWriter.__init__",
                    "body": "def __init__(self, header_rows=None):\n    self.header_rows = header_rows\n",
                },
                {
                    "target": "pkg/tests/test_api.py::test_anything",
                    "body": "def test_anything():\n    assert helper(value)\n",
                },
            ],
            entrypoint_targets=["pkg/layout.py::LayoutWriter.__init__"],
        )

        self.assertEqual(targets, [])

    def test_autocode_command_can_read_task_from_file(self) -> None:
        task_file = Path("E:/tmp/output/attempt3-task.txt")

        command = _build_autocode_command_with_steps(
            self._make_config(),
            Path("E:/tmp/repo"),
            "very long task text",
            max_steps=20,
            task_file=task_file,
        )

        self.assertIn("--task-file", command)
        self.assertIn(str(task_file), command)
        self.assertEqual(command[command.index("--task-file") + 1], str(task_file))
        self.assertNotIn("very long task text", command)

    def test_patch_change_observability_classifies_test_only_and_mixed_files(self) -> None:
        self.assertEqual(
            _build_patch_change_observability(["tests/test_api.py"]),
            {
                "test_only_patch": True,
                "implementation_changed": False,
                "test_files_changed": ["tests/test_api.py"],
                "implementation_files_changed": [],
            },
        )
        self.assertEqual(
            _build_patch_change_observability(["src/api.py", "tests/test_api.py"]),
            {
                "test_only_patch": False,
                "implementation_changed": True,
                "test_files_changed": ["tests/test_api.py"],
                "implementation_files_changed": ["src/api.py"],
            },
        )
        self.assertEqual(
            _build_patch_change_observability(["docs/readme.rst"]),
            {
                "test_only_patch": False,
                "implementation_changed": False,
                "test_files_changed": [],
                "implementation_files_changed": [],
            },
        )

    def test_run_single_instance_records_test_only_patch_observability(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            session_path = repo_path / ".auto-code" / "sessions" / "attempt1.json"
            self._write_session_file(
                session_path,
                task_status="completed",
                final_verdict_status="passed",
                final_summary="Updated regression coverage.",
                changed_files=["tests/test_issue.py"],
            )
            process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session_path}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/tests/test_issue.py b/tests/test_issue.py\n"
                "--- a/tests/test_issue.py\n"
                "+++ b/tests/test_issue.py\n"
                "@@\n"
                "+def test_issue():\n"
                "+    assert True\n"
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["prediction_submitted"])
        self.assertTrue(result["test_only_patch"])
        self.assertFalse(result["implementation_changed"])
        self.assertEqual(result["test_files_changed"], ["tests/test_issue.py"])
        self.assertEqual(result["implementation_files_changed"], [])

    def test_autocode_command_appends_extra_experiment_args(self) -> None:
        config = self._make_config()
        config.extra_auto_code_args.extend([
            "--context-compaction-mode",
            "focused",
            "--context-max-files",
            "12",
        ])

        command = _build_autocode_command_with_steps(
            config,
            Path("E:/tmp/repo"),
            "task",
            max_steps=20,
        )

        self.assertEqual(command[-4:], [
            "--context-compaction-mode",
            "focused",
            "--context-max-files",
            "12",
        ])

    def _make_config(self) -> WrapperConfig:
        return WrapperConfig(
            node_executable="node",
            auto_code_entry="dist/index.js",
            model_name_or_path="auto-code+test",
            default_agent_mode="single",
            default_verify_mode="auto",
            default_approval_mode="always",
            default_provider="openai-compatible",
            default_max_steps=12,
            default_max_recovery_steps=None,
            max_attempts=3,
            pre_submit_python_executable="python",
            auto_pre_submit_verification=False,
            auto_pre_submit_include_pass_to_pass=False,
            auto_pre_submit_max_commands=2,
            auto_pre_submit_runner="local",
            pre_submit_wsl_distro="Ubuntu-24.04",
            pre_submit_docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
            pre_submit_docker_setup_command="",
            pre_submit_apply_test_patch=False,
            auto_pre_submit_warm_instance_image_on_missing=True,
            pre_submit_dataset_name="SWE-bench/SWE-bench_Lite",
            pre_submit_dataset_split="test",
            pre_submit_image_namespace=None,
            pre_submit_instance_image_tag="latest",
            pre_submit_env_image_tag="latest",
            reject_pre_submit_environment_failures=False,
            reject_removed_python_definitions=False,
            retry_on_no_patch=True,
            retry_on_patch_acceptance_failure=True,
            retry_max_steps_increment=8,
            required_env=[],
        )

    def _make_spec(self, repo_path: Path) -> InstanceSpec:
        return InstanceSpec(
            instance_id="repo__issue",
            repo_path=str(repo_path),
            problem_statement="Fix the issue.",
        )

    def test_initial_structured_retry_target_from_spec_is_in_first_attempt_task(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            session_path = repo_path / ".auto-code" / "sessions" / "attempt1.json"
            self._write_session_file(
                session_path,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session_path}\n",
                stderr="",
            )
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return process

            retry_target = {
                "schema_version": 2,
                "primary_repair_target": {
                    "retry_mode": "official_verification_failure_repair",
                    "focus_files": ["pkg/core.py"],
                    "repair_target": {
                        "kind": "official_verification_failure",
                        "path": "pkg/core.py",
                        "function": "Widget.convert",
                    },
                },
                "secondary_constraints": [],
                "all_retry_modes": ["official_verification_failure_repair"],
                "retry_mode": "official_verification_failure_repair",
                "must_do_first": [
                    "reread_exact_python_symbol_body",
                    "create_minimal_write_tool_diff",
                ],
                "must_not_do": [
                    "verification_before_edit",
                    "final_without_write_tool",
                ],
                "only_after_diff_exists": [
                    "run_available_narrow_check",
                    "emit_final_summary",
                ],
            }
            spec = InstanceSpec(
                instance_id="repo__issue",
                repo_path=str(repo_path),
                problem_statement="Fix the issue.",
                structured_retry_target=retry_target,
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value="",
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["attempt_count"], 1)
        self.assertEqual(len(tasks), 1)
        self.assertIn("Wrapper structured retry target:", tasks[0])
        self.assertIn("WRAPPER_STRUCTURED_RETRY_TARGET_JSON:", tasks[0])
        self.assertIn('"retry_mode":"official_verification_failure_repair"', tasks[0])
        self.assertEqual(
            result["spec"]["structured_retry_target"]["retry_mode"],
            "official_verification_failure_repair",
        )

    def _write_session_file(
        self,
        path: Path,
        *,
        task_status: str,
        final_verdict_status: str | None,
        final_summary: str | None,
        changed_files: list[str],
        raw_events: list[dict[str, object]] | None = None,
        tool_observability: dict[str, object] | None = None,
        failure_telemetry: dict[str, object] | None = None,
    ) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        events = list(raw_events or [])
        has_write_event = any(
            isinstance(event, dict)
            and isinstance(event.get("toolCall"), dict)
            and event["toolCall"].get("toolName") in {
                "apply_patch",
                "replace_range",
                "write_file",
            }
            for event in events
        )
        if changed_files and not has_write_event:
            events.append({
                "role": "tool",
                "toolResultOk": True,
                "toolCall": {
                    "toolName": "replace_range",
                    "args": {"path": changed_files[0]},
                },
                "changeLedgerEntry": {
                    "kind": "replace_range",
                    "executionStatus": "succeeded",
                    "affectedFiles": changed_files,
                    "fileChanges": [
                        {"path": path}
                        for path in changed_files
                    ],
                },
                "content": "Tool replace_range\nResult:\nPATCHED " + changed_files[0] + "\n",
            })
        payload = {
            "taskRun": {
                "status": task_status,
                "finalSummary": final_summary,
                "finalVerdict": {
                    "status": final_verdict_status,
                    "summary": final_summary,
                    "changedFiles": changed_files,
                },
                "toolObservability": tool_observability,
                "failureTelemetry": failure_telemetry,
            },
            "events": events,
        }
        path.write_text(json.dumps(payload), encoding="utf-8")

    def test_run_single_instance_cleans_stale_workspace_diff_before_attempt(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            subprocess.run(["git", "init"], cwd=repo_path, check=True, capture_output=True)
            subprocess.run(
                ["git", "config", "user.email", "test@example.com"],
                cwd=repo_path,
                check=True,
                capture_output=True,
            )
            subprocess.run(
                ["git", "config", "user.name", "Test User"],
                cwd=repo_path,
                check=True,
                capture_output=True,
            )
            source_path = repo_path / "src" / "foo.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("VALUE = 1\n", encoding="utf-8")
            subprocess.run(["git", "add", "src/foo.py"], cwd=repo_path, check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "initial"], cwd=repo_path, check=True, capture_output=True)
            source_path.write_text("VALUE = 999\n", encoding="utf-8")

            output_dir = temp_root / "output"
            session1 = repo_path / ".auto-code" / "sessions" / "attempt1.json"

            def fake_run_autocode_process(
                _config: WrapperConfig,
                _repo_path: Path,
                _task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ) -> subprocess.CompletedProcess[str]:
                self._write_session_file(
                    session1,
                    task_status="failed",
                    final_verdict_status=None,
                    final_summary=None,
                    changed_files=[],
                    raw_events=[
                        {
                            "role": "tool",
                            "toolResultOk": True,
                            "toolCall": {
                                "toolName": "read_file",
                                "args": {"path": "src/foo.py"},
                            },
                            "content": "Tool read_file\nResult:\nFILE src/foo.py\n",
                        },
                    ],
                )
                return subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session1}\n",
                    stderr="",
                )

            config = self._make_config()
            config.max_attempts = 1
            with patch(
                "scripts.swebench_wrapper.run_instance._run_autocode_process",
                side_effect=fake_run_autocode_process,
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

            self.assertTrue(result["initial_workspace_cleaned"])
            self.assertEqual(result["initial_workspace_dirty_files"], ["src/foo.py"])
            self.assertEqual(source_path.read_text(encoding="utf-8"), "VALUE = 1\n")
            self.assertEqual(result["patch_candidate_status"], "missing")
            self.assertIsNone(result["prediction_record"])
            self.assertFalse((output_dir / "patch.diff").exists())

    def test_run_single_instance_reports_accepted_patch_blocked_by_environment_verification(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = self._make_spec(repo_path)
            spec.pre_submit_verification_commands = ["python -m pytest tests/test_target.py"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=4,
                        stdout="",
                        stderr="ModuleNotFoundError: No module named 'hypothesis'\n",
                    ),
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["status"], "resolved")
        self.assertEqual(result["wrapper_outcome"], "prediction_emitted")
        self.assertTrue(result["patch_accepted"])
        self.assertEqual(result["patch_candidate_status"], "accepted")
        self.assertEqual(result["local_verification_status"], "environment_blocked")
        self.assertEqual(result["semantic_confidence"], "unknown")
        self.assertIsNone(result["official_status"])
        self.assertEqual(
            result["latest_attempt_local_verification_status"],
            "environment_blocked",
        )
        self.assertEqual(
            result["attempt_logs"][0]["local_verification_status"],
            "environment_blocked",
        )

    def test_run_single_instance_reports_layout_semantic_inspection_observability(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/layout.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/parser.py",
                                "symbol": "LayoutReader._parse_rows",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_layout.py",
                                "startLine": 1,
                                "endLine": 40,
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/layout.py b/pkg/layout.py\n"
                "--- a/pkg/layout.py\n"
                "+++ b/pkg/layout.py\n"
                "@@\n"
                "-HEADER_ROWS = 0\n"
                "+HEADER_ROWS = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "cross_target_read_observed",
        )
        self.assertEqual(
            result["attempt_logs"][0]["layout_closure_observability_status"],
            "cross_target_read_observed",
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["read_file_paths"],
            [
                "pkg/layout.py",
                "pkg/parser.py",
                "pkg/tests/test_layout.py",
            ],
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["python_symbol_reads"],
            [
                {"path": "pkg/layout.py", "symbol": "LayoutWriter.__init__"},
                {"path": "pkg/parser.py", "symbol": "LayoutReader._parse_rows"},
            ],
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["test_related_read_observed"]
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )
        self.assertEqual(
            result["attempt_logs"][0]["semantic_inspection_observability"]["read_file_paths"],
            [
                "pkg/layout.py",
                "pkg/parser.py",
                "pkg/tests/test_layout.py",
            ],
        )

    def test_run_single_instance_recognizes_line_range_layout_entrypoint_and_downstream_reads(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/fixedwidth.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "class LayoutWriter:\n"
                            "    def __init__(self, header_rows=None):\n"
                            "        super().__init__(header_rows=header_rows)\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "startLine": 35,
                                "endLine": 70,
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "header_rows = getattr(self, 'header_rows', ['name'])\n"
                            "self.data.start_line = len(header_rows)\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/fixedwidth.py",
                                "startLine": 90,
                                "endLine": 170,
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/fixedwidth.py b/pkg/fixedwidth.py\n"
                "--- a/pkg/fixedwidth.py\n"
                "+++ b/pkg/fixedwidth.py\n"
                "@@\n"
                "-HEADER_ROWS = 0\n"
                "+HEADER_ROWS = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "cross_target_read_observed",
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["layout_entrypoint_targets"],
            ["pkg/layout.py:35-70"],
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["layout_downstream_targets"],
            ["pkg/fixedwidth.py:90-170"],
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )

    def test_run_single_instance_reports_layout_semantic_closure_gap_diagnostic(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/layout.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/layout.py b/pkg/layout.py\n"
                "--- a/pkg/layout.py\n"
                "+++ b/pkg/layout.py\n"
                "@@\n"
                "-HEADER_ROWS = 0\n"
                "+HEADER_ROWS = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "layout_semantic_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )
        self.assertEqual(result["wrapper_outcome"], "prediction_emitted")
        self.assertTrue(result["prediction_emitted"])
        self.assertIn("layout_semantic_closure_gap", result["diagnostic_flags"])
        diagnostic = next(
            diagnostic
            for diagnostic in result["agent_diagnostics"]
            if diagnostic["kind"] == "layout_semantic_closure_gap"
        )
        self.assertEqual(diagnostic["observed_status"], "single_read_target_only")
        self.assertEqual(diagnostic["read_file_paths"], ["pkg/layout.py"])
        self.assertEqual(
            diagnostic["python_symbol_reads"],
            [{"path": "pkg/layout.py", "symbol": "LayoutWriter.__init__"}],
        )
        self.assertEqual(
            result["attempt_logs"][0]["layout_closure_observability_status"],
            "single_read_target_only",
        )

    def test_run_single_instance_does_not_veto_layout_gap_when_semantic_gate_is_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/layout.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/layout.py b/pkg/layout.py\n"
                "--- a/pkg/layout.py\n"
                "+++ b/pkg/layout.py\n"
                "@@\n"
                "-HEADER_ROWS = 0\n"
                "+HEADER_ROWS = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "unavailable")
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertEqual(result["patch_candidate_status"], "accepted")
        self.assertNotIn(
            "layout_semantic_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )
        self.assertTrue(any(
            diagnostic["kind"] == "layout_semantic_closure_gap"
            for diagnostic in result["agent_diagnostics"]
        ))

    def test_run_single_instance_does_not_treat_same_file_layout_reads_as_cross_target(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/layout.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter._emit_rows",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/layout.py b/pkg/layout.py\n"
                "--- a/pkg/layout.py\n"
                "+++ b/pkg/layout.py\n"
                "@@\n"
                "-HEADER_ROWS = 0\n"
                "+HEADER_ROWS = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "single_read_target_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "layout_semantic_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_does_not_treat_downstream_parser_plus_test_as_layout_entrypoint(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/parser.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/parser.py",
                                "symbol": "LayoutReader._parse_rows",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_layout.py",
                                "symbol": "test_header_rows",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/parser.py b/pkg/parser.py\n"
                "--- a/pkg/parser.py\n"
                "+++ b/pkg/parser.py\n"
                "@@\n"
                "-ROW_OFFSET = 0\n"
                "+ROW_OFFSET = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "single_read_target_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "layout_semantic_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_accepts_layout_entrypoint_plus_downstream_parser_even_when_patch_is_downstream_only(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/parser.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/parser.py",
                                "symbol": "LayoutReader._parse_rows",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/parser.py b/pkg/parser.py\n"
                "--- a/pkg/parser.py\n"
                "+++ b/pkg/parser.py\n"
                "@@\n"
                "-ROW_OFFSET = 0\n"
                "+ROW_OFFSET = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "cross_target_read_observed",
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")

    def test_run_single_instance_does_not_count_post_edit_layout_reads_as_cross_target(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/parser.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool replace_range\nResult:\nPATCHED pkg/parser.py",
                        "toolCall": {
                            "toolName": "replace_range",
                            "args": {
                                "path": "pkg/parser.py",
                                "startLine": 10,
                                "endLine": 12,
                                "content": "ROW_OFFSET = 1",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/parser.py",
                                "symbol": "LayoutReader._parse_rows",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/parser.py b/pkg/parser.py\n"
                "--- a/pkg/parser.py\n"
                "+++ b/pkg/parser.py\n"
                "@@\n"
                "-ROW_OFFSET = 0\n"
                "+ROW_OFFSET = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "single_read_target_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["distinct_read_targets"],
            ["pkg/layout.py::LayoutWriter.__init__"],
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "layout_semantic_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_does_not_count_failed_layout_read_as_closure_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/parser.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": False,
                        "content": (
                            "Tool read_file\n"
                            "ERROR:\n"
                            "Python symbol not found in pkg/layout.py: LayoutWriter.__init__\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def _parse_rows(lines):\n"
                            "    row_offset = 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/parser.py",
                                "symbol": "LayoutReader._parse_rows",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/parser.py b/pkg/parser.py\n"
                "--- a/pkg/parser.py\n"
                "+++ b/pkg/parser.py\n"
                "@@\n"
                "-ROW_OFFSET = 0\n"
                "+ROW_OFFSET = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["layout_closure_observability_status"],
            "single_read_target_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["cross_target_read_observed"]
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["distinct_read_targets"],
            ["pkg/parser.py::LayoutReader._parse_rows"],
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "layout_semantic_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_records_layout_semantic_closure_gap_as_shadow_warning(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            test_file = repo_path / "pkg" / "tests" / "test_layout.py"
            test_file.parent.mkdir(parents=True)
            test_file.write_text(
                "def test_header_rows():\n"
                "    assert True\n",
                encoding="utf-8",
            )
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/layout.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                ],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/layout.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/parser.py",
                                "symbol": "LayoutReader._parse_rows",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/layout.py b/pkg/layout.py\n"
                "--- a/pkg/layout.py\n"
                "+++ b/pkg/layout.py\n"
                "@@\n"
                "-HEADER_ROWS = 0\n"
                "+HEADER_ROWS = 1\n"
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
                fail_to_pass=[
                    "pkg/tests/test_layout.py::test_header_rows",
                ],
            )
            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["attempt_count"], 1)
        self.assertEqual(result["selected_attempt"], 1)
        self.assertEqual(result["status"], "resolved")
        self.assertEqual(
            result["attempt_logs"][0]["layout_closure_observability_status"],
            "single_read_target_only",
        )
        self.assertEqual(
            result["attempt_logs"][0]["patch_candidate_status"],
            "accepted",
        )
        self.assertEqual(result["patch_acceptance_errors"], [])
        self.assertTrue(result["patch_acceptance_hard_passed"])
        self.assertTrue(result["patch_acceptance_shadow_only"])
        self.assertTrue(result["prediction_submitted"])
        self.assertEqual(result["hard_gate_count"], 0)
        self.assertEqual(result["shadow_warning_count"], 1)
        self.assertEqual(result["shadow_gate_count"], 1)
        self.assertTrue(
            result["patch_acceptance_shadow_warnings"][0].startswith(
                "layout_semantic_closure_gap:"
            )
        )

    def test_run_single_instance_reports_multi_entry_api_observability(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def normalize_value(value):\n"
                            "    return value\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/api.py",
                                "symbol": "normalize_value",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_list_input():\n"
                            "    assert normalize_value([1, 2]) == [1, 2]\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_list_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "multi_form_read_observed",
        )
        self.assertEqual(
            result["attempt_logs"][0]["api_matrix_observability_status"],
            "multi_form_read_observed",
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["distinct_read_targets"],
            [
                "pkg/api.py::normalize_value",
                "pkg/tests/test_api.py::test_scalar_input",
                "pkg/tests/test_api.py::test_list_input",
            ],
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["test_related_read_targets"],
            [
                "pkg/tests/test_api.py::test_scalar_input",
                "pkg/tests/test_api.py::test_list_input",
            ],
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(
            result["attempt_logs"][0]["semantic_inspection_observability"]["test_related_read_targets"],
            [
                "pkg/tests/test_api.py::test_scalar_input",
                "pkg/tests/test_api.py::test_list_input",
            ],
        )

    def test_run_single_instance_counts_single_behavior_matrix_read_with_multiple_forms_as_multi_form(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_zero_size_input():\n"
                            "    list_value = []\n"
                            "    array_value = np.array([])\n"
                            "    assert normalize_value(list_value) == []\n"
                            "    assert normalize_value(array_value).size == 0\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_zero_size_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "multi_form_read_observed",
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")

    def test_run_single_instance_recognizes_singular_plural_behavior_matrix_content(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_singular_and_plural_inputs():\n"
                            "    singular_value = item\n"
                            "    plural_values = [item, item]\n"
                            "    assert normalize_value(singular_value) == item\n"
                            "    assert normalize_value(plural_values) == [item, item]\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_singular_and_plural_inputs",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so singular and plural input forms honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling singular/plural forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "multi_form_read_observed",
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["matched_multi_entry_form_tags"],
            ["singular", "plural"],
        )
        self.assertTrue(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")

    def test_run_single_instance_reports_multi_entry_api_closure_gap_diagnostic(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def normalize_value(value):\n"
                            "    return value\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/api.py",
                                "symbol": "normalize_value",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "multi_entry_api_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )
        self.assertEqual(result["wrapper_outcome"], "prediction_emitted")
        self.assertTrue(result["prediction_emitted"])
        self.assertIn("multi_entry_api_closure_gap", result["diagnostic_flags"])
        diagnostic = next(
            diagnostic
            for diagnostic in result["agent_diagnostics"]
            if diagnostic["kind"] == "multi_entry_api_closure_gap"
        )
        self.assertEqual(diagnostic["observed_status"], "single_form_only")
        self.assertEqual(
            diagnostic["distinct_read_targets"],
            [
                "pkg/api.py::normalize_value",
                "pkg/tests/test_api.py::test_scalar_input",
            ],
        )
        self.assertEqual(
            diagnostic["test_related_read_targets"],
            ["pkg/tests/test_api.py::test_scalar_input"],
        )
        self.assertEqual(
            result["attempt_logs"][0]["api_matrix_observability_status"],
            "single_form_only",
        )

    def test_run_single_instance_does_not_veto_multi_entry_gap_after_passing_pre_submit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="completed",
                final_verdict_status="passed",
                final_summary="Verification command succeeded.",
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
                pre_submit_verification_commands=[
                    "python -m pytest tests/test_api.py::test_scalar_input"
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=0,
                        stdout="1 passed\n",
                        stderr="",
                    ),
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "issue_repro_backed")
        self.assertEqual(result["local_verification_status"], "passed")
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertEqual(result["patch_candidate_status"], "accepted")
        self.assertNotIn(
            "multi_entry_api_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )
        self.assertTrue(any(
            diagnostic["kind"] == "multi_entry_api_closure_gap"
            for diagnostic in result["agent_diagnostics"]
        ))

    def test_run_single_instance_does_not_treat_unrelated_test_reads_as_multi_form(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def normalize_value(value):\n"
                            "    return value\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/api.py",
                                "symbol": "normalize_value",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_alpha_input():\n"
                            "    assert helper(value)\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_alpha_input",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_beta_input():\n"
                            "    assert helper(value)\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_beta_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "single_form_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "multi_entry_api_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_does_not_treat_single_target_with_multiple_form_tokens_as_multi_form(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/array_list_api.py",
                                "symbol": "normalize_value",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "single_form_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "multi_entry_api_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_does_not_count_post_edit_multi_form_reads(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Tool replace_range\nResult:\nPATCHED pkg/api.py",
                        "toolCall": {
                            "toolName": "replace_range",
                            "args": {
                                "path": "pkg/api.py",
                                "startLine": 10,
                                "endLine": 12,
                                "content": "VALUE = 2",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_list_input():\n"
                            "    assert normalize_value([1, 2]) == [1, 2]\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_list_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "single_form_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["distinct_read_targets"],
            ["pkg/tests/test_api.py::test_scalar_input"],
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "multi_entry_api_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_does_not_count_failed_multi_form_read_as_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "toolResultOk": False,
                        "content": (
                            "Tool read_file\n"
                            "ERROR:\n"
                            "Python symbol not found in pkg/tests/test_api.py: test_list_input\n"
                            "list array forms mentioned here should not count\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_list_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(
            result["api_matrix_observability_status"],
            "single_form_only",
        )
        self.assertFalse(
            result["semantic_inspection_observability"]["multi_form_read_observed"]
        )
        self.assertEqual(
            result["semantic_inspection_observability"]["distinct_read_targets"],
            ["pkg/tests/test_api.py::test_scalar_input"],
        )
        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertNotIn(
            "multi_entry_api_closure_gap:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_no_patch_attempt_does_not_report_semantic_closure_patch_rejection(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            test_file = repo_path / "pkg" / "tests" / "test_api.py"
            test_file.parent.mkdir(parents=True)
            test_file.write_text(
                "def test_scalar_input():\n"
                "    assert True\n"
                "\n"
                "def test_list_input():\n"
                "    assert True\n",
                encoding="utf-8",
            )
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/layout.py",
                                "symbol": "LayoutWriter.__init__",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            spec = InstanceSpec(
                instance_id="repo__layout",
                repo_path=str(repo_path),
                problem_statement=(
                    "Add a new option that changes emitted table layout and row offsets when parsing."
                ),
                verified_findings=[
                    "The new option changes row offsets that downstream readers still assume are fixed.",
                ],
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value="",
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["patch_candidate_status"], "missing")
        self.assertFalse(
            any(
                error.startswith("layout_semantic_closure_gap:")
                or error.startswith("multi_entry_api_closure_gap:")
                for error in result["patch_acceptance_errors"]
            )
        )

    def test_run_single_instance_records_multi_entry_api_closure_gap_as_shadow_warning(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            test_file = repo_path / "pkg" / "tests" / "test_api.py"
            test_file.parent.mkdir(parents=True)
            test_file.write_text(
                "def test_scalar_input():\n"
                "    assert True\n"
                "\n"
                "def test_list_input():\n"
                "    assert True\n",
                encoding="utf-8",
            )
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/api.py",
                                "symbol": "normalize_value",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                ],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["pkg/api.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Tool read_file\nResult:\n...",
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/api.py",
                                "symbol": "normalize_value",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_scalar_input():\n"
                            "    assert normalize_value(1) == 1\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_scalar_input",
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "content": (
                            "Tool read_file\nResult:\n"
                            "def test_list_input():\n"
                            "    assert normalize_value([1, 2]) == [1, 2]\n"
                        ),
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "pkg/tests/test_api.py",
                                "symbol": "test_list_input",
                            },
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/pkg/api.py b/pkg/api.py\n"
                "--- a/pkg/api.py\n"
                "+++ b/pkg/api.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = InstanceSpec(
                instance_id="repo__matrix",
                repo_path=str(repo_path),
                problem_statement=(
                    "Fix the API so list, array, and scalar input forms all honor the same contract."
                ),
                verified_findings=[
                    "One visible input representation was fixed, but sibling forms remain uncovered.",
                ],
                fail_to_pass=[
                    "pkg/tests/test_api.py::test_scalar_input",
                ],
            )
            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["attempt_count"], 1)
        self.assertEqual(result["selected_attempt"], 1)
        self.assertEqual(result["status"], "resolved")
        self.assertEqual(
            result["attempt_logs"][0]["api_matrix_observability_status"],
            "single_form_only",
        )
        self.assertEqual(
            result["attempt_logs"][0]["patch_candidate_status"],
            "accepted",
        )
        self.assertEqual(result["patch_acceptance_errors"], [])
        self.assertTrue(result["patch_acceptance_hard_passed"])
        self.assertTrue(result["patch_acceptance_shadow_only"])
        self.assertTrue(result["prediction_submitted"])
        self.assertEqual(result["hard_gate_count"], 0)
        self.assertEqual(result["shadow_warning_count"], 1)
        self.assertEqual(result["shadow_gate_count"], 1)
        self.assertTrue(
            result["patch_acceptance_shadow_warnings"][0].startswith(
                "multi_entry_api_closure_gap:"
            )
        )

    def test_run_single_instance_reports_locally_supported_patch_when_verification_passes(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="completed",
                final_verdict_status="passed",
                final_summary="Verification command succeeded.",
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = self._make_spec(repo_path)
            spec.pre_submit_verification_commands = ["python -m pytest tests/test_target.py"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=0,
                        stdout="1 passed\n",
                        stderr="",
                    ),
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["patch_candidate_status"], "accepted")
        self.assertEqual(result["local_verification_status"], "passed")
        self.assertEqual(result["semantic_confidence"], "locally_supported")
        self.assertIsNone(result["official_status"])

    def test_run_single_instance_reports_known_failed_patch_when_verification_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = self._make_spec(repo_path)
            spec.pre_submit_verification_commands = ["python -m pytest tests/test_target.py::test_target"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=1,
                        stdout=(
                            "collected 1 item\n"
                            "FAILED tests/test_target.py::test_target\n"
                            "E   AssertionError: expected fixed behavior\n"
                        ),
                        stderr="",
                    ),
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["status"], "rejected_patch")
        self.assertEqual(result["patch_candidate_status"], "rejected")
        self.assertEqual(result["local_verification_status"], "failed")
        self.assertEqual(result["semantic_confidence"], "known_failed")
        self.assertIsNone(result["official_status"])

    def test_run_single_instance_reports_promoted_environment_failure_as_failed_verification(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            spec = self._make_spec(repo_path)
            spec.pre_submit_verification_commands = ["python -m pytest tests/test_target.py::test_target"]
            spec.fail_to_pass = ["tests/test_target.py::test_target"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        args=["python", "-m", "pytest"],
                        returncode=1,
                        stdout=(
                            "collected 1 item\n"
                            "FAILED tests/test_target.py::test_target\n"
                            "E   AssertionError: expected fixed behavior\n"
                        ),
                        stderr="ModuleNotFoundError: No module named 'asgiref'\n",
                    ),
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["status"], "rejected_patch")
        self.assertEqual(result["patch_candidate_status"], "rejected")
        self.assertEqual(result["local_verification_status"], "failed")
        self.assertEqual(result["semantic_confidence"], "known_failed")
        self.assertIsNone(result["official_status"])

    def test_run_single_instance_reports_missing_patch_candidate_when_no_diff_exists(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value="",
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["patch_candidate_status"], "missing")
        self.assertEqual(result["local_verification_status"], "not_run")
        self.assertEqual(result["semantic_confidence"], "unknown")
        self.assertIsNone(result["official_status"])

    def test_run_single_instance_rejects_patch_without_write_tool_provenance(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary=None,
                changed_files=[],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {"path": "src/foo.py"},
                        },
                        "content": "Tool read_file\nResult:\nFILE src/foo.py\n",
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["status"], "rejected_patch")
        self.assertEqual(result["patch_candidate_status"], "rejected")
        self.assertFalse(result["prediction_emitted"])
        self.assertIn(
            "patch_without_write_tool_provenance: src/foo.py | write_evidence_files: <none>",
            result["patch_acceptance_errors"],
        )
        self.assertIn("patch_without_write_tool_provenance", result["diagnostic_flags"])
        self.assertEqual(result["patch_write_evidence_files"], [])
        self.assertEqual(result["attempt_logs"][0]["patch_write_evidence_files"], [])

    def test_run_single_instance_reports_export_error_patch_candidate_status(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=RuntimeError("git diff failed"),
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["status"], "wrapper_error")
        self.assertEqual(result["patch_candidate_status"], "export_error")
        self.assertEqual(result["local_verification_status"], "not_run")
        self.assertEqual(result["semantic_confidence"], "unknown")
        self.assertIsNone(result["official_status"])
        self.assertEqual(
            result["attempt_logs"][0]["patch_candidate_status"],
            "export_error",
        )

    def test_run_single_instance_preserves_attempt1_patch_and_metadata_when_retry_patch_export_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Required verification command was not executed: python -m pytest -xvs tests/foo.py::test_target",
                changed_files=["src/foo.py"],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=7,
                stdout=f"Session saved to {session2}\n",
                stderr=(
                    "Task failed:\n"
                    "Model network request failed for provider \"auto-code\" model"
                    " \"doubao-seed-2.0-pro\" at https://ark.cn-beijing.volces.com:"
                    " The operation was aborted due to timeout\n"
                ),
            )

            def fake_reset_repo_workspace(path: Path) -> None:
                self.assertEqual(path, repo_path)
                if sessions_dir.exists():
                    for session_file in sessions_dir.glob("*.json"):
                        session_file.unlink()

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        "diff --git a/src/foo.py b/src/foo.py\n+patched\n",
                        RuntimeError("git diff failed with code 128"),
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    side_effect=fake_reset_repo_workspace,
                ),
            ):
                result = run_single_instance(
                    self._make_config(),
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["selected_attempt"], 1)
            self.assertEqual(result["latest_attempt"], 2)
            self.assertTrue(result["preserved_patch_from_earlier_attempt"])
            self.assertEqual(result["status"], "resolved")
            self.assertEqual(result["patch_candidate_status"], "accepted")
            self.assertEqual(result["local_verification_status"], "not_run")
            self.assertEqual(result["semantic_confidence"], "unknown")
            self.assertIsNone(result["official_status"])
            self.assertEqual(result["task_status"], "blocked")
            self.assertEqual(result["final_verdict_status"], "blocked")
            self.assertEqual(result["final_summary"], "Required verification command was not executed: python -m pytest -xvs tests/foo.py::test_target")
            self.assertEqual(result["changed_files"], ["src/foo.py"])
            self.assertEqual(result["stdout_path"], str(output_dir / "stdout.txt"))
            self.assertEqual(result["stderr_path"], str(output_dir / "stderr.txt"))
            self.assertEqual(
                result["agent_trace_path"],
                str(output_dir / "attempt1-agent-trace.jsonl"),
            )
            self.assertEqual(result["latest_attempt_stdout_path"], str(output_dir / "attempt2-stdout.txt"))
            self.assertEqual(result["latest_attempt_stderr_path"], str(output_dir / "attempt2-stderr.txt"))
            self.assertEqual(
                result["latest_attempt_agent_trace_path"],
                str(output_dir / "attempt2-agent-trace.jsonl"),
            )
            self.assertEqual(result["latest_attempt_returncode"], 7)
            self.assertEqual(result["latest_attempt_patch_error"], "git diff failed with code 128")
            self.assertEqual(result["latest_attempt_patch_candidate_status"], "export_error")
            self.assertEqual(result["latest_attempt_local_verification_status"], "not_run")
            self.assertEqual(result["latest_attempt_semantic_confidence"], "unknown")
            self.assertIsNone(result["latest_attempt_official_status"])
            self.assertIn("preserved_patch_from_earlier_attempt", result["diagnostic_flags"])
            self.assertEqual(
                result["prediction_record"]["model_patch"],
                "diff --git a/src/foo.py b/src/foo.py\n+patched\n",
            )
            self.assertEqual(result["attempt_logs"][0]["patch_candidate_status"], "accepted")
            self.assertEqual(
                result["attempt_logs"][0]["agent_trace_path"],
                str(output_dir / "attempt1-agent-trace.jsonl"),
            )
            self.assertEqual(result["attempt_logs"][0]["local_verification_status"], "not_run")
            self.assertEqual(result["attempt_logs"][0]["semantic_confidence"], "unknown")
            self.assertIsNone(result["attempt_logs"][0]["official_status"])
            self.assertEqual(result["attempt_logs"][1]["patch_candidate_status"], "export_error")
            self.assertEqual(
                result["attempt_logs"][1]["agent_trace_path"],
                str(output_dir / "attempt2-agent-trace.jsonl"),
            )
            self.assertEqual(result["attempt_logs"][1]["local_verification_status"], "not_run")
            self.assertEqual(result["attempt_logs"][1]["semantic_confidence"], "unknown")
            self.assertIsNone(result["attempt_logs"][1]["official_status"])

            patch_text = (output_dir / "patch.diff").read_text(encoding="utf-8")
            self.assertEqual(
                patch_text,
                "diff --git a/src/foo.py b/src/foo.py\n+patched\n",
            )

            selected_session_path = Path(result["session_path"])
            self.assertTrue(selected_session_path.exists())
            self.assertEqual(selected_session_path.parent, output_dir)
            self.assertEqual(selected_session_path.name, "attempt1-session.json")
            self.assertFalse(session1.exists())

    def test_run_single_instance_uses_latest_attempt_metadata_when_retry_produces_patch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/bar.py"],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=9,
                stdout=f"Session saved to {session1}\n",
                stderr="Task failed:\nAgent reached the step limit (12) without a final answer.\n",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        "",
                        "diff --git a/src/bar.py b/src/bar.py\n+patched-latest\n",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    self._make_config(),
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["selected_attempt"], 2)
            self.assertEqual(result["latest_attempt"], 2)
            self.assertFalse(result["preserved_patch_from_earlier_attempt"])
            self.assertEqual(result["status"], "resolved")
            self.assertEqual(result["stdout_path"], str(output_dir / "attempt2-stdout.txt"))
            self.assertEqual(result["stderr_path"], str(output_dir / "attempt2-stderr.txt"))
            self.assertEqual(result["session_path"], str(output_dir / "attempt2-session.json"))
            self.assertEqual(result["changed_files"], ["src/bar.py"])
            self.assertEqual(
                result["prediction_record"]["model_patch"],
                "diff --git a/src/bar.py b/src/bar.py\n+patched-latest\n",
            )

            patch_text = (output_dir / "patch.diff").read_text(encoding="utf-8")
            self.assertEqual(
                patch_text,
                "diff --git a/src/bar.py b/src/bar.py\n+patched-latest\n",
            )

    def test_run_single_instance_can_use_third_attempt_after_repeated_recoverable_failures(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            session3 = sessions_dir / "attempt3.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session3,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/fixed.py"],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=9,
                stdout=f"Session saved to {session1}\n",
                stderr="Task failed:\nAgent reached the step limit (12) without a final answer.\n",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=9,
                stdout=f"Session saved to {session2}\n",
                stderr="Task failed:\nAgent reached the step limit (20) without a final answer.\n",
            )
            attempt3_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session3}\n",
                stderr="",
            )

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process, attempt3_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        "",
                        "",
                        "diff --git a/src/fixed.py b/src/fixed.py\n+patched-third\n",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    self._make_config(),
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["attempt_count"], 3)
            self.assertEqual(result["selected_attempt"], 3)
            self.assertEqual(result["status"], "resolved")
            self.assertEqual(result["wrapper_outcome"], "prediction_emitted")
            self.assertTrue(result["prediction_emitted"])
            self.assertTrue(result["patch_accepted"])
            self.assertEqual(
                result["prediction_record"]["model_patch"],
                "diff --git a/src/fixed.py b/src/fixed.py\n+patched-third\n",
            )

    def test_run_single_instance_transport_retry_does_not_consume_semantic_attempt_budget(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            session3 = sessions_dir / "attempt3.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session3,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/fixed.py"],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=9,
                stdout=f"Session saved to {session1}\n",
                stderr="Task failed:\nAgent reached the step limit (12) without a final answer.\n",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr='Task failed:\nModel network request failed for provider "auto-code": fetch failed\n',
            )
            attempt3_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session3}\n",
                stderr="",
            )
            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process, attempt3_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        "",
                        "",
                        "diff --git a/src/fixed.py b/src/fixed.py\n+patched-after-transport\n",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["attempt_count"], 3)
            self.assertEqual(result["selected_attempt"], 3)
            self.assertEqual(result["status"], "resolved")
            self.assertEqual(result["semantic_attempt_count"], 2)
            self.assertEqual(result["semantic_attempts"], [1, 3])
            self.assertEqual(result["transport_attempt_count"], 1)
            self.assertEqual(result["transport_attempts"], [2])
            self.assertEqual(result["transport_only_attempt_count"], 1)
            self.assertEqual(result["transport_retry_count"], 1)
            self.assertEqual(result["model_transport_error_count"], 1)
            self.assertEqual(result["transport_only_error_count"], 1)
            self.assertEqual(result["model_transport_error_attempts"], [2])
            self.assertEqual(result["transport_only_error_attempts"], [2])
            self.assertFalse(result["transport_retry_exhausted"])
            self.assertEqual(result["latest_non_transport_attempt"], 3)
            self.assertEqual(result["attempt_logs"][0]["attempt_kind"], "semantic")
            self.assertEqual(result["attempt_logs"][1]["attempt_kind"], "transport_only")
            self.assertEqual(result["attempt_logs"][2]["attempt_kind"], "semantic")
            self.assertEqual(
                result["prediction_record"]["model_patch"],
                "diff --git a/src/fixed.py b/src/fixed.py\n+patched-after-transport\n",
            )

    def test_run_single_instance_uses_session_transport_telemetry_for_attempt_accounting(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
                failure_telemetry={"model_transport_error": True},
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/fixed.py"],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="Task failed:\nModel request failed for provider auto-code: upstream 500\n",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        "",
                        "diff --git a/src/fixed.py b/src/fixed.py\n+patched-after-telemetry-transport\n",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["attempt_count"], 2)
            self.assertEqual(result["semantic_attempt_count"], 1)
            self.assertEqual(result["semantic_attempts"], [2])
            self.assertEqual(result["transport_attempt_count"], 1)
            self.assertEqual(result["transport_attempts"], [1])
            self.assertEqual(result["transport_only_attempt_count"], 1)
            self.assertEqual(result["transport_only_error_attempts"], [1])
            self.assertEqual(result["attempt_logs"][0]["attempt_kind"], "transport_only")
            self.assertEqual(result["attempt_logs"][1]["attempt_kind"], "semantic")
            self.assertEqual(result["status"], "resolved")

    def test_run_single_instance_recovery_request_transport_retry_does_not_consume_semantic_attempt(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            recovery_gate_events = [
                {
                    "role": "tool",
                    "toolResultOk": True,
                    "toolCall": {
                        "toolName": "read_file",
                        "args": {"path": "src/foo.py", "symbol": "Foo.convert"},
                    },
                    "content": "Tool read_file\nResult:\nclass Foo:\n    pass\n",
                },
                {
                    "role": "tool",
                    "toolResultOk": False,
                    "content": (
                        "Tool final_write_evidence_gate\n"
                        "DIAGNOSTIC_JSON: "
                        '{"kind":"final_without_write_tool_evidence",'
                        '"action":"recover_before_final",'
                        '"trigger":"abandoned_change_after_post_inspection"}'
                    ),
                    "diagnostics": [
                        {
                            "kind": "final_without_write_tool_evidence",
                            "action": "recover_before_final",
                            "trigger": "abandoned_change_after_post_inspection",
                        }
                    ],
                },
            ]
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
                raw_events=recovery_gate_events,
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/fixed.py"],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr=(
                    'Task failed:\nModel network request failed for provider "auto-code" '
                    'model "gpt-5.4": The operation was aborted due to timeout\n'
                ),
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        "",
                        "diff --git a/src/fixed.py b/src/fixed.py\n+patched-after-recovery-transport\n",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["attempt_count"], 2)
            self.assertEqual(result["semantic_attempt_count"], 1)
            self.assertEqual(result["semantic_attempts"], [2])
            self.assertEqual(result["transport_attempts"], [1])
            self.assertEqual(result["transport_only_error_attempts"], [1])
            self.assertIn(
                "recovery_request_transport_error",
                result["attempt_logs"][0]["diagnostic_flags"],
            )
            self.assertTrue(
                result["attempt_logs"][0]["recovery_request_transport_error"]
            )
            self.assertEqual(result["attempt_logs"][0]["attempt_kind"], "transport_only")
            self.assertEqual(result["attempt_logs"][1]["attempt_kind"], "semantic")
            self.assertEqual(result["status"], "resolved")

    def test_run_single_instance_transport_retry_exhaustion_does_not_semantic_retry_loop(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            session3 = sessions_dir / "attempt3.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            self._write_session_file(
                session3,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )

            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=9,
                stdout=f"Session saved to {session1}\n",
                stderr="Task failed:\nAgent reached the step limit (12) without a final answer.\n",
            )
            transport_stderr = (
                'Task failed:\nModel network request failed for provider "auto-code": fetch failed\n'
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr=transport_stderr,
            )
            attempt3_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session3}\n",
                stderr=transport_stderr,
            )
            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=[attempt1_process, attempt2_process, attempt3_process],
                ) as run_process,
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", "", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(run_process.call_count, 3)
            self.assertEqual(result["attempt_count"], 3)
            self.assertEqual(result["latest_attempt"], 3)
            self.assertEqual(result["semantic_attempt_count"], 1)
            self.assertEqual(result["semantic_attempts"], [1])
            self.assertEqual(result["transport_attempt_count"], 2)
            self.assertEqual(result["transport_attempts"], [2, 3])
            self.assertEqual(result["transport_only_attempt_count"], 2)
            self.assertEqual(result["transport_retry_count"], 2)
            self.assertEqual(result["model_transport_error_attempts"], [2, 3])
            self.assertEqual(result["transport_only_error_attempts"], [2, 3])
            self.assertTrue(result["transport_retry_exhausted"])
            self.assertIsNone(result["prediction_record"])

    def test_patch_acceptance_retry_is_independent_from_no_patch_retry(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            source_path = repo_path / "src" / "foo.py"
            source_path.parent.mkdir(parents=True)
            source_path.write_text("def helper():\n    return 1\n", encoding="utf-8")
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return [attempt1_process, attempt2_process][len(tasks) - 1]

            config = self._make_config()
            config.retry_on_no_patch = False
            config.retry_on_patch_acceptance_failure = True
            config.reject_removed_python_definitions = True

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        (
                            "diff --git a/src/foo.py b/src/foo.py\n"
                            "@@\n"
                            "-def helper():\n"
                            "-    return 1\n"
                            "+VALUE = 2\n"
                        ),
                        "diff --git a/src/foo.py b/src/foo.py\n@@\n+VALUE = 2\n",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

            self.assertEqual(result["attempt_count"], 2)
            self.assertEqual(result["selected_attempt"], 2)
            self.assertEqual(result["status"], "resolved")
            self.assertEqual(len(tasks), 2)
            self.assertIsNone(result["structured_retry_target"])
            self.assertEqual(
                result["latest_structured_retry_target"]["primary_repair_target"]["retry_mode"],
                "restore_definition_boundaries",
            )
            self.assertEqual(
                result["attempt_logs"][0]["structured_retry_target"]["primary_repair_target"]["retry_mode"],
                "restore_definition_boundaries",
            )
            self.assertEqual(
                Path(result["task_path"]).name,
                "attempt2-task.txt",
            )
            self.assertEqual(
                Path(result["base_task_path"]).name,
                "task.txt",
            )
            self.assertEqual(
                Path(result["latest_attempt_task_path"]).name,
                "attempt2-task.txt",
            )
            self.assertEqual(
                Path(result["attempt_logs"][0]["task_path"]).name,
                "task.txt",
            )
            self.assertEqual(
                Path(result["attempt_logs"][1]["task_path"]).name,
                "attempt2-task.txt",
            )
            self.assertNotIn("Wrapper retry feedback", tasks[0])
            self.assertIn("Wrapper structured retry target:", tasks[1])
            self.assertIn("WRAPPER_STRUCTURED_RETRY_TARGET_JSON:", tasks[1])
            self.assertIn('"primary_repair_target":{"retry_mode":"restore_definition_boundaries"', tasks[1])
            self.assertIn('"must_do_first":[', tasks[1])
            self.assertIn('"must_not_do":[', tasks[1])
            self.assertIn('"only_after_diff_exists":[', tasks[1])
            self.assertIn("Wrapper retry feedback", tasks[1])
            self.assertIn("Use a surgical retry", tasks[1])
            self.assertIn("helper", tasks[1])
            self.assertIn("do not delete, rename, inline, or replace", tasks[1])

    def test_no_write_evidence_retry_injects_structured_retry_target(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Task appears to require a workspace change, but no write-tool evidence was produced.",
                changed_files=[],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return [attempt1_process, attempt2_process][len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        self.assertEqual(
            result["structured_retry_target"]["primary_repair_target"]["retry_mode"],
            "force_minimal_write_evidence",
        )
        self.assertEqual(
            result["latest_structured_retry_target"]["primary_repair_target"]["retry_mode"],
            "force_minimal_write_evidence",
        )
        self.assertEqual(result["structured_retry_target_attempt"], 1)
        self.assertIn("Wrapper structured retry target:", tasks[1])
        self.assertIn('"primary_repair_target":{"retry_mode":"force_minimal_write_evidence"', tasks[1])
        self.assertIn('"must_do_first":[', tasks[1])
        self.assertIn('"must_not_do":[', tasks[1])
        self.assertIn('"only_after_diff_exists":[', tasks[1])

    def test_verification_environment_failure_no_diff_retries_with_source_diff_target(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Required verification command was not executed.",
                changed_files=[],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": False,
                        "diagnostics": [
                            {
                                "kind": "verification_environment_failure",
                                "environment_failure_kind": "python_dependency_missing",
                                "missing_module": "asgiref",
                                "command_excerpt": (
                                    "python -m pytest -xvs "
                                    "tests/utils_tests/test_http.py::test_parsing_rfc850"
                                ),
                                "failure_excerpt": (
                                    "ModuleNotFoundError: No module named 'asgiref'"
                                ),
                            }
                        ],
                        "content": (
                            "Tool shell\n"
                            "Result:\n"
                            "ERROR:\n"
                            "ModuleNotFoundError: No module named 'asgiref'\n"
                        ),
                    }
                ],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return [attempt1_process, attempt2_process][len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        self.assertEqual(result["attempt_count"], 2)
        target = result["structured_retry_target"]
        self.assertEqual(
            target["primary_repair_target"]["retry_mode"],
            "verification_environment_guard",
        )
        self.assertEqual(
            target["must_do_first"],
            ["produce_source_diff_before_verification"],
        )
        self.assertIn("repeat_environment_blocked_command", target["must_not_do"])
        self.assertIn("unavailable_verification_before_edit", target["must_not_do"])
        self.assertIn("run_available_narrow_check", target["only_after_diff_exists"])
        self.assertIn("report_environment_blocker", target["only_after_diff_exists"])
        self.assertIn("Wrapper structured retry target:", tasks[1])
        self.assertIn('"retry_mode":"verification_environment_guard"', tasks[1])
        self.assertIn('"produce_source_diff_before_verification"', tasks[1])
        self.assertIn("Wrapper retry feedback", tasks[1])
        self.assertIn("First produce a non-empty source diff", tasks[1])
        self.assertIn("Unavailable verification command", tasks[1])

    def test_verification_environment_failure_gets_one_extra_retry_at_semantic_budget(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Local verification is unavailable.",
                changed_files=[],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": False,
                        "diagnostics": [
                            {
                                "kind": "verification_environment_failure",
                                "environment_failure_kind": "python_dependency_missing",
                                "missing_module": "asgiref",
                                "command_excerpt": (
                                    "python -m pytest -xvs "
                                    "tests/utils_tests/test_http.py::test_parsing_rfc850"
                                ),
                                "failure_excerpt": (
                                    "ModuleNotFoundError: No module named 'asgiref'"
                                ),
                            }
                        ],
                        "content": (
                            "Tool shell\n"
                            "Result:\n"
                            "ERROR:\n"
                            "ModuleNotFoundError: No module named 'asgiref'\n"
                        ),
                    }
                ],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return [attempt1_process, attempt2_process][len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        self.assertEqual(result["attempt_count"], 2)
        self.assertIn("Wrapper structured retry target:", tasks[1])
        self.assertIn('"retry_mode":"verification_environment_guard"', tasks[1])
        self.assertIn('"produce_source_diff_before_verification"', tasks[1])
        self.assertIn("First produce a non-empty source diff", tasks[1])
        self.assertEqual(result["structured_retry_target_attempts"], [1])
        self.assertEqual(result["structured_retry_target_consumed_attempts"], [1])
        self.assertEqual(result["structured_retry_target_unconsumed_attempts"], [])
        self.assertTrue(result["latest_structured_retry_target_consumed"])

    def test_pre_submit_environment_failure_no_patch_gets_extra_retry_at_semantic_budget(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Wrapper pre-submit verification could not run.",
                changed_files=[],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            pre_submit_environment_result = {
                "command": "python -m pytest tests/test_target.py::test_target",
                "returncode": 1,
                "failure_kind": "environment",
                "environment_failure_kind": "python_dependency_missing",
                "failure_summary": {
                    "output_excerpt": "ModuleNotFoundError: No module named 'asgiref'",
                },
            }
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return [attempt1_process, attempt2_process][len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._evaluate_patch_acceptance",
                    side_effect=[
                        ([], [pre_submit_environment_result]),
                        ([], []),
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        self.assertEqual(result["attempt_count"], 2)
        self.assertIn("Wrapper structured retry target:", tasks[1])
        self.assertIn('"retry_mode":"verification_environment_guard"', tasks[1])
        self.assertIn('"produce_source_diff_before_verification"', tasks[1])
        self.assertEqual(result["structured_retry_target_attempts"], [1])
        self.assertEqual(result["structured_retry_target_consumed_attempts"], [1])
        self.assertEqual(result["structured_retry_target_unconsumed_attempts"], [])
        self.assertTrue(result["latest_structured_retry_target_consumed"])

    def test_repeated_verification_environment_failure_extra_retry_only_once(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            environment_event = {
                "role": "tool",
                "toolResultOk": False,
                "diagnostics": [
                    {
                        "kind": "verification_environment_failure",
                        "environment_failure_kind": "python_dependency_missing",
                        "missing_module": "asgiref",
                        "command_excerpt": (
                            "python -m pytest -xvs "
                            "tests/utils_tests/test_http.py::test_parsing_rfc850"
                        ),
                        "failure_excerpt": (
                            "ModuleNotFoundError: No module named 'asgiref'"
                        ),
                    }
                ],
                "content": (
                    "Tool shell\n"
                    "Result:\n"
                    "ERROR:\n"
                    "ModuleNotFoundError: No module named 'asgiref'\n"
                ),
            }
            for session in [session1, session2]:
                self._write_session_file(
                    session,
                    task_status="blocked",
                    final_verdict_status="blocked",
                    final_summary="Local verification is unavailable.",
                    changed_files=[],
                    raw_events=[environment_event],
                )
            processes = [
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session1}\n",
                    stderr="",
                ),
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session2}\n",
                    stderr="",
                ),
            ]
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return processes[len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        self.assertEqual(result["attempt_count"], 2)
        self.assertEqual(result["structured_retry_target_attempts"], [1, 2])
        self.assertEqual(result["structured_retry_target_consumed_attempts"], [1])
        self.assertEqual(result["structured_retry_target_unconsumed_attempts"], [2])
        self.assertFalse(result["latest_structured_retry_target_consumed"])

    def test_multi_constraint_retry_target_integration_injects_stable_priority_lists(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Task appears to require a workspace change, but no write-tool evidence was produced.",
                changed_files=[],
                raw_events=[
                    {
                        "diagnostics": [
                            {
                                "kind": "python_edit_safety_violation",
                                "reason": "introduced_python_syntax_error",
                                "path": "astropy/modeling/separable.py",
                                "startLine": 244,
                                "endLine": 251,
                                "message": "Python boundary safety check failed",
                            },
                            {
                                "kind": "final_before_tool_results_protocol_error",
                                "raw_excerpt": (
                                    '{"type":"tool","tool":"replace_range","args":{"path":"astropy/modeling/separable.py"}}'
                                    '{"type":"final","summary":"Done too early."}'
                                ),
                            },
                            {
                                "kind": "verification_environment_failure",
                                "environment_failure_kind": "python_dependency_missing",
                                "missing_module": "hypothesis",
                                "command_excerpt": "python -m pytest -xvs astropy/modeling/tests/test_separable.py::test_separable",
                                "failure_excerpt": "ModuleNotFoundError: No module named 'hypothesis'",
                            },
                        ]
                    }
                ],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            attempt2_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session2}\n",
                stderr="",
            )
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return [attempt1_process, attempt2_process][len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 2

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=["", ""],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        target = result["structured_retry_target"]
        self.assertEqual(target["schema_version"], 2)
        self.assertEqual(
            target["primary_repair_target"]["retry_mode"],
            "python_boundary_safe_local_edit",
        )
        self.assertEqual(
            [constraint["retry_mode"] for constraint in target["secondary_constraints"]],
            [
                "tool_then_wait_protocol_repair",
                "force_minimal_write_evidence",
                "verification_environment_guard",
            ],
        )
        self.assertEqual(
            target["all_retry_modes"],
            [
                "python_boundary_safe_local_edit",
                "tool_then_wait_protocol_repair",
                "force_minimal_write_evidence",
                "verification_environment_guard",
            ],
        )
        self.assertEqual(
            target["must_do_first"],
            [
                "reread_exact_python_symbol_body",
                "apply_body_local_edit",
                "emit_tool_only_turn",
                "wait_for_tool_results",
                "create_minimal_write_tool_diff",
                "inspect_git_diff_name_only",
                "produce_source_diff_before_verification",
            ],
        )
        self.assertEqual(
            target["must_not_do"],
            [
                "broad_python_rewrite",
                "neighboring_definition_rewrite",
                "final_with_tool_payload",
                "adjacent_json_payloads",
                "read_only_loop",
                "verification_before_edit",
                "final_without_write_tool",
                "repeat_environment_blocked_command",
                "unavailable_verification_before_edit",
            ],
        )
        self.assertEqual(
            target["only_after_diff_exists"],
            [
                "run_verification",
                "emit_final_summary",
                "run_available_narrow_check",
                "report_environment_blocker",
            ],
        )
        marker = "WRAPPER_STRUCTURED_RETRY_TARGET_JSON: "
        structured_line = next(
            line for line in tasks[1].splitlines()
            if line.startswith(marker)
        )
        injected = json.loads(structured_line[len(marker):])
        self.assertEqual(
            injected["primary_repair_target"]["retry_mode"],
            "python_boundary_safe_local_edit",
        )
        self.assertEqual(
            [constraint["retry_mode"] for constraint in injected["secondary_constraints"]],
            [
                "tool_then_wait_protocol_repair",
                "force_minimal_write_evidence",
                "verification_environment_guard",
            ],
        )
        self.assertEqual(injected["must_do_first"], target["must_do_first"])
        self.assertEqual(injected["must_not_do"], target["must_not_do"])
        self.assertEqual(
            injected["only_after_diff_exists"],
            target["only_after_diff_exists"],
        )

    def test_semantic_verification_target_survives_safety_retry_integration(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            session3 = sessions_dir / "attempt3.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "src/foo.py",
                                "symbol": "Foo.convert",
                            },
                        },
                        "content": (
                            "Tool read_file\n"
                            "Result:\n"
                            "FILE src/foo.py\n"
                            "SYMBOL Foo.convert\n"
                            "class Foo:\n"
                            "    def convert(self, xy, origin):\n"
                            "        return func(xy, origin)\n"
                        ),
                    }
                ],
            )
            self._write_session_file(
                session2,
                task_status="blocked",
                final_verdict_status="blocked",
                final_summary="Task appears to require a workspace change, but no write-tool evidence was produced.",
                changed_files=[],
                raw_events=[
                    {
                        "diagnostics": [
                            {
                                "kind": "python_edit_safety_violation",
                                "reason": "missing_exact_symbol_read_before_python_edit",
                                "path": "src/foo.py",
                                "functionName": "Foo.convert",
                                "startLine": 10,
                                "endLine": 12,
                                "message": "Python edit safety requires an exact symbol read.",
                            }
                        ]
                    }
                ],
            )
            self._write_session_file(
                session3,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            attempt_processes = [
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session1}\n",
                    stderr="",
                ),
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session2}\n",
                    stderr="",
                ),
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session3}\n",
                    stderr="",
                ),
            ]
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return attempt_processes[len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 3
            config.retry_on_patch_acceptance_failure = True
            config.retry_on_no_patch = True
            pre_submit_error = (
                "pre_submit_fail_to_pass_failed: python -m pytest "
                "tests/test_foo.py::test_empty | returncode: 1 | "
                "failed_tests: tests/test_foo.py::test_empty | "
                "exception_types: ValueError | "
                "assertion_excerpt: E ValueError: empty input | "
                "stdout_tail: tests/test_foo.py::test_empty FAILED"
            )
            pre_submit_result = {
                "command": "python -m pytest tests/test_foo.py::test_empty",
                "returncode": 1,
                "failure_kind": "test",
                "failure_summary": {
                    "failed_tests": ["tests/test_foo.py::test_empty"],
                    "exception_types": ["ValueError"],
                    "assertion_excerpt": "E ValueError: empty input",
                    "output_excerpt": "tests/test_foo.py::test_empty FAILED",
                },
            }

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        (
                            "diff --git a/src/foo.py b/src/foo.py\n"
                            "--- a/src/foo.py\n"
                            "+++ b/src/foo.py\n"
                            "@@ -10,6 +10,7 @@ class Foo:\n"
                            "     def convert(self, xy, origin):\n"
                            "+        return []\n"
                            "         return func(xy, origin)\n"
                        ),
                        "",
                        "",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._evaluate_patch_acceptance",
                    side_effect=[
                        ([pre_submit_error], [pre_submit_result]),
                        ([], []),
                        ([], []),
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 3)
        self.assertIn('"primary_repair_target":{"retry_mode":"semantic_verification_failure_repair"', tasks[1])
        self.assertIn("tests/test_foo.py::test_empty", tasks[1])
        self.assertIn("return func(xy, origin)", tasks[1])
        self.assertIn('"primary_repair_target":{"retry_mode":"semantic_verification_failure_repair"', tasks[2])
        self.assertIn('"retry_mode":"python_boundary_safe_local_edit"', tasks[2])
        self.assertEqual(
            result["structured_retry_target"]["primary_repair_target"]["retry_mode"],
            "semantic_verification_failure_repair",
        )
        self.assertEqual(result["structured_retry_target_attempt"], 1)
        secondary_modes = [
            constraint["retry_mode"]
            for constraint in result["structured_retry_target"]["secondary_constraints"]
        ]
        self.assertIn("python_boundary_safe_local_edit", secondary_modes)

    def test_concrete_fail_to_pass_patch_failure_gets_one_extra_semantic_retry(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            session2 = sessions_dir / "attempt2.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "read_file",
                            "args": {
                                "path": "src/foo.py",
                                "symbol": "Foo.convert",
                            },
                        },
                        "content": (
                            "Tool read_file\n"
                            "Result:\n"
                            "FILE src/foo.py\n"
                            "SYMBOL Foo.convert\n"
                            "class Foo:\n"
                            "    def convert(self, xy, origin):\n"
                            "        return func(xy, origin)\n"
                        ),
                    }
                ],
            )
            self._write_session_file(
                session2,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[],
            )
            processes = [
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session1}\n",
                    stderr="",
                ),
                subprocess.CompletedProcess(
                    args=["auto-code", "run"],
                    returncode=1,
                    stdout=f"Session saved to {session2}\n",
                    stderr="",
                ),
            ]
            tasks: list[str] = []

            def fake_run_autocode_process(
                config: WrapperConfig,
                repo_path: Path,
                task: str,
                *,
                max_steps: int,
                task_file: Path | None = None,
            ):
                tasks.append(task)
                return processes[len(tasks) - 1]

            config = self._make_config()
            config.max_attempts = 1
            config.retry_on_patch_acceptance_failure = True
            pre_submit_error = (
                "pre_submit_fail_to_pass_failed: python -m pytest "
                "tests/test_foo.py::test_empty | returncode: 1 | "
                "failed_tests: tests/test_foo.py::test_empty | "
                "exception_types: AssertionError | "
                "assertion_excerpt: E AssertionError: shapes mismatch | "
                "stdout_tail: tests/test_foo.py:42: AssertionError"
            )
            pre_submit_result = {
                "command": "python -m pytest tests/test_foo.py::test_empty",
                "returncode": 1,
                "failure_kind": "test",
                "failure_summary": {
                    "failed_tests": ["tests/test_foo.py::test_empty"],
                    "exception_types": ["AssertionError"],
                    "assertion_excerpt": "E AssertionError: shapes mismatch",
                    "output_excerpt": "tests/test_foo.py:42: AssertionError",
                },
            }

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    side_effect=fake_run_autocode_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[
                        (
                            "diff --git a/src/foo.py b/src/foo.py\n"
                            "--- a/src/foo.py\n"
                            "+++ b/src/foo.py\n"
                            "@@ -10,6 +10,7 @@ class Foo:\n"
                            "     def convert(self, xy, origin):\n"
                            "+        return []\n"
                            "         return func(xy, origin)\n"
                        ),
                        "",
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._evaluate_patch_acceptance",
                    side_effect=[
                        ([pre_submit_error], [pre_submit_result]),
                        ([], []),
                    ],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._reset_repo_workspace",
                    return_value=None,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        self.assertEqual(len(tasks), 2)
        self.assertIn('"retry_mode":"semantic_verification_failure_repair"', tasks[1])
        self.assertIn("tests/test_foo.py:42: AssertionError", tasks[1])
        self.assertIn("Do not reuse the same patch shape", tasks[1])
        self.assertEqual(result["attempt_count"], 2)

    def test_run_single_instance_reports_structured_retry_target_gate_observability(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="completed",
                final_verdict_status="passed",
                final_summary="Patched after retry target gates.",
                changed_files=["src/foo.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "shell",
                            "args": {
                                "command": "pytest tests/test_foo.py::test_target"
                            },
                        },
                    },
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "shell",
                            "args": {"command": "pytest"},
                        },
                    },
                ],
                tool_observability={
                    "readFileModeCounts": {
                        "full": 1,
                        "line_range": 0,
                        "symbol": 0,
                    },
                    "structuredRetryTargetGateCounts": {
                        "read_only_loop_before_diff": 2,
                        "verification_before_diff": 1,
                        "verification_before_diff_inspection": 1,
                        "final_before_diff": 1,
                        "final_before_diff_inspection": 1,
                    },
                },
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/src/foo.py b/src/foo.py\n"
                "--- a/src/foo.py\n"
                "+++ b/src/foo.py\n"
                "@@\n"
                "-VALUE = 1\n"
                "+VALUE = 2\n"
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(
                    config,
                    self._make_spec(repo_path),
                    output_dir,
                )

        expected = {
            "read_only_loop_before_diff": 2,
            "verification_before_diff": 1,
            "verification_before_diff_inspection": 1,
            "final_before_diff": 1,
            "final_before_diff_inspection": 1,
        }
        self.assertEqual(
            result["structured_retry_target_gate_observability"],
            expected,
        )
        self.assertEqual(
            result["latest_attempt_structured_retry_target_gate_observability"],
            expected,
        )
        self.assertEqual(
            result["attempt_logs"][0]["structured_retry_target_gate_observability"],
            expected,
        )
        self.assertEqual(result["diagnostic_shell_before_diff_count"], 1)
        self.assertEqual(result["verification_shell_blocked_before_diff_count"], 1)
        self.assertEqual(
            result["attempt_logs"][0]["diagnostic_shell_before_diff_count"],
            1,
        )
        self.assertEqual(
            result["attempt_logs"][0]["verification_shell_blocked_before_diff_count"],
            1,
        )

    def test_run_single_instance_writes_rejected_attempt_diagnostics(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/only.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            spec = self._make_spec(repo_path)
            spec.required_changed_files = ["src/required.py"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value="diff --git a/src/only.py b/src/only.py\n+patched\n",
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["status"], "rejected_patch")
        self.assertEqual(result["wrapper_outcome"], "patch_rejected")
        self.assertFalse(result["prediction_emitted"])
        self.assertFalse(result["patch_accepted"])
        self.assertEqual(result["patch_acceptance_diagnostics"][0]["kind"], "missing_required_changed_files")
        self.assertEqual(result["patch_acceptance_diagnostics"][0]["missing_files"], ["src/required.py"])
        self.assertEqual(
            result["latest_attempt_patch_acceptance_diagnostics"],
            result["patch_acceptance_diagnostics"],
        )
        self.assertEqual(
            result["attempt_logs"][0]["patch_acceptance_diagnostics"],
            result["patch_acceptance_diagnostics"],
        )

    def test_run_single_instance_records_shape_matrix_gate_as_shadow_warning(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["astropy/wcs/wcs.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "content": "Evidence shape matrix blocked post-diff read-only inspection.",
                        "diagnostics": [
                            {
                                "kind": "evidence_shape_matrix_gate",
                                "action": "read_only_before_multi_local_edit_complete",
                                "blockedTool": "shell",
                                "changedLocalSiblingSymbols": ["_return_list_of_arrays"],
                                "missingLocalSiblingSymbols": ["_return_single_array"],
                            }
                        ],
                    }
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="Task failed:\nModel returned empty content after 2 response attempts.\n",
            )
            patch_text = (
                "diff --git a/astropy/wcs/wcs.py b/astropy/wcs/wcs.py\n"
                "--- a/astropy/wcs/wcs.py\n"
                "+++ b/astropy/wcs/wcs.py\n"
                "@@\n"
                "-            output = func(xy, origin)\n"
                "+            if xy.shape[0] == 0:\n"
                "+                output = np.zeros((0, self.naxis))\n"
                "+            else:\n"
                "+                output = func(xy, origin)\n"
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["autocode_report_schema_version"], "min_invasive_v1_2")
        self.assertEqual(result["status"], "resolved")
        self.assertEqual(result["wrapper_outcome"], "prediction_emitted")
        self.assertTrue(result["prediction_emitted"])
        self.assertTrue(result["prediction_submitted"])
        self.assertTrue(result["patch_accepted"])
        self.assertTrue(result["wrapper_accepted"])
        self.assertIsNotNone(result["prediction_record"])
        self.assertEqual(result["patch_candidate_status"], "accepted")
        self.assertTrue(result["patch_acceptance_hard_passed"])
        self.assertTrue(result["patch_acceptance_shadow_only"])
        self.assertEqual(result["hard_gate_count"], 0)
        self.assertEqual(result["shadow_warning_count"], 1)
        self.assertEqual(result["shadow_gate_count"], 1)
        self.assertEqual(result["diagnostic_shell_before_diff_count"], 0)
        self.assertEqual(result["verification_shell_blocked_before_diff_count"], 0)
        self.assertIn("evidence_shape_matrix_gate", result["diagnostic_flags"])
        self.assertEqual(result["patch_acceptance_errors"], [])
        self.assertEqual(result["patch_acceptance_diagnostics"], [])
        self.assertEqual(len(result["patch_acceptance_shadow_warnings"]), 1)
        self.assertEqual(
            result["patch_acceptance_shadow_diagnostics"][0]["kind"],
            "shape_matrix_local_sibling_incomplete",
        )
        self.assertEqual(
            result["patch_acceptance_shadow_diagnostics"][0]["missing_local_sibling_symbols"],
            ["_return_single_array"],
        )
        self.assertEqual(
            result["attempt_logs"][0]["patch_acceptance_shadow_diagnostics"],
            result["patch_acceptance_shadow_diagnostics"],
        )

    def test_run_single_instance_ignores_stale_shape_matrix_gate_after_sibling_edit(self) -> None:
        before_first_edit = (
            "def _return_list_of_arrays(axes, origin):\n"
            "    output = func(xy, origin)\n"
            "    return output\n"
            "\n"
            "def _return_single_array(xy, origin):\n"
            "    result = func(xy, origin)\n"
            "    return result\n"
        )
        after_first_edit = (
            "def _return_list_of_arrays(axes, origin):\n"
            "    if xy.shape[0] == 0:\n"
            "        output = []\n"
            "    else:\n"
            "        output = func(xy, origin)\n"
            "    return output\n"
            "\n"
            "def _return_single_array(xy, origin):\n"
            "    result = func(xy, origin)\n"
            "    return result\n"
        )
        after_second_edit = (
            "def _return_list_of_arrays(axes, origin):\n"
            "    if xy.shape[0] == 0:\n"
            "        output = []\n"
            "    else:\n"
            "        output = func(xy, origin)\n"
            "    return output\n"
            "\n"
            "def _return_single_array(xy, origin):\n"
            "    if xy.shape[0] == 0:\n"
            "        result = xy\n"
            "    else:\n"
            "        result = func(xy, origin)\n"
            "    return result\n"
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["astropy/wcs/wcs.py"],
                raw_events=[
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "replace_range",
                            "args": {"path": "astropy/wcs/wcs.py"},
                        },
                        "changeLedgerEntry": {
                            "kind": "replace_range",
                            "executionStatus": "succeeded",
                            "affectedFiles": ["astropy/wcs/wcs.py"],
                            "fileChanges": [
                                {
                                    "path": "astropy/wcs/wcs.py",
                                    "beforeContent": before_first_edit,
                                    "afterContent": after_first_edit,
                                }
                            ],
                        },
                    },
                    {
                        "role": "tool",
                        "content": "Evidence shape matrix blocked post-diff read-only inspection.",
                        "diagnostics": [
                            {
                                "kind": "evidence_shape_matrix_gate",
                                "action": "read_only_before_multi_local_edit_complete",
                                "blockedTool": "shell",
                                "changedLocalSiblingSymbols": ["_return_list_of_arrays"],
                                "missingLocalSiblingSymbols": ["_return_single_array"],
                            }
                        ],
                    },
                    {
                        "role": "tool",
                        "toolResultOk": True,
                        "toolCall": {
                            "toolName": "replace_range",
                            "args": {"path": "astropy/wcs/wcs.py"},
                        },
                        "changeLedgerEntry": {
                            "kind": "replace_range",
                            "executionStatus": "succeeded",
                            "affectedFiles": ["astropy/wcs/wcs.py"],
                            "fileChanges": [
                                {
                                    "path": "astropy/wcs/wcs.py",
                                    "beforeContent": after_first_edit,
                                    "afterContent": after_second_edit,
                                }
                            ],
                        },
                    },
                ],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/astropy/wcs/wcs.py b/astropy/wcs/wcs.py\n"
                "--- a/astropy/wcs/wcs.py\n"
                "+++ b/astropy/wcs/wcs.py\n"
                "@@\n"
                "-            output = func(xy, origin)\n"
                "+            if xy.shape[0] == 0:\n"
                "+                output = []\n"
                "+            else:\n"
                "+                output = func(xy, origin)\n"
                "@@\n"
                "-            result = func(xy, origin)\n"
                "+            if xy.shape[0] == 0:\n"
                "+                result = xy\n"
                "+            else:\n"
                "+                result = func(xy, origin)\n"
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["status"], "resolved")
        self.assertTrue(result["patch_accepted"])
        self.assertTrue(result["prediction_emitted"])
        self.assertIn("evidence_shape_matrix_gate", result["diagnostic_flags"])
        self.assertNotIn(
            "shape_matrix_local_sibling_incomplete:",
            "\n".join(result["patch_acceptance_errors"]),
        )

    def test_run_single_instance_rejects_noise_only_patch_with_structured_feedback(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=[".pytest_cache/v/cache/nodeids", "build/autocode-run.zip"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=1,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = (
                "diff --git a/.pytest_cache/v/cache/nodeids b/.pytest_cache/v/cache/nodeids\n"
                "--- a/.pytest_cache/v/cache/nodeids\n"
                "+++ b/.pytest_cache/v/cache/nodeids\n"
                "@@\n"
                "+tests/test_example.py::test_one\n"
                "diff --git a/build/autocode-run.zip b/build/autocode-run.zip\n"
                "--- a/build/autocode-run.zip\n"
                "+++ b/build/autocode-run.zip\n"
                "@@\n"
                "+binary-bytes\n"
            )
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, self._make_spec(repo_path), output_dir)

        self.assertEqual(result["status"], "rejected_patch")
        self.assertEqual(result["wrapper_outcome"], "patch_rejected")
        self.assertEqual(result["patch_acceptance_diagnostics"][0]["kind"], "no_credible_source_diff")
        self.assertEqual(
            result["patch_acceptance_diagnostics"][0]["changed_files"],
            [".pytest_cache/v/cache/nodeids", "build/autocode-run.zip"],
        )

    def test_run_single_instance_reports_visible_local_semantic_gate_status(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            test_path = repo_path / "tests" / "test_target.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_target():\n    pass\n", encoding="utf-8")
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"
            spec = self._make_spec(repo_path)
            spec.auto_pre_submit_verification = True
            spec.fail_to_pass = ["tests/test_target.py::test_target"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                    return_value=[{
                        "command": "python -m pytest -xvs tests/test_target.py::test_target",
                        "returncode": 0,
                        "stdout_path": str(output_dir / "stdout.txt"),
                        "stderr_path": str(output_dir / "stderr.txt"),
                    }],
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "visible_local")
        self.assertEqual(result["latest_attempt_semantic_gate_status"], "visible_local")
        self.assertEqual(result["attempt_logs"][0]["semantic_gate_status"], "visible_local")

    def test_run_single_instance_reports_issue_repro_backed_semantic_gate_status(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"
            spec = self._make_spec(repo_path)
            spec.pre_submit_verification_commands = ["python -m pytest tests/repro.py::test_issue"]
            config = self._make_config()
            config.max_attempts = 1

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                    return_value=[{
                        "command": "python -m pytest tests/repro.py::test_issue",
                        "returncode": 0,
                        "stdout_path": str(output_dir / "stdout.txt"),
                        "stderr_path": str(output_dir / "stderr.txt"),
                    }],
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "issue_repro_backed")
        self.assertEqual(result["latest_attempt_semantic_gate_status"], "issue_repro_backed")
        self.assertEqual(result["attempt_logs"][0]["semantic_gate_status"], "issue_repro_backed")

    def test_run_single_instance_reports_test_patch_backed_semantic_gate_status(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            test_path = repo_path / "tests" / "test_hidden.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_other():\n    pass\n", encoding="utf-8")
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"
            test_patch = (
                "diff --git a/tests/test_hidden.py b/tests/test_hidden.py\n"
                "--- a/tests/test_hidden.py\n"
                "+++ b/tests/test_hidden.py\n"
                "@@\n"
                "+def test_target():\n"
                "+    assert True\n"
            )
            spec = self._make_spec(repo_path)
            spec.auto_pre_submit_verification = True
            spec.pre_submit_apply_test_patch = True
            spec.test_patch = test_patch
            spec.fail_to_pass = ["tests/test_hidden.py::test_target"]
            config = self._make_config()
            config.max_attempts = 1
            config.auto_pre_submit_verification = True
            config.auto_pre_submit_runner = "wsl_docker_instance_apply_patch"

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                    return_value=[{
                        "command": "python -m pytest -xvs tests/test_hidden.py::test_target",
                        "returncode": 0,
                        "stdout_path": str(output_dir / "stdout.txt"),
                        "stderr_path": str(output_dir / "stderr.txt"),
                    }],
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "test_patch_backed")
        self.assertEqual(result["latest_attempt_semantic_gate_status"], "test_patch_backed")
        self.assertEqual(result["attempt_logs"][0]["semantic_gate_status"], "test_patch_backed")
        self.assertEqual(len(result["effective_pre_submit_verification_commands"]), 1)

    def test_run_single_instance_reports_unittest_style_hidden_target_as_test_patch_backed(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            test_path = repo_path / "tests" / "widget_tests" / "tests.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("class WidgetTests:\n    pass\n", encoding="utf-8")
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"
            test_patch = (
                "diff --git a/tests/widget_tests/tests.py b/tests/widget_tests/tests.py\n"
                "--- a/tests/widget_tests/tests.py\n"
                "+++ b/tests/widget_tests/tests.py\n"
                "@@ -1,1 +1,3 @@\n"
                " class WidgetTests:\n"
                "+    def test_hidden(self):\n"
                "+        assert True\n"
                "     pass\n"
            )
            spec = self._make_spec(repo_path)
            spec.auto_pre_submit_verification = True
            spec.pre_submit_apply_test_patch = True
            spec.test_patch = test_patch
            spec.fail_to_pass = ["test_hidden (widget_tests.tests.WidgetTests)"]
            config = self._make_config()
            config.max_attempts = 1
            config.auto_pre_submit_verification = True
            config.auto_pre_submit_runner = "wsl_docker_instance_apply_patch"

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    side_effect=[patch_text, patch_text],
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance._run_pre_submit_verification_commands",
                    return_value=[{
                        "command": 'python -m pytest -xvs tests/widget_tests/tests.py -k "test_hidden"',
                        "returncode": 0,
                        "stdout_path": str(output_dir / "stdout.txt"),
                        "stderr_path": str(output_dir / "stderr.txt"),
                    }],
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "test_patch_backed")

    def test_run_single_instance_reports_unavailable_semantic_gate_status(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            repo_path = temp_root / "repo"
            repo_path.mkdir()
            output_dir = temp_root / "output"
            sessions_dir = repo_path / ".auto-code" / "sessions"
            session1 = sessions_dir / "attempt1.json"
            self._write_session_file(
                session1,
                task_status="failed",
                final_verdict_status=None,
                final_summary=None,
                changed_files=["src/foo.py"],
            )
            attempt1_process = subprocess.CompletedProcess(
                args=["auto-code", "run"],
                returncode=0,
                stdout=f"Session saved to {session1}\n",
                stderr="",
            )
            patch_text = "diff --git a/src/foo.py b/src/foo.py\n+patched\n"
            spec = self._make_spec(repo_path)
            spec.auto_pre_submit_verification = True
            spec.fail_to_pass = ["tests/test_hidden.py::test_target"]
            config = self._make_config()
            config.max_attempts = 1
            config.auto_pre_submit_verification = True

            with (
                patch(
                    "scripts.swebench_wrapper.run_instance._run_autocode_process",
                    return_value=attempt1_process,
                ),
                patch(
                    "scripts.swebench_wrapper.run_instance.export_repo_patch",
                    return_value=patch_text,
                ),
            ):
                result = run_single_instance(config, spec, output_dir)

        self.assertEqual(result["semantic_gate_status"], "unavailable")
        self.assertEqual(result["latest_attempt_semantic_gate_status"], "unavailable")
        self.assertEqual(result["attempt_logs"][0]["semantic_gate_status"], "unavailable")
        self.assertEqual(result["effective_pre_submit_verification_commands"], [])


class AutoPreSubmitCommandTests(unittest.TestCase):
    def _make_config(self) -> WrapperConfig:
        return WrapperConfig(
            node_executable="node",
            auto_code_entry="dist/index.js",
            model_name_or_path="auto-code+test",
            default_agent_mode="single",
            default_verify_mode="auto",
            default_approval_mode="always",
            default_provider="openai-compatible",
            default_max_steps=12,
            default_max_recovery_steps=None,
            max_attempts=3,
            pre_submit_python_executable="python",
            auto_pre_submit_verification=True,
            auto_pre_submit_include_pass_to_pass=False,
            auto_pre_submit_max_commands=2,
            auto_pre_submit_runner="wsl_docker_instance_apply_patch",
            pre_submit_wsl_distro="Ubuntu-24.04",
            pre_submit_docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
            pre_submit_docker_setup_command="",
            pre_submit_apply_test_patch=True,
            auto_pre_submit_warm_instance_image_on_missing=True,
            pre_submit_dataset_name="SWE-bench/SWE-bench_Lite",
            pre_submit_dataset_split="test",
            pre_submit_image_namespace=None,
            pre_submit_instance_image_tag="latest",
            pre_submit_env_image_tag="latest",
            reject_pre_submit_environment_failures=True,
            reject_removed_python_definitions=True,
            retry_on_no_patch=True,
            retry_on_patch_acceptance_failure=True,
            retry_max_steps_increment=8,
            required_env=[],
        )

    def test_builds_pytest_command_for_existing_nodeid_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "tests" / "test_target.py"
            test_path.parent.mkdir()
            test_path.write_text("def test_target():\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=["tests/test_target.py::test_target"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
            )

        self.assertEqual(len(commands), 1)
        self.assertIn("python -m pytest -xvs tests/test_target.py::test_target", commands[0])
        self.assertIn("PYTHONDONTWRITEBYTECODE", commands[0])

    def test_skips_pytest_nodeid_when_file_is_not_local(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            commands = _build_auto_pre_submit_commands(
                repo_path=Path(temp_dir),
                fail_to_pass=["tests/test_hidden.py::test_target"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
            )

        self.assertEqual(commands, [])

    def test_skips_pytest_nodeid_when_test_is_not_present_locally(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "tests" / "test_target.py"
            test_path.parent.mkdir()
            test_path.write_text("def test_other():\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=["tests/test_target.py::test_target"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
            )

        self.assertEqual(commands, [])

    def test_allows_pytest_nodeid_added_by_test_patch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "tests" / "test_hidden.py"
            test_path.parent.mkdir()
            test_path.write_text("def test_other():\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/tests/test_hidden.py b/tests/test_hidden.py\n"
                "--- a/tests/test_hidden.py\n"
                "+++ b/tests/test_hidden.py\n"
                "@@\n"
                "+def test_target():\n"
                "+    assert True\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="repo__hidden",
                repo_path=temp_root,
                fail_to_pass=["tests/test_hidden.py::test_target"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(len(commands), 1)
        self.assertIn("python -m pytest -xvs tests/test_hidden.py::test_target", commands[0])
        self.assertIn("git apply -v /tmp/swebench-test.patch", commands[0])

    def test_rejects_pytest_nodeid_when_test_patch_only_adds_method_inside_class(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "tests" / "test_hidden.py"
            test_path.parent.mkdir()
            test_path.write_text("class TestContainer:\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/tests/test_hidden.py b/tests/test_hidden.py\n"
                "--- a/tests/test_hidden.py\n"
                "+++ b/tests/test_hidden.py\n"
                "@@ -1,1 +1,3 @@\n"
                " class TestContainer:\n"
                "+    def test_target(self):\n"
                "+        assert True\n"
                "     pass\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="repo__hidden",
                repo_path=temp_root,
                fail_to_pass=["tests/test_hidden.py::test_target"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(commands, [])

    def test_builds_django_runtests_command_from_unittest_hints(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text(
                "class CharFieldTests:\n"
                "    def test_choices_in_max_length(self):\n"
                "        pass\n"
                "    def test_choices_named_group(self):\n"
                "        pass\n",
                encoding="utf-8",
            )

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                    "test_choices_named_group (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
            )

        self.assertEqual(len(commands), 1)
        self.assertIn("python tests/runtests.py", commands[0])
        self.assertIn(
            "invalid_models_tests.test_ordinary_fields.CharFieldTests.test_choices_in_max_length",
            commands[0],
        )
        self.assertIn(
            "invalid_models_tests.test_ordinary_fields.CharFieldTests.test_choices_named_group",
            commands[0],
        )

    def test_skips_django_runtests_command_when_method_is_hidden(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text("class CharFieldTests:\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
            )

        self.assertEqual(commands, [])

    def test_allows_django_runtests_method_added_by_test_patch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text("class CharFieldTests:\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/tests/invalid_models_tests/test_ordinary_fields.py "
                "b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "--- a/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "+++ b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "@@ -1,2 +1,4 @@\n"
                " class CharFieldTests:\n"
                "+    def test_choices_in_max_length(self):\n"
                "+        pass\n"
                "     pass\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(len(commands), 1)
        self.assertIn(
            "invalid_models_tests.test_ordinary_fields.CharFieldTests.test_choices_in_max_length",
            commands[0],
        )
        self.assertIn("git apply -v /tmp/swebench-test.patch", commands[0])

    def test_skips_django_hidden_method_added_by_test_patch_when_runner_will_not_apply_patch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text("class CharFieldTests:\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/tests/invalid_models_tests/test_ordinary_fields.py "
                "b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "--- a/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "+++ b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "@@\n"
                "+    def test_choices_in_max_length(self):\n"
                "+        pass\n"
            )

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="local",
                apply_test_patch=False,
                test_patch=test_patch,
            )

        self.assertEqual(commands, [])

    def test_rejects_django_hidden_method_when_test_patch_is_malformed_and_only_mentions_helper_name(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text(
                "class CharFieldTests:\n"
                "    pass\n"
                "\n"
                "def helper():\n"
                "    return 1\n",
                encoding="utf-8",
            )
            test_patch = (
                "diff --git a/tests/invalid_models_tests/test_ordinary_fields.py "
                "b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "--- a/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "+++ b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "@@ -4,2 +4,4 @@\n"
                " def helper():\n"
                "+    def test_choices_in_max_length(self):\n"
                "+pass\n"
                "     return 1\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(commands, [])

    def test_rejects_django_hidden_method_when_test_patch_adds_same_method_to_other_class(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text("class CharFieldTests:\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/tests/invalid_models_tests/test_ordinary_fields.py "
                "b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "--- a/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "+++ b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "@@ -1,1 +1,4 @@\n"
                " class CharFieldTests:\n"
                "     pass\n"
                "+class OtherTests:\n"
                "+    def test_choices_in_max_length(self):\n"
                "+        pass\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(commands, [])

    def test_rejects_django_hidden_method_when_collectable_name_is_only_added_inside_helper(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            runtests_path = temp_root / "tests" / "runtests.py"
            runtests_path.parent.mkdir()
            runtests_path.write_text("print('runtests')\n", encoding="utf-8")
            test_path = temp_root / "tests" / "invalid_models_tests" / "test_ordinary_fields.py"
            test_path.parent.mkdir()
            test_path.write_text(
                "class CharFieldTests:\n"
                "    pass\n"
                "\n"
                "def helper():\n"
                "    return 1\n",
                encoding="utf-8",
            )
            test_patch = (
                "diff --git a/tests/invalid_models_tests/test_ordinary_fields.py "
                "b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "--- a/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "+++ b/tests/invalid_models_tests/test_ordinary_fields.py\n"
                "@@ -4,2 +4,4 @@\n"
                " def helper():\n"
                "+    def test_choices_in_max_length(self):\n"
                "+        pass\n"
                "     return 1\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                repo_path=temp_root,
                fail_to_pass=[
                    "test_choices_in_max_length (invalid_models_tests.test_ordinary_fields.CharFieldTests)",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(commands, [])

    def test_builds_wsl_docker_command_for_cached_instance_image(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "astropy" / "io" / "ascii" / "tests" / "test_rst.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_rst_with_header_rows():\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="astropy__astropy-14182",
                repo_path=temp_root,
                fail_to_pass=["astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="python -m pip install -e .",
            )

        self.assertEqual(len(commands), 1)
        self.assertIn("wsl -d Ubuntu-24.04 sh -lc", commands[0])
        self.assertIn("docker image inspect sweb.eval.x86_64.astropy__astropy-14182:latest", commands[0])
        self.assertIn(":/testbed", commands[0])
        self.assertIn("python -m pip install -e . &&", commands[0])
        self.assertIn("python -m pytest -xvs astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows", commands[0])

    def test_builds_wsl_docker_apply_patch_command_without_overriding_testbed(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "astropy" / "io" / "ascii" / "tests" / "test_rst.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_rst_with_header_rows():\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="astropy__astropy-14182",
                repo_path=temp_root,
                fail_to_pass=["astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="python -m pip install -e .",
            )

        self.assertEqual(len(commands), 1)
        self.assertIn(":/candidate:ro", commands[0])
        self.assertNotIn(":/testbed -w /testbed", commands[0])
        self.assertIn(
            "git -C /candidate -c core.fileMode=false diff --binary --ignore-cr-at-eol --no-ext-diff",
            commands[0],
        )
        self.assertIn("git apply --ignore-space-change -v /tmp/candidate.patch", commands[0])
        self.assertIn("python -m pip install -e . &&", commands[0])
        self.assertIn("python -m pytest -xvs astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows", commands[0])

    def test_wsl_docker_apply_patch_can_apply_official_test_patch_before_tests(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "astropy" / "io" / "ascii" / "tests" / "test_rst.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_rst_with_header_rows():\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/astropy/io/ascii/tests/test_rst.py "
                "b/astropy/io/ascii/tests/test_rst.py\n"
                "--- a/astropy/io/ascii/tests/test_rst.py\n"
                "+++ b/astropy/io/ascii/tests/test_rst.py\n"
                "@@\n"
                "+def test_new():\n"
                "+    pass\n"
            )
            test_patch_path = temp_root / "official-test.patch"
            test_patch_path.write_text(test_patch, encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="astropy__astropy-14182",
                repo_path=temp_root,
                fail_to_pass=["astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="python -m pip install -e .",
                apply_test_patch=True,
                test_patch=test_patch,
                test_patch_file_path=test_patch_path,
            )

        self.assertEqual(len(commands), 1)
        self.assertIn(":/tmp/swebench-test.patch:ro", commands[0])
        self.assertNotIn("+def test_new():", commands[0])
        self.assertIn("git apply -v /tmp/swebench-test.patch", commands[0])
        self.assertLess(
            commands[0].index("python -m pip install -e ."),
            commands[0].index("git apply -v /tmp/swebench-test.patch"),
        )
        self.assertLess(
            commands[0].index("git apply -v /tmp/swebench-test.patch"),
            commands[0].index("python -m pytest -xvs astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"),
        )

    def test_resolve_auto_pre_submit_materializes_official_test_patch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            output_dir = temp_root / "output"
            test_path = temp_root / "astropy" / "io" / "ascii" / "tests" / "test_rst.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_rst_with_header_rows():\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/astropy/io/ascii/tests/test_rst.py "
                "b/astropy/io/ascii/tests/test_rst.py\n"
                "--- a/astropy/io/ascii/tests/test_rst.py\n"
                "+++ b/astropy/io/ascii/tests/test_rst.py\n"
                "@@\n"
                "+def test_new():\n"
                "+    pass\n"
            )
            spec = InstanceSpec(
                instance_id="astropy__astropy-14182",
                repo_path=str(temp_root),
                problem_statement="Fix rst header rows.",
                auto_pre_submit_verification=True,
                pre_submit_apply_test_patch=True,
                test_patch=test_patch,
                fail_to_pass=["astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"],
            )

            commands = _resolve_pre_submit_verification_commands(
                config=self._make_config(),
                spec=spec,
                repo_path=temp_root,
                output_dir=output_dir,
            )

            patch_file = output_dir / "pre-submit-test.patch"
            self.assertEqual(len(commands), 1)
            self.assertTrue(patch_file.exists())
            self.assertEqual(patch_file.read_text(encoding="utf-8"), test_patch)
            self.assertIn(":/tmp/swebench-test.patch:ro", commands[0])
            self.assertIn("git apply -v /tmp/swebench-test.patch", commands[0])
            self.assertNotIn("+def test_new():", commands[0])
            self.assertNotIn("SWEBENCH_TEST_PATCH", commands[0])

    def test_load_instance_spec_preserves_test_patch_trailing_context(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            output_dir = temp_root / "output"
            test_path = temp_root / "astropy" / "modeling" / "tests" / "test_separable.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_separable():\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/astropy/modeling/tests/test_separable.py "
                "b/astropy/modeling/tests/test_separable.py\n"
                "--- a/astropy/modeling/tests/test_separable.py\n"
                "+++ b/astropy/modeling/tests/test_separable.py\n"
                "@@ -1,2 +1,3 @@\n"
                " def test_separable():\n"
                "+    assert True\n"
                "     pass\n"
                " \n"
                " \n"
            )
            spec_path = temp_root / "spec.json"
            spec_path.write_text(
                json.dumps(
                    {
                        "instance_id": "astropy__astropy-12907",
                        "repo_path": str(temp_root),
                        "problem_statement": "Fix separability.",
                        "auto_pre_submit_verification": True,
                        "pre_submit_apply_test_patch": True,
                        "test_patch": test_patch,
                        "FAIL_TO_PASS": [
                            "astropy/modeling/tests/test_separable.py::test_separable",
                        ],
                    }
                ),
                encoding="utf-8",
            )
            spec = load_instance_spec(spec_path)

            commands = _resolve_pre_submit_verification_commands(
                config=self._make_config(),
                spec=spec,
                repo_path=temp_root,
                output_dir=output_dir,
            )

            patch_file = output_dir / "pre-submit-test.patch"
            self.assertEqual(len(commands), 1)
            self.assertTrue(patch_file.exists())
            self.assertEqual(spec.test_patch, test_patch)
            self.assertEqual(patch_file.read_text(encoding="utf-8"), test_patch)
            self.assertTrue(patch_file.read_text(encoding="utf-8").endswith(" \n \n"))

    def test_test_patch_without_mounted_file_fails_fast_instead_of_inlining(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "astropy" / "io" / "ascii" / "tests" / "test_rst.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_rst_with_header_rows():\n    pass\n", encoding="utf-8")
            test_patch = (
                "diff --git a/astropy/io/ascii/tests/test_rst.py "
                "b/astropy/io/ascii/tests/test_rst.py\n"
                "--- a/astropy/io/ascii/tests/test_rst.py\n"
                "+++ b/astropy/io/ascii/tests/test_rst.py\n"
                "@@\n"
                "+def test_new():\n"
                "+    pass\n"
            )

            commands = _build_auto_pre_submit_commands(
                instance_id="astropy__astropy-14182",
                repo_path=temp_root,
                fail_to_pass=["astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
                apply_test_patch=True,
                test_patch=test_patch,
            )

        self.assertEqual(len(commands), 1)
        self.assertIn("requires a mounted /tmp/swebench-test.patch file", commands[0])
        self.assertNotIn("+def test_new():", commands[0])
        self.assertNotIn("SWEBENCH_TEST_PATCH", commands[0])

    def test_strips_pytest_parameter_suffix_for_auto_pre_submit_nodeid(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "astropy" / "modeling" / "tests" / "test_separable.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_separable():\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="astropy__astropy-12907",
                repo_path=temp_root,
                fail_to_pass=[
                    "astropy/modeling/tests/test_separable.py::test_separable[compound_model6-result6]",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="wsl_docker_instance_apply_patch",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
            )

        self.assertEqual(len(commands), 1)
        self.assertIn("python -m pytest -xvs astropy/modeling/tests/test_separable.py::test_separable", commands[0])
        self.assertNotIn("compound_model6-result6", commands[0])

    def test_dedupes_parameterized_nodeids_after_suffix_stripping(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            test_path = temp_root / "astropy" / "modeling" / "tests" / "test_separable.py"
            test_path.parent.mkdir(parents=True)
            test_path.write_text("def test_separable():\n    pass\n", encoding="utf-8")

            commands = _build_auto_pre_submit_commands(
                instance_id="astropy__astropy-12907",
                repo_path=temp_root,
                fail_to_pass=[
                    "astropy/modeling/tests/test_separable.py::test_separable[compound_model6-result6]",
                    "astropy/modeling/tests/test_separable.py::test_separable[compound_model9-result9]",
                ],
                pass_to_pass=[],
                include_pass_to_pass=False,
                python_executable="python",
                runner="local",
                wsl_distro="Ubuntu-24.04",
                docker_image_template="sweb.eval.x86_64.{instance_id}:latest",
                docker_setup_command="",
            )

        self.assertEqual(len(commands), 1)
        self.assertEqual(
            commands[0].count("astropy/modeling/tests/test_separable.py::test_separable"),
            1,
        )


class PatchUtilsTests(unittest.TestCase):
    def test_export_repo_patch_retries_transient_git_diff_failure(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            transient_failure = subprocess.CompletedProcess(
                args=["git", "diff", "--binary"],
                returncode=3221225794,
                stdout="",
                stderr="",
            )
            success = subprocess.CompletedProcess(
                args=["git", "diff", "--binary"],
                returncode=0,
                stdout="diff --git a/src/foo.py b/src/foo.py\n+patched\n",
                stderr="",
            )

            with (
                patch(
                    "scripts.swebench_wrapper.patch_utils.subprocess.run",
                    side_effect=[transient_failure, success],
                ),
                patch("scripts.swebench_wrapper.patch_utils.time.sleep", return_value=None),
            ):
                patch_text = export_repo_patch(temp_root)

        self.assertEqual(patch_text, "diff --git a/src/foo.py b/src/foo.py\n+patched\n")


class PromptProfileCliTests(unittest.TestCase):
    def test_run_instance_parser_accepts_unknown_prompt_profile_for_fallback(self) -> None:
        parser = build_arg_parser()
        args = parser.parse_args([
            "--config", "config.json",
            "--spec-file", "spec.json",
            "--output-dir", "out",
            "--prompt-profile", "not-a-real-profile",
        ])

        self.assertEqual(args.prompt_profile, "not-a-real-profile")

    def test_run_batch_parser_accepts_unknown_prompt_profile_for_fallback(self) -> None:
        parser = build_batch_arg_parser()
        args = parser.parse_args([
            "--config", "config.json",
            "--manifest", "manifest.jsonl",
            "--output-root", "out",
            "--predictions-path", "predictions.jsonl",
            "--prompt-profile", "not-a-real-profile",
        ])

        self.assertEqual(args.prompt_profile, "not-a-real-profile")


class BatchProgressTests(unittest.TestCase):
    def test_render_progress_bar_clamps_bounds(self) -> None:
        self.assertEqual(render_progress_bar(0, 4, width=4), "[----]")
        self.assertEqual(render_progress_bar(2, 4, width=4), "[##--]")
        self.assertEqual(render_progress_bar(9, 4, width=4), "[####]")

    def test_write_batch_progress_writes_json_and_markdown(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output_root = Path(temp_dir) / "batch"
            predictions_path = Path(temp_dir) / "predictions.jsonl"

            write_batch_progress(
                output_root,
                status="running",
                completed=1,
                total=2,
                predictions_path=predictions_path,
                elapsed_seconds=61.0,
                last_instance_id="django__django-10914",
            )

            progress = json.loads((output_root / "progress.json").read_text(encoding="utf-8"))
            self.assertEqual(progress["status"], "running")
            self.assertEqual(progress["completed"], 1)
            self.assertEqual(progress["total"], 2)
            self.assertEqual(progress["progress_bar"], "[############------------]")
            markdown = (output_root / "progress.md").read_text(encoding="utf-8")
            self.assertIn("1/2 50.00%", markdown)
            self.assertIn("django__django-10914", markdown)


if __name__ == "__main__":
    unittest.main()
