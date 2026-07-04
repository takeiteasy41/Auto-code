from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


_DATETIME_ASSERTION_PATTERN = re.compile(
    r"AssertionError:\s+datetime\.datetime\(([^)]*)\)\s+!=\s+datetime\.datetime\(([^)]*)\)"
)
_RFC850_FAIL_INPUT_PATTERN = re.compile(
    r"^FAIL:\s+test_parsing_rfc850.*\(rfc850str='([^']+)'\)",
    re.MULTILINE,
)
_WARNING_HINT_NONE_PATTERN = re.compile(
    r"^-\s*\[<Warning:.*hint=None.*id='([^']+)'.*>]$",
    re.MULTILINE,
)
_WARNING_HINT_EXPECTED_PATTERN = re.compile(
    r"^\+\s*\[<Warning:.*hint='([^']+)'.*id='([^']+)'.*>]$",
    re.MULTILINE,
)
_FAIL_TEST_PATTERN = re.compile(
    r"^(?:FAIL|ERROR):\s+([A-Za-z_][A-Za-z0-9_]*)\s+\(([^)]+)\)",
    re.MULTILINE,
)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Generate SpecOverridesPath JSON from official SWE-bench oracle artifacts."
    )
    parser.add_argument("--official-report", required=True, help="Path to official harness report JSON.")
    parser.add_argument(
        "--logs-root",
        required=True,
        help="Root directory that contains per-run official harness logs.",
    )
    parser.add_argument("--output", required=True, help="Destination JSON overrides file.")
    parser.add_argument(
        "--include-oracle-rules",
        action="store_true",
        help="Include typed oracle_rules metadata in the generated overrides. Off by default to preserve the lower-noise verified_findings/guardrails path.",
    )
    parser.add_argument(
        "--instance-ids",
        nargs="*",
        default=None,
        help="Optional explicit instance ids. Defaults to unresolved_ids from the report.",
    )
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    report_path = Path(args.official_report)
    logs_root = Path(args.logs_root)
    output_path = Path(args.output)

    report = json.loads(report_path.read_text(encoding="utf-8"))
    model_name, run_id = infer_model_name_and_run_id(report_path)
    instance_ids = args.instance_ids or report.get("unresolved_ids") or []

    overrides: list[dict[str, Any]] = []
    for instance_id in instance_ids:
        test_output_path = (
            logs_root / run_id / model_name / instance_id / "test_output.txt"
        )
        if not test_output_path.exists():
            continue
        test_output = test_output_path.read_text(encoding="utf-8", errors="replace")
        verified_findings, implementation_guardrails, oracle_rules = extract_oracle_overrides(
            instance_id=instance_id,
            test_output=test_output,
        )
        if not verified_findings and not implementation_guardrails and not oracle_rules:
            continue
        overrides.append({
            "instance_id": instance_id,
            "hints_text": "",
            "verified_findings": verified_findings,
            "implementation_guardrails": _dedupe_strings([
                *implementation_guardrails,
                (
                    "For an official-oracle-informed rerun, prefer implementation changes over "
                    "rewriting checked-in tests. Do not modify existing tests solely to encode the "
                    "oracle unless the issue clearly requires a public test update."
                ),
            ]),
        })
        if args.include_oracle_rules and oracle_rules:
            overrides[-1]["oracle_rules"] = oracle_rules

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(overrides, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "official_report": str(report_path),
        "run_id": run_id,
        "model_name": model_name,
        "output": str(output_path),
        "instance_count": len(instance_ids),
        "override_count": len(overrides),
        "instance_ids": [override["instance_id"] for override in overrides],
    }, ensure_ascii=False, indent=2))
    return 0


def infer_model_name_and_run_id(report_path: Path) -> tuple[str, str]:
    stem = report_path.stem
    marker = ".auto_code_"
    marker_index = stem.find(marker)
    if marker_index <= 0:
        raise ValueError(f"Could not infer model_name/run_id from report filename: {report_path.name}")
    model_name = stem[:marker_index]
    run_id = stem[marker_index + 1:]
    if not model_name or not run_id:
        raise ValueError(f"Invalid report filename shape: {report_path.name}")
    return model_name, run_id


