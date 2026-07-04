from __future__ import annotations

import functools
import hashlib
import os
import re
import shlex
import sys
from pathlib import Path


def _enabled(name: str, default: str = "0") -> bool:
    return os.environ.get(name, default).strip().lower() in {"1", "true", "yes", "on"}


def _debug(message: str) -> None:
    if _enabled("AUTO_CODE_SWEBENCH_PATCH_DEBUG"):
        print(f"[auto-code swebench patch] {message}", file=sys.stderr)


def _first_env(names: list[str]) -> str:
    for name in names:
        value = os.environ.get(name)
        if value:
            return value
    return ""


def _docker_build_proxy_args() -> dict[str, str]:
    values = {
        "HTTP_PROXY": _first_env([
            "SWE_BENCH_DOCKER_BUILD_HTTP_PROXY",
            "HTTP_PROXY",
            "http_proxy",
        ]),
        "HTTPS_PROXY": _first_env([
            "SWE_BENCH_DOCKER_BUILD_HTTPS_PROXY",
            "HTTPS_PROXY",
            "https_proxy",
        ]),
        "ALL_PROXY": _first_env([
            "SWE_BENCH_DOCKER_BUILD_ALL_PROXY",
            "ALL_PROXY",
            "all_proxy",
        ]),
        "NO_PROXY": _first_env([
            "SWE_BENCH_DOCKER_BUILD_NO_PROXY",
            "NO_PROXY",
            "no_proxy",
        ]),
    }
    lower = {key.lower(): value for key, value in values.items() if value}
    return {key: value for key, value in {**values, **lower}.items() if value}


def _patch_docker_build_proxy_args() -> None:
    try:
        import docker
    except Exception as error:  # pragma: no cover - defensive runtime hook
        _debug(f"docker import failed: {error}")
        return

    api_client = getattr(docker, "APIClient", None)
    if api_client is None or getattr(api_client.build, "_auto_code_patched", False):
        return

    original_build = api_client.build

    def build_with_proxy_args(self, *args, **kwargs):
        proxy_args = _docker_build_proxy_args()
        if proxy_args:
            buildargs = dict(kwargs.get("buildargs") or {})
            for key, value in proxy_args.items():
                buildargs.setdefault(key, value)
            kwargs["buildargs"] = buildargs
        return original_build(self, *args, **kwargs)

    build_with_proxy_args._auto_code_patched = True  # type: ignore[attr-defined]
    api_client.build = build_with_proxy_args
    _debug("patched docker.APIClient.build proxy buildargs")


def _conda_network_prefix() -> str:
    connect_timeout = os.environ.get(
        "AUTO_CODE_CONDA_REMOTE_CONNECT_TIMEOUT_SECS",
        "30",
    )
    read_timeout = os.environ.get(
        "AUTO_CODE_CONDA_REMOTE_READ_TIMEOUT_SECS",
        "120",
    )
    retries = os.environ.get("AUTO_CODE_CONDA_REMOTE_MAX_RETRIES", "5")
    pip_timeout = os.environ.get("AUTO_CODE_PIP_DEFAULT_TIMEOUT", "120")
    pip_retries = os.environ.get("AUTO_CODE_PIP_RETRIES", "5")

    return "\n".join([
        "# AutoCode harness network hardening.",
        f"conda config --set remote_connect_timeout_secs {shlex.quote(connect_timeout)} || true",
        f"conda config --set remote_read_timeout_secs {shlex.quote(read_timeout)} || true",
        f"conda config --set remote_max_retries {shlex.quote(retries)} || true",
        f"python -m pip config set global.timeout {shlex.quote(pip_timeout)} || true",
        f"python -m pip config set global.retries {shlex.quote(pip_retries)} || true",
        "",
    ])


