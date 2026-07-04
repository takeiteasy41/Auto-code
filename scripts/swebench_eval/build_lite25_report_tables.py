from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Combine SWE-bench Lite25 evaluation reports into result tables."
    )
    parser.add_argument(
        "--report",
        action="append",
        default=[],
        help="Label=path to lite25-report.json. Can be repeated.",
    )
    parser.add_argument("--output-md", required=True)
    parser.add_argument("--output-json", required=True)
    args = parser.parse_args()

    reports = [load_labeled_report(value) for value in args.report]
    payload = {
        "reports": [
            {
                "label": label,
                "path": path,
                "main_results": report.get("main_results", {}),
                "efficiency": report.get("efficiency", {}),
            }
            for label, path, report in reports
        ],
        "main_results_table": build_main_results_table(reports),
        "efficiency_table": build_efficiency_table(reports),
    }
    output_json = Path(args.output_json)
    output_md = Path(args.output_md)
    output_json.parent.mkdir(parents=True, exist_ok=True)
    output_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    output_md.write_text(render_markdown(payload), encoding="utf-8")
    print(json.dumps({"output_json": str(output_json), "output_md": str(output_md)}, indent=2))
    return 0


def load_labeled_report(value: str) -> tuple[str, str, dict[str, Any]]:
    if "=" not in value:
        raise ValueError(f"report argument must be Label=path, got {value!r}")
    label, raw_path = value.split("=", 1)
    path = Path(raw_path)
    return label, str(path), json.loads(path.read_text(encoding="utf-8"))


def build_main_results_table(reports: list[tuple[str, str, dict[str, Any]]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for label, _path, report in reports:
        main = report.get("main_results", {})
        rows.append({
            "方案": label,
            "任务数N": report.get("total", 0),
            "解决数S": main.get("official_resolved_count", 0),
            "任务解决率/%": percent(main.get("official_resolution_rate_total")),
            "补丁生成率/%": percent(main.get("patch_generation_rate")),
            "Top-1文件命中率/%": percent(main.get("context_top1_hit_rate")),
            "Top-5文件命中率/%": percent(main.get("context_top5_hit_rate")),
            "验证执行率/%": percent(main.get("verification_execution_rate")),
        })
    return rows


def build_efficiency_table(reports: list[tuple[str, str, dict[str, Any]]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for label, _path, report in reports:
        efficiency = report.get("efficiency", {})
        rows.append({
            "方案": label,
            "平均运行时间/min": round_float(efficiency.get("average_duration_min")),
            "平均模型轮次": round_float(efficiency.get("average_model_turns")),
            "平均工具调用次数": round_float(efficiency.get("average_tool_calls")),
            "平均输入token": round_float(efficiency.get("estimated_input_tokens_average")),
            "平均输出token": round_float(efficiency.get("estimated_output_tokens_average")),
            "估算平均成本": round_float(efficiency.get("estimated_average_cost"), digits=6),
        })
    return rows


def percent(value: Any) -> float:
    try:
        return round(float(value) * 100, 2)
    except (TypeError, ValueError):
        return 0.0


def round_float(value: Any, *, digits: int = 2) -> float:
    try:
        return round(float(value), digits)
    except (TypeError, ValueError):
        return 0.0


def render_markdown(payload: dict[str, Any]) -> str:
    lines = [
        "# SWE-bench Lite25 Result Tables",
        "",
        "## Main Results",
        "",
        render_table(payload["main_results_table"]),
        "",
        "## Efficiency and Cost",
        "",
        render_table(payload["efficiency_table"]),
        "",
    ]
    return "\n".join(lines)


def render_table(rows: list[dict[str, Any]]) -> str:
    if not rows:
        return "_No rows._"
    headers = list(rows[0].keys())
    lines = [
        "| " + " | ".join(headers) + " |",
        "| " + " | ".join("---" for _ in headers) + " |",
    ]
    for row in rows:
        lines.append("| " + " | ".join(str(row.get(header, "")) for header in headers) + " |")
    return "\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())