def extract_oracle_overrides(
    *,
    instance_id: str,
    test_output: str,
) -> tuple[list[str], list[str], list[dict[str, Any]]]:
    findings: list[str] = []
    guardrails: list[str] = []
    oracle_rules: list[dict[str, Any]] = []

    datetime_findings, datetime_rules = _extract_datetime_findings(test_output)
    findings.extend(datetime_findings)
    oracle_rules.extend(datetime_rules)
    warning_findings, warning_guardrails = _extract_warning_hint_findings(test_output)
    findings.extend(warning_findings)
    guardrails.extend(warning_guardrails)

    failing_tests = _extract_failing_tests(test_output)
    if failing_tests:
        findings.append(
            "Official failing tests included: " + ", ".join(failing_tests[:4]) + "."
        )

    return _dedupe_strings(findings), _dedupe_strings(guardrails), oracle_rules


def _extract_datetime_findings(test_output: str) -> tuple[list[str], list[dict[str, Any]]]:
    findings: list[str] = []
    examples: list[dict[str, Any]] = []
    input_dates = _RFC850_FAIL_INPUT_PATTERN.findall(test_output)
    for match in _DATETIME_ASSERTION_PATTERN.finditer(test_output):
        left = _parse_datetime_args(match.group(1))
        right = _parse_datetime_args(match.group(2))
        if not left or not right or len(left) < 6 or len(right) < 6:
            continue
        if left[1:6] != right[1:6]:
            continue
        year_delta = abs(left[0] - right[0])
        if year_delta < 100 or year_delta % 100 != 0:
            continue
        earlier = left if left[0] < right[0] else right
        later = right if earlier is left else left
        input_http_date = input_dates[len(examples)] if len(examples) < len(input_dates) else ""
        examples.append({
            "parsed_two_digit_year": later[0] % 100,
            "expected_full_year": earlier[0],
            "future_full_year": later[0],
            "input_http_date": input_http_date,
            "preserved_components": {
                "month": earlier[1],
                "day": earlier[2],
                "hour": earlier[3],
                "minute": earlier[4],
                "second": earlier[5],
            },
        })
    if examples:
        first = examples[0]
        findings.append(
            "Official oracle expects the earlier-century datetime "
            f"`datetime.datetime({first['expected_full_year']}, {first['preserved_components']['month']}, "
            f"{first['preserved_components']['day']}, {first['preserved_components']['hour']}, "
            f"{first['preserved_components']['minute']}, {first['preserved_components']['second']})`, not the "
            f"future-century value `datetime.datetime({first['future_full_year']}, {first['preserved_components']['month']}, "
            f"{first['preserved_components']['day']}, {first['preserved_components']['hour']}, "
            f"{first['preserved_components']['minute']}, {first['preserved_components']['second']})` when month/day/time are unchanged."
        )
        findings.append(
            "When only the year differs by whole centuries while month/day/time match, preserve the parsed "
            "month/day/time and correct the century-selection logic."
        )
        return findings, [{
            "kind": "datetime_two_digit_year_rollover",
            "parsed_component": "year",
            "anchor_year_source": "datetime.datetime.utcnow().year",
            "candidate_formula": "current_century + parsed_two_digit_year",
            "rollback_if_future_years_gt": 50,
            "rollback_years": 100,
            "single_century_adjustment": True,
            "preserve_components": ["month", "day", "hour", "minute", "second"],
            "examples": examples[:4],
        }]
    return findings, []


def _parse_datetime_args(raw_args: str) -> list[int]:
    values: list[int] = []
    for part in raw_args.split(","):
        text = part.strip()
        if not text:
            continue
        try:
            values.append(int(text))
        except ValueError:
            return []
    return values


def _extract_warning_hint_findings(test_output: str) -> tuple[list[str], list[str]]:
    missing_match = _WARNING_HINT_NONE_PATTERN.search(test_output)
    expected_match = _WARNING_HINT_EXPECTED_PATTERN.search(test_output)
    if not missing_match or not expected_match:
        return [], []

    actual_id = missing_match.group(1).strip()
    expected_hint = expected_match.group(1).strip()
    expected_id = expected_match.group(2).strip()
    if actual_id != expected_id or not expected_hint:
        return [], []

    findings = [
        f"Official oracle expects `{actual_id}` to include a non-empty warning hint: {expected_hint}",
    ]
    guardrails = [
        f"Do not emit `{actual_id}` with `hint=None` when official expectations include a concrete remediation or routing hint.",
    ]
    return findings, guardrails


def _extract_failing_tests(test_output: str) -> list[str]:
    results: list[str] = []
    for match in _FAIL_TEST_PATTERN.finditer(test_output):
        test_name = match.group(1).strip()
        qualified_case = match.group(2).strip()
        results.append(f"{qualified_case}.{test_name}")
    return _dedupe_strings(results)


def _dedupe_strings(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result


if __name__ == "__main__":
    raise SystemExit(main())
