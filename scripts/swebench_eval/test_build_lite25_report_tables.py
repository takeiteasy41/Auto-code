from __future__ import annotations

import unittest

from .build_lite25_report_tables import build_efficiency_table, build_main_results_table


class Lite25ReportTablesTests(unittest.TestCase):
    def test_build_main_results_table_formats_rates(self) -> None:
        rows = build_main_results_table([
            (
                "Auto-code完整配置",
                "report.json",
                {
                    "total": 25,
                    "main_results": {
                        "official_resolved_count": 6,
                        "official_resolution_rate_total": 0.24,
                        "patch_generation_rate": 0.48,
                        "context_top1_hit_rate": 0.0,
                        "context_top5_hit_rate": 0.44,
                        "verification_execution_rate": 0.48,
                    },
                },
            )
        ])

        self.assertEqual(rows[0]["任务解决率/%"], 24.0)
        self.assertEqual(rows[0]["Top-5文件命中率/%"], 44.0)

    def test_build_efficiency_table_formats_efficiency(self) -> None:
        rows = build_efficiency_table([
            (
                "Direct-LLM基线",
                "report.json",
                {
                    "efficiency": {
                        "average_duration_min": 0.1234,
                        "average_model_turns": 1,
                        "average_tool_calls": 0,
                        "estimated_input_tokens_average": 1234.56,
                        "estimated_output_tokens_average": 78.9,
                        "estimated_average_cost": 0.00123456,
                    }
                },
            )
        ])

        self.assertEqual(rows[0]["平均运行时间/min"], 0.12)
        self.assertEqual(rows[0]["估算平均成本"], 0.001235)


if __name__ == "__main__":
    unittest.main()