def _patch_swebench_setup_env_network_hardening() -> None:
    if not _enabled("AUTO_CODE_SWEBENCH_CONDA_NETWORK_HARDENING", "1"):
        return

    try:
        from swebench.harness import docker_build
    except Exception as error:  # pragma: no cover - defensive runtime hook
        _debug(f"swebench docker_build import failed: {error}")
        return

    if getattr(docker_build, "_AUTO_CODE_SETUP_ENV_PATCHED", False):
        return

    original_build_image = docker_build.build_image

    def build_image_with_conda_network_hardening(
        image_name,
        setup_scripts,
        dockerfile,
        platform,
        client,
        build_dir,
        nocache=False,
    ):
        setup_scripts = dict(setup_scripts or {})
        setup_env = setup_scripts.get("setup_env.sh")
        if isinstance(setup_env, str) and "AutoCode harness network hardening" not in setup_env:
            setup_scripts["setup_env.sh"] = _conda_network_prefix() + setup_env
        return original_build_image(
            image_name,
            setup_scripts,
            dockerfile,
            platform,
            client,
            build_dir,
            nocache=nocache,
        )

    docker_build.build_image = build_image_with_conda_network_hardening
    docker_build._AUTO_CODE_SETUP_ENV_PATCHED = True
    _debug("patched swebench docker_build.build_image setup_env hardening")


def _cache_root() -> Path:
    value = os.environ.get("AUTO_CODE_SWEBENCH_TEST_SPEC_CACHE_DIR")
    if value:
        return Path(value)
    return Path.cwd() / ".auto-code-swebench-cache" / "test-spec"


def _cache_key(*parts: str) -> str:
    digest = hashlib.sha256("\0".join(parts).encode("utf-8")).hexdigest()
    return digest[:32]


def _read_cache(kind: str, *key_parts: str) -> str | None:
    path = _cache_root() / kind / (_cache_key(*key_parts) + ".txt")
    try:
        if path.exists():
            text = path.read_text(encoding="utf-8")
            if text.strip():
                _debug(f"test-spec cache hit: {kind} {key_parts}")
                return text
    except OSError as error:
        _debug(f"test-spec cache read failed: {error}")
    return None


def _write_cache(kind: str, text: str, *key_parts: str) -> None:
    if not text.strip():
        return
    path = _cache_root() / kind / (_cache_key(*key_parts) + ".txt")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    except OSError as error:
        _debug(f"test-spec cache write failed: {error}")


def _build_images_root() -> Path:
    value = os.environ.get("AUTO_CODE_SWEBENCH_BUILD_IMAGES_LOG_DIR")
    if value:
        return Path(value)
    return Path.cwd() / "logs" / "build_images"


def _find_cached_env_setup_scripts(repo: str, commit: str) -> list[Path]:
    root = _build_images_root()
    instance_root = root / "instances"
    env_root = root / "env"
    if not instance_root.exists() or not env_root.exists():
        return []

    setup_scripts: list[Path] = []
    for setup_repo_path in instance_root.glob("*/setup_repo.sh"):
        try:
            setup_repo = setup_repo_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if f"https://github.com/{repo}" not in setup_repo:
            continue
        if f"git reset --hard {commit}" not in setup_repo:
            continue
        dockerfile_path = setup_repo_path.parent / "Dockerfile"
        try:
            dockerfile = dockerfile_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        image_key = _extract_env_image_key_from_dockerfile(dockerfile)
        if not image_key:
            continue
        setup_env_path = env_root / image_key.replace(":", "__") / "setup_env.sh"
        if setup_env_path.exists():
            setup_scripts.append(setup_env_path)
    return setup_scripts


def _extract_env_image_key_from_dockerfile(dockerfile: str) -> str:
    for line in dockerfile.splitlines():
        line = line.strip()
        if not line.startswith("FROM "):
            continue
        parts = shlex.split(line)
        for part in reversed(parts[1:]):
            if part.startswith("sweb.env."):
                return part
    return ""


