from __future__ import annotations

import unittest
from pathlib import Path

from scripts.swebench_wrapper.oracle_overrides import (
    extract_oracle_overrides,
    infer_model_name_and_run_id,
)


class OracleOverridesTests(unittest.TestCase):
    def test_infer_model_name_and_run_id_from_report_filename(self) -> None:
        report_path = Path(
            "E:/tmp/auto-code+model.auto_code_example_run_001_official.json"
        )

        model_name, run_id = infer_model_name_and_run_id(report_path)

        self.assertEqual(model_name, "auto-code+model")
        self.assertEqual(run_id, "auto_code_example_run_001_official")

    def test_extract_datetime_century_findings(self) -> None:
        findings, guardrails, oracle_rules = extract_oracle_overrides(
            instance_id="django__django-11848",
            test_output=(
                "FAIL: test_parsing_rfc850 (utils_tests.test_http.HttpDateProcessingTests) "
                "(rfc850str='Tuesday, 10-Nov-70 08:49:37 GMT')\n"
                "Traceback (most recent call last):\n"
                "  File \"/testbed/tests/utils_tests/test_http.py\", line 340, in test_parsing_rfc850\n"
                "    self.assertEqual(datetime.utcfromtimestamp(parsed), expected_date)\n"
                "AssertionError: datetime.datetime(3870, 11, 10, 8, 49, 37) != "
                "datetime.datetime(1970, 11, 10, 8, 49, 37)\n"
            ),
        )

        self.assertTrue(any("earlier-century datetime" in finding for finding in findings))
        self.assertTrue(any("century-selection logic" in finding for finding in findings))
        self.assertIn(
            "Official failing tests included: utils_tests.test_http.HttpDateProcessingTests.test_parsing_rfc850.",
            findings,
        )
        self.assertEqual(guardrails, [])
        self.assertEqual(len(oracle_rules), 1)
        self.assertEqual(oracle_rules[0]["kind"], "datetime_two_digit_year_rollover")
        self.assertEqual(oracle_rules[0]["rollback_if_future_years_gt"], 50)
        self.assertEqual(oracle_rules[0]["rollback_years"], 100)
        self.assertTrue(oracle_rules[0]["single_century_adjustment"])
        self.assertEqual(oracle_rules[0]["examples"][0]["parsed_two_digit_year"], 70)
        self.assertEqual(oracle_rules[0]["examples"][0]["expected_full_year"], 1970)
        self.assertEqual(
            oracle_rules[0]["examples"][0]["input_http_date"],
            "Tuesday, 10-Nov-70 08:49:37 GMT",
        )

    def test_extract_warning_hint_findings(self) -> None:
        findings, guardrails, oracle_rules = extract_oracle_overrides(
            instance_id="django__django-11630",
            test_output=(
                "FAIL: test_collision_in_same_app_database_routers_installed "
                "(check_framework.test_model_checks.DuplicateDBTableTests)\n"
                "- [<Warning: level=30, msg=\"db_table 'test_table' is used by multiple models: "
                "check_framework.Model1, check_framework.Model2.\", hint=None, obj='test_table', "
                "id='models.W035'>]\n"
                "+ [<Warning: level=30, msg=\"db_table 'test_table' is used by multiple models: "
                "check_framework.Model1, check_framework.Model2.\", hint='You have configured "
                "settings.DATABASE_ROUTERS. Verify that check_framework.Model1, "
                "check_framework.Model2 are correctly routed to separate databases.', "
                "obj='test_table', id='models.W035'>]\n"
            ),
        )

        self.assertIn(
            "Official oracle expects `models.W035` to include a non-empty warning hint: "
            "You have configured settings.DATABASE_ROUTERS. Verify that check_framework.Model1, "
            "check_framework.Model2 are correctly routed to separate databases.",
            findings,
        )
        self.assertIn(
            "Do not emit `models.W035` with `hint=None` when official expectations include a concrete remediation or routing hint.",
            guardrails,
        )
        self.assertEqual(oracle_rules, [])

    def test_generated_override_shape_uses_low_noise_hints_and_generic_guardrail(self) -> None:
        findings, guardrails, oracle_rules = extract_oracle_overrides(
            instance_id="django__django-11630",
            test_output=(
                "FAIL: test_collision_in_same_app_database_routers_installed "
                "(check_framework.test_model_checks.DuplicateDBTableTests)\n"
                "- [<Warning: level=30, msg=\"db_table 'test_table' is used by multiple models: "
                "check_framework.Model1, check_framework.Model2.\", hint=None, obj='test_table', "
                "id='models.W035'>]\n"
                "+ [<Warning: level=30, msg=\"db_table 'test_table' is used by multiple models: "
                "check_framework.Model1, check_framework.Model2.\", hint='You have configured "
                "settings.DATABASE_ROUTERS. Verify that check_framework.Model1, "
                "check_framework.Model2 are correctly routed to separate databases.', "
                "obj='test_table', id='models.W035'>]\n"
            ),
        )

        override = {
            "instance_id": "django__django-11630",
            "hints_text": "",
            "oracle_rules": oracle_rules,
            "verified_findings": findings,
            "implementation_guardrails": [
                *guardrails,
                (
                    "For an official-oracle-informed rerun, prefer implementation changes over "
                    "rewriting checked-in tests. Do not modify existing tests solely to encode the "
                    "oracle unless the issue clearly requires a public test update."
                ),
            ],
        }

        self.assertEqual(override["hints_text"], "")
        self.assertEqual(override["oracle_rules"], [])
        self.assertTrue(any(
            "official-oracle-informed rerun" in item
            for item in override["implementation_guardrails"]
        ))


if __name__ == "__main__":
    unittest.main()
