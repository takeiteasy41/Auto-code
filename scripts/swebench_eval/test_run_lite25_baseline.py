from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from .run_lite25_baseline import (
    build_query_terms,
    extract_patch,
    rank_text_files,
)


class Lite25BaselineRunnerTests(unittest.TestCase):
    def test_extract_patch_from_fenced_diff(self) -> None:
        response = "Here is the patch:\n```diff\ndiff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+b\n```"

        self.assertTrue(extract_patch(response).startswith("diff --git a/a.py b/a.py"))

    def test_query_terms_keep_python_paths(self) -> None:
        terms = build_query_terms("Run django/forms/widgets.py::test_attrs and fix Widget.")

        self.assertIn("django/forms/widgets.py", terms)
        self.assertIn("widget", terms)

    def test_rank_text_files_uses_path_and_content(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / "src").mkdir()
            (root / "src" / "target.py").write_text(
                "def parse_http_date(value):\n    return value\n",
                encoding="utf-8",
            )
            (root / "src" / "other.py").write_text("def unrelated(): pass\n", encoding="utf-8")

            ranked = rank_text_files(root, ["parse_http_date"])

        self.assertEqual(ranked[0][0], "src/target.py")


if __name__ == "__main__":
    unittest.main()
