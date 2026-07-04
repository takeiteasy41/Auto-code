from __future__ import annotations

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path


def _load_sitecustomize_module():
    path = Path(__file__).with_name("harness_sitecustomize") / "sitecustomize.py"
    spec = importlib.util.spec_from_file_location("autocode_harness_sitecustomize", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class HarnessSiteCustomizeCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        self._old_build_dir = os.environ.get("AUTO_CODE_SWEBENCH_BUILD_IMAGES_LOG_DIR")

    def tearDown(self) -> None:
        if self._old_build_dir is None:
            os.environ.pop("AUTO_CODE_SWEBENCH_BUILD_IMAGES_LOG_DIR", None)
        else:
            os.environ["AUTO_CODE_SWEBENCH_BUILD_IMAGES_LOG_DIR"] = self._old_build_dir

    def test_recovers_requirements_from_cached_instance_env_build_logs(self) -> None:
        module = _load_sitecustomize_module()
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            os.environ["AUTO_CODE_SWEBENCH_BUILD_IMAGES_LOG_DIR"] = str(root)
            instance_dir = root / "instances" / "sweb.eval.x86_64.django__django-11630__latest"
            env_dir = root / "env" / "sweb.env.py.x86_64.abc123__latest"
            instance_dir.mkdir(parents=True)
            env_dir.mkdir(parents=True)
            (instance_dir / "setup_repo.sh").write_text(
                "git clone -o origin https://github.com/django/django /testbed\n"
                "git reset --hard abcdef123456\n",
                encoding="utf-8",
            )
            (instance_dir / "Dockerfile").write_text(
                "FROM --platform=linux/x86_64 sweb.env.py.x86_64.abc123:latest\n",
                encoding="utf-8",
            )
            (env_dir / "setup_env.sh").write_text(
                "cat <<'EOF_REQS' > $HOME/requirements.txt\n"
                "asgiref ~= 3.2\n"
                "sqlparse >= 0.2.2\n"
                "EOF_REQS\n",
                encoding="utf-8",
            )

            requirements = module._requirements_from_cached_build_logs(
                "django/django",
                "abcdef123456",
            )

        self.assertIn("asgiref ~= 3.2", requirements)
        self.assertIn("sqlparse >= 0.2.2", requirements)

    def test_recovers_environment_yml_from_cached_instance_env_build_logs(self) -> None:
        module = _load_sitecustomize_module()
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            os.environ["AUTO_CODE_SWEBENCH_BUILD_IMAGES_LOG_DIR"] = str(root)
            instance_dir = root / "instances" / "sweb.eval.x86_64.astropy__astropy-12907__latest"
            env_dir = root / "env" / "sweb.env.py.x86_64.def456__latest"
            instance_dir.mkdir(parents=True)
            env_dir.mkdir(parents=True)
            (instance_dir / "setup_repo.sh").write_text(
                "git clone -o origin https://github.com/astropy/astropy /testbed\n"
                "git reset --hard deadbeef\n",
                encoding="utf-8",
            )
            (instance_dir / "Dockerfile").write_text(
                "FROM --platform=linux/x86_64 sweb.env.py.x86_64.def456:latest\n",
                encoding="utf-8",
            )
            (env_dir / "setup_env.sh").write_text(
                "cat <<'EOF_YML' > /root/environment.yml\n"
                "name: oldname\n"
                "dependencies:\n"
                "  - python=3.9\n"
                "EOF_YML\n",
                encoding="utf-8",
            )

            yml_text = module._environment_yml_from_cached_build_logs(
                "astropy/astropy",
                "deadbeef",
                "testbed",
            )

        self.assertIn("name: testbed", yml_text)
        self.assertNotIn("name: oldname", yml_text)
        self.assertIn("python=3.9", yml_text)


if __name__ == "__main__":
    unittest.main()
