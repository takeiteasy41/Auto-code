from __future__ import annotations

import unittest

from scripts.swebench_wrapper.prompt_builder import (
    DEFAULT_PROMPT_PROFILE,
    MAX_SEMANTIC_CHECKLIST_ITEMS,
    RICHER_HINTS_PROMPT_PROFILE,
    build_task_prompt,
    format_verifier_test_patch_context,
    looks_like_layout_affecting_option_task,
    looks_like_multi_entry_api_matrix_task,
    normalize_prompt_profile,
)


class PromptBuilderTests(unittest.TestCase):
    def test_default_prompt_omits_suggested_verification_commands(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "FAIL_TO_PASS": [
                "tests/foo/test_bar.py::test_target",
                "tests/foo/test_bar.py::test_other",
            ],
        })

        self.assertNotIn("Suggested verification commands:", prompt)

    def test_prompt_protocol_instruction_requires_single_json_batch_object(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("exactly one JSON action object", prompt)
        self.assertIn("type=\"batch\"", prompt)
        self.assertIn("steps", prompt)
        self.assertIn("up to 3 tool action payloads", prompt)
        self.assertIn("Do not mix final summaries with tool action payloads", prompt)
        self.assertIn("Do not emit adjacent JSON objects", prompt)
        self.assertIn("empty `summary` placeholders", prompt)

    def test_prompt_guides_line_range_edit_after_apply_mismatch(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("exact-string, line-ending, or no-change mismatch", prompt)
        self.assertIn("do not retry exact-string patching", prompt)
        self.assertIn("line-range repository edit", prompt)
        self.assertIn("preserve the shown indentation", prompt)
        self.assertIn("git diff -- <changed file>", prompt)
        self.assertIn("git diff --function-context -- <changed file>", prompt)

    def test_prompt_bans_unix_heredocs_in_windows_shell(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("Windows PowerShell", prompt)
        self.assertIn("Do not use Unix heredocs", prompt)
        self.assertIn("python - <<'PY'", prompt)
        self.assertIn("read_file", prompt)
        self.assertIn("startLine", prompt)
        self.assertIn("repository edit tools", prompt)

    def test_prompt_guides_syntax_preserving_test_edits(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("When editing test files", prompt)
        self.assertIn("treat that existing test as the oracle first", prompt)
        self.assertIn("do not add a new `def test_*`", prompt)
        self.assertIn("fixture-data literal blocks", prompt)
        self.assertIn("fixture/data literal boundaries", prompt)
        self.assertIn("module/class boundaries", prompt)
        self.assertIn("python -m py_compile", prompt)

    def test_prompt_materializes_verifier_added_fail_to_pass_test_patch(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "pre_submit_apply_test_patch": True,
            "test_patch": (
                "diff --git a/astropy/wcs/tests/test_wcs.py "
                "b/astropy/wcs/tests/test_wcs.py\n"
                "--- a/astropy/wcs/tests/test_wcs.py\n"
                "+++ b/astropy/wcs/tests/test_wcs.py\n"
                "@@ -100,3 +100,8 @@\n"
                " def test_existing():\n"
                "     pass\n"
                "+\n"
                "+def test_zero_size_input():\n"
                "+    w = WCS(naxis=2)\n"
                "+    assert w.wcs_pix2world([], [], 0) == []\n"
            ),
            "FAIL_TO_PASS": [
                "astropy/wcs/tests/test_wcs.py::test_zero_size_input",
            ],
        })

        self.assertIn("Verifier-added fail-to-pass test patch context:", prompt)
        self.assertIn("may not exist in the current checkout", prompt)
        self.assertIn("def test_zero_size_input", prompt)
        self.assertIn("assert w.wcs_pix2world", prompt)

    def test_verifier_patch_context_matches_quoted_diff_git_paths(self) -> None:
        context = format_verifier_test_patch_context(
            (
                'diff --git "a/astropy/wcs/tests/test space.py" '
                '"b/astropy/wcs/tests/test space.py"\n'
                "--- a/astropy/wcs/tests/test space.py\n"
                "+++ b/astropy/wcs/tests/test space.py\n"
                "@@ -1,2 +1,5 @@\n"
                " def test_existing():\n"
                "     pass\n"
                "+\n"
                "+def test_quoted_path_context():\n"
                "+    assert True\n"
            ),
            fail_to_pass=[
                "astropy/wcs/tests/test space.py::test_quoted_path_context",
            ],
        )

        self.assertIn('diff --git "a/astropy/wcs/tests/test space.py"', context)
        self.assertIn("def test_quoted_path_context", context)

    def test_prompt_guides_boundary_safe_implementation_edits(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("When editing implementation Python files", prompt)
        self.assertIn("smallest statement or local block edit", prompt)
        self.assertIn("read_file` tool and its `symbol` argument", prompt)
        self.assertIn("Keep `replace_range` start/end lines outside docstring blocks", prompt)
        self.assertIn("function/class headers", prompt)
        self.assertIn("docstring delimiters", prompt)
        self.assertIn("Do not paste a full `def` or `class`", prompt)
        self.assertIn("nested helper `def`s", prompt)
        self.assertIn("branch scaffolding", prompt)
        self.assertIn("restore that surrounding region from `HEAD` first", prompt)
        self.assertIn("minimal statement-level fix", prompt)
        self.assertIn("before the next definition", prompt)

    def test_prompt_guides_truncated_output_to_symbol_first_reread(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("tool output is truncated", prompt)
        self.assertIn("use `grep` to locate the exact symbol", prompt)
        self.assertIn("use the `read_file` tool with its `symbol` argument", prompt)
        self.assertIn("do not repeat another broad dump", prompt)

    def test_prompt_guides_dependency_collection_failure_before_editing(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("fails during import/collection", prompt)
        self.assertIn("do not keep rerunning the same command before editing", prompt)
        self.assertIn("make the required source diff first", prompt)

    def test_prompt_guides_no_diff_step_limit_recovery_to_edit_first(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("no-diff or step-limit attempt", prompt)
        self.assertIn("auditable source diff", prompt)
        self.assertIn("inspect a content diff", prompt)
        self.assertIn("only then run verification", prompt)

    def test_prompt_guides_downstream_semantic_trace_tasks(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
        })

        self.assertIn("parser/formatter/regex/settings URL/migration/system-check", prompt)
        self.assertIn("downstream consumer", prompt)
        self.assertIn("value-conversion path", prompt)
        self.assertIn("error-construction path", prompt)

    def test_prompt_consumes_structured_semantic_hints_into_short_checklist(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "semanticInspectionHints": {
                "entryPaths": ["src/entry.py"],
                "testOraclePaths": ["tests/test_entry.py"],
                "oracleNames": ["test_entry_roundtrip"],
                "symbolLikeNames": ["EntryParser"],
                "constants": ["NO"],
                "downstreamTargets": ["downstream settings/prefix consumer"],
                "verifierPatchContextPresent": True,
            },
            "semanticInspectionNeighborhood": [
                {
                    "resolvedPath": "src/downstream.py",
                    "reason": "downstream consumer",
                    "sourceHint": "downstream settings/prefix consumer",
                    "source": "repository_impact_report",
                },
                {
                    "resolvedPath": "tests/test_entry.py",
                    "reason": "nearby assertion file",
                    "sourceHint": "test_entry_roundtrip",
                },
            ],
        })

        self.assertIn("Structured semantic inspection checklist:", prompt)
        self.assertIn("entry path: src/entry.py", prompt)
        self.assertIn("test oracle: tests/test_entry.py", prompt)
        self.assertIn(
            "semantic neighbor: src/downstream.py (downstream consumer; downstream settings/prefix consumer; repository_impact_report)",
            prompt,
        )
        self.assertIn("downstream check: downstream settings/prefix consumer", prompt)
        self.assertIn("assertion/test name: test_entry_roundtrip", prompt)
        self.assertIn("symbol/function name: EntryParser", prompt)
        self.assertIn("expected value/constant: NO", prompt)
        self.assertIn(
            "verifier-added test patch context is the oracle if the test is absent locally",
            prompt,
        )
        self.assertIn("Patch is incomplete unless each listed target is read", prompt)
        self.assertNotIn("Semantic inspection hints:", prompt)
        self.assertNotIn("Semantic inspection neighborhood:", prompt)

    def test_semantic_checklist_keeps_high_value_categories_when_path_lists_are_saturated(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "semanticInspectionHints": {
                "entryPaths": [
                    "src/entry_a.py",
                    "src/entry_b.py",
                    "src/entry_c.py",
                    "src/entry_d.py",
                ],
                "testOraclePaths": [
                    "tests/test_a.py",
                    "tests/test_b.py",
                    "tests/test_c.py",
                    "tests/test_d.py",
                ],
                "oracleNames": ["test_entry_roundtrip"],
                "symbolLikeNames": ["EntryParser"],
                "constants": ["NO"],
                "downstreamTargets": ["parser/value-conversion path"],
                "verifierPatchContextPresent": True,
            },
            "semanticInspectionNeighborhood": [
                {
                    "resolvedPath": "src/value_parser.py",
                    "reason": "definition/callee neighborhood",
                    "sourceHint": "EntryParser",
                },
            ],
        })

        checklist_start = prompt.index("Structured semantic inspection checklist:")
        checklist_end = prompt.find("\n\n", checklist_start)
        checklist = prompt[
            checklist_start:
            checklist_end if checklist_end >= 0 else len(prompt)
        ]
        semantic_items = [
            line for line in checklist.splitlines()
            if line.startswith("- ") and not line.startswith("- Before ") and not line.startswith("- Patch ")
        ]

        self.assertLessEqual(len(semantic_items), MAX_SEMANTIC_CHECKLIST_ITEMS)
        self.assertIn("entry path: src/entry_a.py", checklist)
        self.assertIn("test oracle: tests/test_a.py", checklist)
        self.assertIn(
            "semantic neighbor: src/value_parser.py (definition/callee neighborhood; EntryParser)",
            checklist,
        )
        self.assertIn("downstream check: parser/value-conversion path", checklist)
        self.assertIn("assertion/test name: test_entry_roundtrip", checklist)
        self.assertIn("symbol/function name: EntryParser", checklist)
        self.assertIn("expected value/constant: NO", checklist)
        self.assertIn(
            "verifier-added test patch context is the oracle if the test is absent locally",
            checklist,
        )

    def test_prompt_guides_layout_affecting_option_closure(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": (
                "Add a new option that changes emitted table layout and row offsets when parsing."
            ),
            "verified_findings": [
                "The new option changes row offsets that downstream readers still assume are fixed.",
            ],
        })

        self.assertIn("layout-affecting option", prompt)
        self.assertIn("option entry point", prompt)
        self.assertIn("downstream reader, consumer, or test", prompt)
        self.assertIn("row/column offsets", prompt)

    def test_prompt_guides_multi_entry_api_matrix_closure(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": (
                "Fix the API so list, array, and scalar input forms all honor the same contract."
            ),
            "verified_findings": [
                "One visible input representation was fixed, but sibling forms remain uncovered.",
            ],
        })

        self.assertIn("multi-entry API", prompt)
        self.assertIn("sibling entry forms", prompt)
        self.assertIn("list/array/scalar", prompt)
        self.assertIn("same semantic contract", prompt)

    def test_layout_trigger_still_detects_header_rows_keyword_argument_case(self) -> None:
        self.assertTrue(looks_like_layout_affecting_option_task(
            problem_statement=(
                "Please support header rows in RestructuredText output. "
                "TypeError: RST.__init__() got an unexpected keyword argument 'header_rows'."
            ),
            hints_text="",
            verified_findings=[],
        ))

    def test_multi_entry_trigger_ignores_matrix_bug_without_sibling_forms(self) -> None:
        self.assertFalse(looks_like_multi_entry_api_matrix_task(
            problem_statement=(
                "Modeling's separability_matrix does not compute separability correctly. "
                "The outputs and inputs are no longer separable, and the output array is wrong."
            ),
            hints_text="",
            verified_findings=[],
        ))

    def test_multi_entry_trigger_ignores_noisy_api_and_numpy_mentions(self) -> None:
        self.assertFalse(looks_like_multi_entry_api_matrix_task(
            problem_statement=(
                "ascii.qdp Table format assumes QDP commands are upper case. "
                "Versions: Numpy 1.24.1."
            ),
            hints_text=(
                "See the API docs and send a message to the development mailing list."
            ),
            verified_findings=[],
        ))

    def test_multi_entry_trigger_detects_scalar_and_list_argument_contract_case(self) -> None:
        self.assertTrue(looks_like_multi_entry_api_matrix_task(
            problem_statement=(
                "Make scalar and list arguments behave consistently so both forms "
                "honor the same contract."
            ),
            hints_text="",
            verified_findings=[],
        ))

    def test_multi_entry_trigger_ignores_single_list_argument_without_contrast_cue(self) -> None:
        self.assertFalse(looks_like_multi_entry_api_matrix_task(
            problem_statement=(
                "Ensure the function accepts a single list argument without raising."
            ),
            hints_text="",
            verified_findings=[],
        ))

    def test_pre_submit_prompt_summarizes_wrapper_managed_docker_command(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "pre_submit_verification_commands": [
                "wsl -d Ubuntu-24.04 sh -lc \"docker run --rm -v /repo:/candidate:ro "
                "-v /tmp/test.patch:/tmp/swebench-test.patch:ro image /bin/bash -lc "
                "'git apply -v /tmp/swebench-test.patch && "
                "PYTHONPATH=/testbed python tests/runtests.py app.tests.Target.test_one app.tests.Target.test_two'\"",
            ],
        })

        self.assertIn("Wrapper pre-submit verification checks that must pass:", prompt)
        self.assertIn("do not spend tool budget running raw wrapper-managed docker/wsl commands", prompt)
        self.assertIn(
            "- wrapper-managed pre-submit: python tests/runtests.py app.tests.Target.test_one app.tests.Target.test_two",
            prompt,
        )
        self.assertNotIn("docker run --rm", prompt)

    def test_pre_submit_prompt_preserves_quoted_pytest_keyword_summary(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "pre_submit_verification_commands": [
                "wsl -d Ubuntu-24.04 sh -lc \"docker run --rm image /bin/bash -lc "
                "'python -m pytest -xvs tests/foo.py -k \"Foo and test_bar\"'\"",
            ],
        })

        self.assertIn(
            '- wrapper-managed pre-submit: python -m pytest -xvs tests/foo.py -k "Foo and test_bar"',
            prompt,
        )
        self.assertNotIn("- wrapper-managed pre-submit: python -m pytest -xvs tests/foo.py -k \n", prompt)

    def test_pre_submit_prompt_falls_back_for_shell_control_after_test_command(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "pre_submit_verification_commands": [
                "wsl -d Ubuntu-24.04 sh -lc \"docker run --rm image /bin/bash -lc "
                "'python tests/runtests.py app.tests.Target.test_one | tee out.txt'\"",
            ],
        })

        self.assertIn(
            "- wrapper-managed pre-submit command (runs automatically after patch export)",
            prompt,
        )
        self.assertNotIn("tee out.txt", prompt)

    def test_pre_submit_prompt_keeps_plain_commands_unchanged_in_mixed_list(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "pre_submit_verification_commands": [
                "python -m pytest -q tests/plain.py",
                "wsl -d Ubuntu-24.04 sh -lc \"docker run --rm image /bin/bash -lc "
                "'python tests/runtests.py app.tests.Target.test_one'\"",
            ],
        })

        self.assertIn("- python -m pytest -q tests/plain.py", prompt)
        self.assertIn(
            "- wrapper-managed pre-submit: python tests/runtests.py app.tests.Target.test_one",
            prompt,
        )

    def test_required_changed_files_prompt_sets_edit_first_invariant(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "required_changed_files": [
                "src/a.py",
                "src/b.py",
            ],
        })

        self.assertIn("Required changed files for an acceptable fix:", prompt)
        self.assertIn("- src/a.py", prompt)
        self.assertIn("each listed file must have a minimal non-empty diff", prompt)
        self.assertIn("before broad reads, repeated reads, or semantic polish", prompt)
        self.assertIn("do not use shell-embedded scripts to modify files", prompt)
        self.assertIn("targeted grep or read_file line ranges", prompt)

    def test_richer_hints_prompt_includes_derived_verification_commands(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "tests/foo/test_bar.py::test_target",
                "test_callable_path (model_fields.test_filepathfield.FilePathFieldTests)",
            ],
            "PASS_TO_PASS": [
                "tests/foo/test_bar.py::test_regression",
            ],
        })

        self.assertIn("Suggested verification commands:", prompt)
        self.assertIn(
            "- python -m pytest -xvs tests/foo/test_bar.py::test_target",
            prompt,
        )
        self.assertIn(
            "- python -m pytest -xvs tests/foo/test_bar.py::test_regression",
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests/model_fields/test_filepathfield.py -k "test_callable_path"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests -k "FilePathFieldTests and test_callable_path"',
            prompt,
        )

    def test_pytest_parameterized_hint_uses_collectable_base_nodeid(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "astropy/modeling/tests/test_separable.py::test_separable[compound_model6-result6]",
            ],
        })

        self.assertIn(
            "- python -m pytest -xvs astropy/modeling/tests/test_separable.py::test_separable",
            prompt,
        )
        suggested = prompt.split("Fail-to-pass test hints:", 1)[0]
        self.assertNotIn("compound_model6-result6", suggested)

    def test_richer_hints_prompt_uses_explicit_verification_commands(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "tests/auto/test_generated.py::test_auto_one",
            ],
            "PASS_TO_PASS": [
                "tests/auto/test_generated.py::test_auto_two",
            ],
            "verification_commands": [
                "python -m pytest -xvs tests/a.py -k test_one",
                "python -m pytest -xvs tests/b.py -k test_two",
            ],
        })

        self.assertIn("Suggested verification commands:", prompt)
        self.assertIn("- python -m pytest -xvs tests/a.py -k test_one", prompt)
        self.assertIn("- python -m pytest -xvs tests/b.py -k test_two", prompt)
        self.assertNotIn(
            "- python -m pytest -xvs tests/auto/test_generated.py::test_auto_one",
            prompt,
        )
        self.assertNotIn(
            "- python -m pytest -xvs tests/auto/test_generated.py::test_auto_two",
            prompt,
        )
        self.assertIn("best-effort local checks", prompt)

    def test_richer_hints_prompt_normalizes_external_windows_runtests_commands(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "verification_commands": [
                r"C:\example\swebench-eval\SWE-bench\.venv\Scripts\python.exe tests/runtests.py settings_tests.tests.Target",
            ],
        })

        self.assertIn(
            "- python tests/runtests.py settings_tests.tests.Target",
            prompt,
        )
        self.assertNotIn(r"C:\example\swebench-eval", prompt)

    def test_richer_hints_prompt_normalizes_powershell_windows_runtests_commands(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "verification_commands": [
                r'& "C:\example\swebench-eval\SWE-bench\.venv\Scripts\python.exe" -X dev tests/runtests.py settings_tests.tests.Target',
                r"'C:\example\swebench-eval\SWE-bench\.venv\Scripts\python.exe' tests/runtests.py file_storage.tests",
            ],
        })

        self.assertIn(
            "- python tests/runtests.py settings_tests.tests.Target",
            prompt,
        )
        self.assertIn(
            "- python tests/runtests.py file_storage.tests",
            prompt,
        )
        self.assertNotIn(r"SWE-bench\.venv\Scripts\python.exe", prompt)

    def test_richer_hints_prompt_expands_additional_hint_budget(self) -> None:
        hints_text = "\n".join(f"line {index}" for index in range(1, 21))

        default_prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": DEFAULT_PROMPT_PROFILE,
            "hints_text": hints_text,
        })
        richer_prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "hints_text": hints_text,
        })

        self.assertNotIn("line 12", default_prompt)
        self.assertIn("line 12", richer_prompt)

    def test_unknown_prompt_profile_falls_back_to_default(self) -> None:
        self.assertEqual(normalize_prompt_profile("not-a-real-profile"), DEFAULT_PROMPT_PROFILE)

    def test_unittest_style_hint_under_tests_package_avoids_double_tests_prefix(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_callable_path (tests.model_fields.test_filepathfield.FilePathFieldTests)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs tests/model_fields/test_filepathfield.py -k "test_callable_path"',
            prompt,
        )
        self.assertNotIn("tests/tests/model_fields/test_filepathfield.py", prompt)

    def test_unittest_style_hint_with_package_local_tests_keeps_package_path(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_latex (sympy.printing.tests.test_latex.TestLatex)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs sympy/printing/tests/test_latex.py -k "test_latex"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs sympy/printing/tests -k "TestLatex and test_latex"',
            prompt,
        )

    def test_unittest_style_hint_with_module_name_equal_to_tests_avoids_double_tests_prefix(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_root (tests.RootTests)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs tests.py -k "test_root"',
            prompt,
        )
        self.assertNotIn("tests/tests.py", prompt)

    def test_unittest_style_hint_with_module_name_ending_in_tests_keeps_package_path(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_pkg (pkg.tests.RootTests)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs pkg/tests.py -k "test_pkg"',
            prompt,
        )

    def test_unittest_style_hint_with_top_level_tests_package_adds_repo_root_prefix(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_combine_media (forms_tests.tests.test_media.FormsMediaTestCase)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs tests/forms_tests/tests/test_media.py -k "test_combine_media"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests/forms_tests/tests -k "FormsMediaTestCase and test_combine_media"',
            prompt,
        )
        self.assertNotIn(
            '- python -m pytest -xvs forms_tests/tests/test_media.py -k "test_combine_media"',
            prompt,
        )

    def test_unittest_style_hint_with_top_level_tests_module_adds_repo_root_prefix(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_add_script_name_prefix (settings_tests.tests.MediaURLStaticURLPrefixTest)",
                "test_content_saving (file_storage.tests.FileSaveRaceConditionTest)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs tests/settings_tests/tests.py -k "test_add_script_name_prefix"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests/settings_tests/tests -k "MediaURLStaticURLPrefixTest and test_add_script_name_prefix"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests/file_storage/tests.py -k "test_content_saving"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests/file_storage/tests -k "FileSaveRaceConditionTest and test_content_saving"',
            prompt,
        )

    def test_unittest_style_hints_add_keyword_fallbacks_for_fail_and_pass(self) -> None:
        prompt = build_task_prompt({
            "problem_statement": "Fix the issue.",
            "prompt_profile": RICHER_HINTS_PROMPT_PROFILE,
            "FAIL_TO_PASS": [
                "test_callable_path (model_fields.test_filepathfield.FilePathFieldTests)",
            ],
            "PASS_TO_PASS": [
                "test_path (model_fields.test_filepathfield.FilePathFieldTests)",
            ],
        })

        self.assertIn(
            '- python -m pytest -xvs tests -k "FilePathFieldTests and test_callable_path"',
            prompt,
        )
        self.assertIn(
            '- python -m pytest -xvs tests -k "FilePathFieldTests and test_path"',
            prompt,
        )


if __name__ == "__main__":
    unittest.main()
