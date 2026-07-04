from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from scripts.swebench_eval.materialize_official_failure_retry import (
    build_official_failure_retry_override,
)


class OfficialFailureRetryMaterializationTests(unittest.TestCase):
    def test_materializes_failed_official_verification_into_retry_override(self) -> None:
        wrapper_meta = {
            "instance_id": "repo__issue-1",
            "patch_changed_files": ["pkg/core.py"],
            "structured_retry_target": {
                "repair_target": {
                    "kind": "previous_repair",
                    "path": "pkg/core.py",
                },
            },
            "semantic_inspection_observability": {
                "python_symbol_reads": [
                    {
                        "path": "pkg/core.py",
                        "symbol": "Widget.convert",
                    }
                ],
            },
        }
        official_report = {
            "repo__issue-1": {
                "patch_successfully_applied": True,
                "resolved": False,
                "tests_status": {
                    "FAIL_TO_PASS": {
                        "success": [],
                        "failure": ["tests/test_core.py::test_empty_input"],
                    },
                    "PASS_TO_PASS": {
                        "success": ["tests/test_core.py::test_existing_case"],
                        "failure": [],
                    },
                },
            }
        }
        eval_script = "\n".join([
            "git apply -v - <<'EOF_123'",
            "diff --git a/tests/test_core.py b/tests/test_core.py",
            "--- a/tests/test_core.py",
            "+++ b/tests/test_core.py",
            "@@ -1,2 +1,6 @@",
            " def test_existing_case():",
            "     assert True",
            "+",
            "+def test_empty_input():",
            "+    assert Widget().convert([]) == []",
            "EOF_123",
            "pytest -rA -vv tests/test_core.py",
        ])
        test_output = "\n".join([
            "tests/test_core.py::test_existing_case PASSED",
            "tests/test_core.py::test_empty_input FAILED",
            "=============== 1 failed, 1 passed in 0.20 seconds ===============",
        ])

        with tempfile.TemporaryDirectory() as temp_dir:
            patch_path = Path(temp_dir) / "patch.diff"
            patch_path.write_text(
                "diff --git a/pkg/core.py b/pkg/core.py\n"
                "--- a/pkg/core.py\n"
                "+++ b/pkg/core.py\n"
                "@@ -10,1 +10,1 @@\n"
                "-        return self._old(value)\n"
                "+        return self._new(value)\n",
                encoding="utf-8",
            )

            override = build_official_failure_retry_override(
                wrapper_meta=wrapper_meta,
                official_report=official_report,
                eval_script=eval_script,
                test_output=test_output,
                patch_text=patch_path.read_text(encoding="utf-8"),
            )

        self.assertEqual(override["instance_id"], "repo__issue-1")
        self.assertEqual(override["FAIL_TO_PASS"], ["tests/test_core.py::test_empty_input"])
        self.assertEqual(override["target_files"], ["pkg/core.py", "tests/test_core.py"])
        self.assertTrue(override["auto_pre_submit_verification"])
        self.assertTrue(override["pre_submit_apply_test_patch"])
        self.assertIn("def test_empty_input", override["test_patch"])
        self.assertIn("Official verification applied the previous patch", override["verified_findings"][0])
        self.assertIn("tests/test_core.py::test_empty_input", "\n".join(override["verified_findings"]))
        self.assertIn("semantically incomplete", "\n".join(override["implementation_guardrails"]))
        self.assertIn("tests/test_core.py::test_empty_input", override["retry_instructions"])

        retry_target = override["structured_retry_target"]
        self.assertEqual(retry_target["retry_mode"], "official_verification_failure_repair")
        self.assertEqual(
            retry_target["primary_repair_target"]["repair_target"]["path"],
            "pkg/core.py",
        )
        self.assertEqual(
            retry_target["primary_repair_target"]["repair_target"]["function"],
            "Widget.convert",
        )
        self.assertIn("reread_exact_python_symbol_body", retry_target["must_do_first"])
        self.assertIn("create_minimal_write_tool_diff", retry_target["must_do_first"])
        self.assertIn("verification_before_edit", retry_target["must_not_do"])

    def test_materializes_round_trip_header_row_hidden_test_findings(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            repo_root = Path(temp_dir) / "repo"
            source_path = repo_root / "astropy" / "io" / "ascii" / "rst.py"
            source_path.parent.mkdir(parents=True, exist_ok=True)
            source_path.write_text(
                "\n".join([
                    "class SimpleRSTData:",
                    "    start_line = 3",
                    "",
                    "class RST:",
                    "    _format_name = 'rst'",
                    "    data_class = SimpleRSTData",
                    "",
                    "    def __init__(self):",
                    "        super().__init__(delimiter_pad=None, bookend=False)",
                    "",
                    "    def write(self, lines):",
                    "        lines = super().write(lines)",
                    "        lines = [lines[1]] + lines + [lines[1]]",
                    "        return lines",
                    "",
                ]),
                encoding="utf-8",
            )
            wrapper_meta = {
                "instance_id": "astropy__astropy-14182",
                "repo_path": str(repo_root),
                "patch_changed_files": ["astropy/io/ascii/rst.py"],
                "structured_retry_target": {
                    "repair_target": {
                        "kind": "previous_repair",
                        "path": "astropy/io/ascii/rst.py",
                    },
                },
            }
            official_report = {
                "astropy__astropy-14182": {
                    "patch_successfully_applied": True,
                    "resolved": False,
                    "tests_status": {
                        "FAIL_TO_PASS": {
                            "success": [],
                            "failure": ["astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows"],
                        },
                        "PASS_TO_PASS": {
                            "success": ["astropy/io/ascii/tests/test_rst.py::test_write_normal"],
                            "failure": [],
                        },
                    },
                }
            }
            eval_script = "\n".join([
                "git apply -v - <<'EOF_123'",
                "diff --git a/astropy/io/ascii/tests/test_rst.py b/astropy/io/ascii/tests/test_rst.py",
                "--- a/astropy/io/ascii/tests/test_rst.py",
                "+++ b/astropy/io/ascii/tests/test_rst.py",
                "@@ -185,3 +189,27 @@",
                "+def test_rst_with_header_rows():",
                '+    tbl = QTable.read(lines, format="ascii.rst", header_rows=["name", "unit", "dtype"])',
                '+    tbl.write(out, format="ascii.rst", header_rows=["name", "unit", "dtype"])',
                "+    assert out.getvalue().splitlines() == lines",
                "EOF_123",
            ])
            test_output = "\n".join([
                "astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows FAILED",
                "ValueError: Column wave failed to convert: could not convert string to float: 'float64'",
            ])
            patch_text = (
                "diff --git a/astropy/io/ascii/rst.py b/astropy/io/ascii/rst.py\n"
                "--- a/astropy/io/ascii/rst.py\n"
                "+++ b/astropy/io/ascii/rst.py\n"
                "@@ -8,2 +8,2 @@ class RST:\n"
                "-    def __init__(self):\n"
                "-        super().__init__(delimiter_pad=None, bookend=False)\n"
                "+    def __init__(self, header_rows=None):\n"
                "+        super().__init__(delimiter_pad=None, bookend=False, header_rows=header_rows)\n"
            )

            override = build_official_failure_retry_override(
                wrapper_meta=wrapper_meta,
                official_report=official_report,
                eval_script=eval_script,
                test_output=test_output,
                patch_text=patch_text,
            )

        findings_text = "\n".join(override["verified_findings"])
        guardrails_text = "\n".join(override["implementation_guardrails"])
        retry_text = override["retry_instructions"]
        repair_target = override["structured_retry_target"]["repair_target"]

        self.assertIn("read/write round-trip", findings_text)
        self.assertIn("ascii.rst", findings_text)
        self.assertIn("header_rows=[name, unit, dtype]", findings_text)
        self.assertIn("float64", findings_text)
        self.assertIn("constructor/kwarg acceptance alone", guardrails_text)
        self.assertIn("data-start/header-position logic", guardrails_text)
        self.assertIn("emit-side header/separator logic", retry_text)
        self.assertIn("round-trip symmetry", " ".join(repair_target["semantic_contract_hints"]))
        self.assertEqual(repair_target["file"], "astropy/io/ascii/rst.py")
        self.assertEqual(repair_target["function"], "RST.__init__")
        self.assertEqual(
            [entry["symbol"] for entry in repair_target["implementation_context_reads"]],
            ["RST.__init__", "RST.write"],
        )
        self.assertIn("assert out.getvalue().splitlines() == lines", repair_target["verifier_test_patch_context"])
        self.assertEqual(repair_target["previous_patch_shape"]["files"], ["astropy/io/ascii/rst.py"])
        self.assertTrue(repair_target["previous_patch_hunks"])
        self.assertEqual(repair_target["round_trip_contract"]["failure_mode"], "header_metadata_consumed_as_data")
        self.assertIn(
            "fix_entrypoint_without_parse_emit_symmetry",
            override["structured_retry_target"]["must_not_do"],
        )


if __name__ == "__main__":
    unittest.main()
