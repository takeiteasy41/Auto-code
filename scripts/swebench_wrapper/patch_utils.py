from __future__ import annotations

import subprocess
import time
from pathlib import Path


_GIT_DIFF_COMMANDS = (
    ["git", "diff", "--binary"],
    ["git", "-c", "core.fileMode=false", "diff", "--binary", "--no-ext-diff"],
)


def export_repo_patch(repo_path: Path, *, attempts: int = 3) -> str:
    failures: list[str] = []
    max_attempts = max(1, attempts)
    for attempt in range(1, max_attempts + 1):
        for command in _GIT_DIFF_COMMANDS:
            result = subprocess.run(
                command,
                cwd=repo_path,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
            if result.returncode in (0, 1):
                return filter_patch_excluding_paths(
                    result.stdout,
                    excluded_prefixes=[".auto-code/"],
                )
            failures.append(
                "{} failed with code {}: {}".format(
                    " ".join(command),
                    result.returncode,
                    result.stderr.strip(),
                ).strip()
            )
        if attempt < max_attempts:
            time.sleep(0.25)
    raise RuntimeError(
        "git diff failed after {} attempt(s): {}".format(
            max_attempts,
            " | ".join(failures),
        )
    )


def filter_patch_excluding_paths(patch_text: str, excluded_prefixes: list[str]) -> str:
    if not patch_text.strip():
        return ""

    kept_blocks: list[str] = []
    current_block: list[str] = []
    current_path: str | None = None

    def flush_block() -> None:
        nonlocal current_block, current_path
        if current_block and current_path and not _should_exclude(current_path, excluded_prefixes):
            kept_blocks.append("".join(current_block))
        current_block = []
        current_path = None

    for line in patch_text.splitlines(keepends=True):
        if line.startswith("diff --git "):
            flush_block()
            current_block = [line]
            current_path = _extract_git_diff_path(line)
            continue
        if current_block:
            current_block.append(line)

    flush_block()
    return "".join(kept_blocks).strip() + ("\n" if kept_blocks else "")


def write_patch_file(patch_text: str, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(patch_text, encoding="utf-8")


def _extract_git_diff_path(header_line: str) -> str | None:
    parts = header_line.strip().split()
    if len(parts) < 4:
        return None
    left = parts[2]
    if left.startswith("a/"):
        return left[2:]
    return left


def _should_exclude(path: str, excluded_prefixes: list[str]) -> bool:
    normalized = path.replace("\\", "/")
    return any(normalized.startswith(prefix) for prefix in excluded_prefixes)
