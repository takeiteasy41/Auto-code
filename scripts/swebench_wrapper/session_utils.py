from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SESSION_PATH_PATTERN = re.compile(r"Session saved to (.+?\.json)", re.MULTILINE)


@dataclass
class SessionSummary:
    session_path: Path | None
    task_status: str | None
    final_verdict_status: str | None
    final_summary: str | None
    changed_files: list[str]
    raw_task_run: dict[str, Any] | None
    raw_events: list[dict[str, Any]] | None = None


def extract_session_path(stdout: str, stderr: str) -> Path | None:
    for source in (stdout, stderr):
        match = SESSION_PATH_PATTERN.search(source)
        if match:
            return Path(match.group(1).strip())
    return None


def fallback_latest_session(repo_path: Path, previous_sessions: set[Path]) -> Path | None:
    sessions_dir = repo_path / ".auto-code" / "sessions"
    if not sessions_dir.exists():
        return None
    candidates = sorted(
        (
            path for path in sessions_dir.glob("*.json")
            if path not in previous_sessions
        ),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    return candidates[0] if candidates else None


def load_session_summary(session_path: Path | None) -> SessionSummary:
    if session_path is None or not session_path.exists():
        return SessionSummary(
            session_path=session_path,
            task_status=None,
            final_verdict_status=None,
            final_summary=None,
            changed_files=[],
            raw_task_run=None,
            raw_events=[],
        )

    payload = json.loads(session_path.read_text(encoding="utf-8"))
    task_run = payload.get("taskRun") or {}
    raw_events = payload.get("events") if isinstance(payload.get("events"), list) else []
    final_verdict = task_run.get("finalVerdict") or {}
    final_summary = (
        task_run.get("finalSummary")
        or final_verdict.get("summary")
        or payload.get("finalSummary")
    )
    changed_files = _coerce_string_list(
        final_verdict.get("changedFiles") or task_run.get("changedFiles") or []
    )
    return SessionSummary(
        session_path=session_path,
        task_status=_coerce_optional_string(task_run.get("status")),
        final_verdict_status=_coerce_optional_string(final_verdict.get("status")),
        final_summary=_coerce_optional_string(final_summary),
        changed_files=changed_files,
        raw_task_run=task_run if task_run else None,
        raw_events=[
            event for event in raw_events
            if isinstance(event, dict)
        ],
    )


def list_session_files(repo_path: Path) -> set[Path]:
    sessions_dir = repo_path / ".auto-code" / "sessions"
    if not sessions_dir.exists():
        return set()
    return set(sessions_dir.glob("*.json"))


def _coerce_string_list(values: Any) -> list[str]:
    if not isinstance(values, list):
        return []
    result: list[str] = []
    for value in values:
        text = _coerce_optional_string(value)
        if text:
            result.append(text)
    return result


def _coerce_optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text or None