def _extract_heredoc_body(script: str, destination_suffixes: tuple[str, ...]) -> str:
    pattern = re.compile(
        r"cat\s+<<'(?P<tag>[^']+)'\s+>\s+(?P<destination>[^\n]+)\n"
        r"(?P<body>.*?)(?:\n(?P=tag)\n)",
        re.DOTALL,
    )
    for match in pattern.finditer(script):
        destination = match.group("destination").strip()
        if any(destination.endswith(suffix) for suffix in destination_suffixes):
            return match.group("body").rstrip() + "\n"
    return ""


def _requirements_from_cached_build_logs(repo: str, commit: str) -> str:
    for setup_env_path in _find_cached_env_setup_scripts(repo, commit):
        try:
            setup_env = setup_env_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        requirements = _extract_heredoc_body(
            setup_env,
            ("requirements.txt", "/requirements.txt"),
        )
        if requirements.strip():
            _debug(f"recovered requirements from cached build log: {setup_env_path}")
            return requirements
    return ""


def _environment_yml_from_cached_build_logs(repo: str, commit: str, env_name: str) -> str:
    for setup_env_path in _find_cached_env_setup_scripts(repo, commit):
        try:
            setup_env = setup_env_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        yml_text = _extract_heredoc_body(
            setup_env,
            ("environment.yml", "/environment.yml"),
        )
        if yml_text.strip():
            _debug(f"recovered environment.yml from cached build log: {setup_env_path}")
            return _rename_environment_yml(yml_text, env_name)
    return ""


def _rename_environment_yml(yml_text: str, env_name: str) -> str:
    lines = []
    replaced = False
    for line in yml_text.splitlines():
        if line.startswith("name:"):
            lines.append(f"name: {env_name}")
            replaced = True
        else:
            lines.append(line)
    if not replaced:
        lines.insert(0, f"name: {env_name}")
    return "\n".join(lines) + "\n"


def _patch_swebench_test_spec_cache_first() -> None:
    if not _enabled("AUTO_CODE_SWEBENCH_TEST_SPEC_CACHE_FIRST", "1"):
        return

    try:
        from swebench.harness.test_spec import python as test_spec_python
    except Exception as error:  # pragma: no cover - defensive runtime hook
        _debug(f"swebench test_spec.python import failed: {error}")
        return

    if getattr(test_spec_python, "_AUTO_CODE_CACHE_FIRST_PATCHED", False):
        return

    original_requirements = test_spec_python.get_requirements_by_commit
    original_environment_yml = test_spec_python.get_environment_yml_by_commit

    @functools.cache
    def get_requirements_by_commit_cache_first(repo: str, commit: str) -> str:
        cached = _read_cache("requirements", repo, commit)
        if cached is not None:
            return cached
        try:
            text = original_requirements(repo, commit)
            _write_cache("requirements", text, repo, commit)
            return text
        except Exception:
            recovered = _requirements_from_cached_build_logs(repo, commit)
            if recovered:
                _write_cache("requirements", recovered, repo, commit)
                return recovered
            raise

    @functools.cache
    def get_environment_yml_by_commit_cache_first(repo: str, commit: str, env_name: str) -> str:
        cached = _read_cache("environment_yml", repo, commit, env_name)
        if cached is not None:
            return cached
        try:
            text = original_environment_yml(repo, commit, env_name)
            _write_cache("environment_yml", text, repo, commit, env_name)
            return text
        except Exception:
            recovered = _environment_yml_from_cached_build_logs(repo, commit, env_name)
            if recovered:
                _write_cache("environment_yml", recovered, repo, commit, env_name)
                return recovered
            raise

    test_spec_python.get_requirements_by_commit = get_requirements_by_commit_cache_first
    test_spec_python.get_environment_yml_by_commit = get_environment_yml_by_commit_cache_first
    test_spec_python._AUTO_CODE_CACHE_FIRST_PATCHED = True
    _debug("patched swebench test_spec.python cache-first requirements/environment lookup")


if _enabled("AUTO_CODE_SWEBENCH_HARNESS_PATCHES"):
    _patch_docker_build_proxy_args()
    _patch_swebench_setup_env_network_hardening()
    _patch_swebench_test_spec_cache_first()
