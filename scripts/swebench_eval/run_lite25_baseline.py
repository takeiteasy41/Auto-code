from __future__ import annotations

import argparse
import json
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any


TEXT_EXTENSIONS = {
    ".cfg",
    ".ini",
    ".json",
    ".md",
    ".py",
    ".rst",
    ".toml",
    ".txt",
    ".yaml",
    ".yml",
}
SKIP_DIRS = {
    ".git",
    ".hg",
    ".mypy_cache",
    ".pytest_cache",
    ".tox",
    ".venv",
    "__pycache__",
    "build",
    "dist",
    "node_modules",
}
MAX_FILE_BYTES = 200_000
MAX_CONTEXT_FILES = 6
MAX_CONTEXT_CHARS_PER_FILE = 8_000
DEFAULT_REQUEST_TIMEOUT = 120
DEFAULT_MAX_TOKENS = 8192


@dataclass(frozen=True)
class BaselineResult:
    instance_id: str
    prediction_emitted: bool
    patch_present: bool
    duration_min: float
    estimated_input_tokens: int
    estimated_output_tokens: int
    retrieval_candidates: list[str]
    patch_path: str
    response_path: str
    error: str


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run Direct-LLM or Text-Retrieval SWE-bench Lite baselines."
    )
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--output-root", required=True)
    parser.add_argument("--predictions-path", required=True)
    parser.add_argument("--mode", choices=["direct", "text-retrieval"], required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--model", default=os.environ.get("AUTO_CODE_MODEL", ""))
    parser.add_argument("--base-url", default=os.environ.get("AUTO_CODE_BASE_URL", ""))
    parser.add_argument("--api-key", default=os.environ.get("AUTO_CODE_API_KEY", ""))
    parser.add_argument("--temperature", type=float, default=0.1)
    parser.add_argument("--max-tokens", type=int, default=DEFAULT_MAX_TOKENS)
    parser.add_argument("--request-timeout", type=int, default=DEFAULT_REQUEST_TIMEOUT)
    args = parser.parse_args()

    if not args.model:
        raise SystemExit("AUTO_CODE_MODEL or --model is required")
    if not args.base_url:
        raise SystemExit("AUTO_CODE_BASE_URL or --base-url is required")
    if not args.api_key:
        raise SystemExit("AUTO_CODE_API_KEY or --api-key is required")

    output_root = Path(args.output_root)
    predictions_path = Path(args.predictions_path)
    output_root.mkdir(parents=True, exist_ok=True)
    predictions_path.parent.mkdir(parents=True, exist_ok=True)
    predictions_path.write_text("", encoding="utf-8")

    specs = load_manifest(Path(args.manifest))
    if args.limit is not None:
        specs = specs[: args.limit]

    results: list[BaselineResult] = []
    started = time.monotonic()
    progress_json = output_root / "progress.json"
    progress_md = output_root / "progress.md"
    write_baseline_progress(
        progress_json,
        progress_md,
        label=args.label,
        mode=args.mode,
        completed=0,
        total=len(specs),
        started=started,
        last_instance="",
        status="running",
    )
    for index, spec in enumerate(specs, start=1):
        result = run_instance(
            spec=spec,
            output_root=output_root,
            predictions_path=predictions_path,
            mode=args.mode,
            label=args.label,
            model=args.model,
            base_url=args.base_url,
            api_key=args.api_key,
            temperature=args.temperature,
            max_tokens=args.max_tokens,
            request_timeout=args.request_timeout,
        )
        results.append(result)
        write_baseline_progress(
            progress_json,
            progress_md,
            label=args.label,
            mode=args.mode,
            completed=index,
            total=len(specs),
            started=started,
            last_instance=result.instance_id,
            status="running",
        )
        print(
            render_progress_bar(index, len(specs), f"{args.label}: {result.instance_id}"),
            flush=True,
        )

    write_summary(
        output_root=output_root,
        label=args.label,
        mode=args.mode,
        model=args.model,
        results=results,
    )
    write_baseline_progress(
        progress_json,
        progress_md,
        label=args.label,
        mode=args.mode,
        completed=len(specs),
        total=len(specs),
        started=started,
        last_instance=results[-1].instance_id if results else "",
        status="completed",
    )
    print(json.dumps({
        "label": args.label,
        "mode": args.mode,
        "total": len(results),
        "prediction_emitted": sum(1 for result in results if result.prediction_emitted),
        "output_root": str(output_root),
        "predictions_path": str(predictions_path),
    }, ensure_ascii=False, indent=2))
    return 0


def load_manifest(path: Path) -> list[dict[str, Any]]:
    specs: list[dict[str, Any]] = []
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        specs.append(json.loads(line))
    return specs


def run_instance(
    *,
    spec: dict[str, Any],
    output_root: Path,
    predictions_path: Path,
    mode: str,
    label: str,
    model: str,
    base_url: str,
    api_key: str,
    temperature: float,
    max_tokens: int,
    request_timeout: int,
) -> BaselineResult:
    instance_id = str(spec["instance_id"])
    instance_dir = output_root / sanitize_instance_id(instance_id)
    instance_dir.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    retrieval_candidates: list[str] = []
    error = ""
    response_text = ""
    patch_text = ""
    prompt_text = ""

    try:
        if mode == "text-retrieval":
            retrieval_context, retrieval_candidates = build_text_retrieval_context(spec)
        else:
            retrieval_context = ""
        prompt_text = build_prompt(spec, mode=mode, retrieval_context=retrieval_context)
        response_text = complete_chat(
            model=model,
            base_url=base_url,
            api_key=api_key,
            prompt=prompt_text,
            temperature=temperature,
            max_tokens=max_tokens,
            request_timeout=request_timeout,
        )
        patch_text = extract_patch(response_text)
    except Exception as exc:  # noqa: BLE001 - baseline should record per-instance errors.
        error = str(exc)

    duration_min = (time.monotonic() - started) / 60
    prompt_path = instance_dir / "prompt.txt"
    response_path = instance_dir / "response.txt"
    patch_path = instance_dir / "patch.diff"
    prompt_path.write_text(prompt_text, encoding="utf-8")
    response_path.write_text(response_text, encoding="utf-8")
    if patch_text:
        patch_path.write_text(patch_text, encoding="utf-8")

    prediction_emitted = bool(patch_text)
    if prediction_emitted:
        with predictions_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({
                "instance_id": instance_id,
                "model_name_or_path": f"{label}+{model}",
                "model_patch": patch_text,
            }, ensure_ascii=False) + "\n")

    token_input = estimate_tokens(prompt_text)
    token_output = estimate_tokens(response_text)
    meta = {
        "instance_id": instance_id,
        "status": "prediction_emitted" if prediction_emitted else "missing_prediction",
        "official_status": None,
        "prediction_emitted": prediction_emitted,
        "patch_changed_files": extract_changed_files_from_patch(patch_text),
        "patch_path": str(patch_path) if patch_text else "",
        "mode": mode,
        "label": label,
        "model": model,
        "duration_min": duration_min,
        "estimated_input_tokens": token_input,
        "estimated_output_tokens": token_output,
        "retrieval_candidates": retrieval_candidates,
        "error": error,
    }
    (instance_dir / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    write_session(
        instance_dir / "attempt1-session.json",
        spec=spec,
        mode=mode,
        prompt_text=prompt_text,
        response_text=response_text,
        retrieval_candidates=retrieval_candidates,
    )
    return BaselineResult(
        instance_id=instance_id,
        prediction_emitted=prediction_emitted,
        patch_present=bool(patch_text),
        duration_min=duration_min,
        estimated_input_tokens=token_input,
        estimated_output_tokens=token_output,
        retrieval_candidates=retrieval_candidates,
        patch_path=str(patch_path) if patch_text else "",
        response_path=str(response_path),
        error=error,
    )


def build_prompt(spec: dict[str, Any], *, mode: str, retrieval_context: str) -> str:
    fail_to_pass = coerce_string_list(spec.get("FAIL_TO_PASS"))
    pass_to_pass = coerce_string_list(spec.get("PASS_TO_PASS"))
    lines = [
        "You are solving one SWE-bench Lite issue.",
        "Return only a unified git diff. Do not include Markdown fences or explanations.",
        "Do not use the reference patch. Make a minimal repository-local source change.",
        "",
        f"Instance: {spec.get('instance_id', '')}",
        "",
        "Problem statement:",
        str(spec.get("problem_statement") or "").strip(),
    ]
    if fail_to_pass:
        lines.extend(["", "Fail-to-pass tests:", *[f"- {item}" for item in fail_to_pass]])
    if pass_to_pass:
        lines.extend([
            "",
            f"Pass-to-pass regression hints: {len(pass_to_pass)} tests are available; avoid broad unrelated changes.",
        ])
    if mode == "direct":
        lines.extend([
            "",
            "Baseline mode: Direct-LLM. You are not given repository file contents.",
            "Use only the issue text and test names to infer the smallest plausible patch.",
        ])
    elif retrieval_context:
        lines.extend([
            "",
            "Baseline mode: Text-Retrieval. The following files were selected by shallow path/content keyword retrieval only.",
            retrieval_context,
        ])
    lines.extend([
        "",
        "Output requirements:",
        "- Output only a valid unified diff starting with diff --git.",
        "- If you cannot produce a repository patch, output an empty response.",
    ])
    return "\n".join(lines).strip() + "\n"


def build_text_retrieval_context(spec: dict[str, Any]) -> tuple[str, list[str]]:
    repo_path = Path(str(spec.get("repo_path") or ""))
    query = "\n".join([
        str(spec.get("problem_statement") or ""),
        "\n".join(coerce_string_list(spec.get("FAIL_TO_PASS"))),
    ])
    terms = build_query_terms(query)
    candidates = rank_text_files(repo_path, terms)
    context_blocks: list[str] = []
    for path, _score in candidates[:MAX_CONTEXT_FILES]:
        absolute_path = repo_path / path
        content = read_text_preview(absolute_path)
        if not content:
            continue
        context_blocks.append(f"\nFile: {path}\n```text\n{content}\n```")
    return "\n".join(context_blocks).strip(), [path for path, _score in candidates[:MAX_CONTEXT_FILES]]


def build_query_terms(text: str) -> list[str]:
    raw_terms = re.findall(r"[A-Za-z0-9_./-]+\.py|[A-Za-z_][A-Za-z0-9_]{2,}", text)
    seen: set[str] = set()
    terms: list[str] = []
    for term in raw_terms:
        normalized = term.lower().strip("`'\".,:;()[]{}")
        if len(normalized) < 3 or normalized in seen:
            continue
        if normalized in {"the", "and", "for", "with", "that", "this", "from", "into", "when"}:
            continue
        terms.append(normalized)
        seen.add(normalized)
    return terms[:80]


def rank_text_files(repo_path: Path, terms: list[str]) -> list[tuple[str, int]]:
    scored: list[tuple[str, int]] = []
    if not repo_path.exists():
        return scored
    for path in iter_text_files(repo_path):
        relative = path.relative_to(repo_path).as_posix()
        lower_path = relative.lower()
        score = 0
        for term in terms:
            if term in lower_path:
                score += 8
            elif "/" in term and term.split("/")[-1] in lower_path:
                score += 5
        try:
            text = path.read_text(encoding="utf-8", errors="ignore").lower()
        except OSError:
            continue
        for term in terms[:30]:
            if len(term) >= 4 and term in text:
                score += min(12, text.count(term))
        if score > 0:
            scored.append((relative, score))
    return sorted(scored, key=lambda item: (-item[1], item[0]))


def iter_text_files(repo_path: Path) -> list[Path]:
    paths: list[Path] = []
    for path in repo_path.rglob("*"):
        if not path.is_file():
            continue
        if any(part in SKIP_DIRS for part in path.relative_to(repo_path).parts):
            continue
        if path.suffix.lower() not in TEXT_EXTENSIONS:
            continue
        try:
            if path.stat().st_size > MAX_FILE_BYTES:
                continue
        except OSError:
            continue
        paths.append(path)
    return paths


def read_text_preview(path: Path) -> str:
    try:
        text = path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""
    lines = text.splitlines()
    numbered = "\n".join(f"{index + 1}: {line}" for index, line in enumerate(lines[:220]))
    if len(numbered) > MAX_CONTEXT_CHARS_PER_FILE:
        return numbered[:MAX_CONTEXT_CHARS_PER_FILE] + "\n... [truncated]"
    if len(lines) > 220:
        return numbered + "\n... [truncated]"
    return numbered


def complete_chat(
    *,
    model: str,
    base_url: str,
    api_key: str,
    prompt: str,
    temperature: float,
    max_tokens: int,
    request_timeout: int,
) -> str:
    url = normalize_chat_completions_url(base_url)
    payload = json.dumps({
        "model": model,
        "messages": [
            {
                "role": "system",
                "content": "You generate minimal SWE-bench repository patches as unified diffs.",
            },
            {"role": "user", "content": prompt},
        ],
        "temperature": temperature,
        "max_tokens": max_tokens,
    }).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=request_timeout) as response:
                response_payload = json.loads(response.read().decode("utf-8"))
            return extract_response_text(response_payload)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"model request failed: {last_error}")


def normalize_chat_completions_url(base_url: str) -> str:
    normalized = base_url.rstrip("/")
    if normalized.endswith("/chat/completions"):
        return normalized
    if normalized.endswith("/v1"):
        return f"{normalized}/chat/completions"
    return f"{normalized}/v1/chat/completions"


def extract_response_text(payload: Any) -> str:
    if isinstance(payload, dict):
        choices = payload.get("choices")
        if isinstance(choices, list) and choices:
            message = choices[0].get("message") if isinstance(choices[0], dict) else None
            content = message.get("content") if isinstance(message, dict) else None
            if isinstance(content, str):
                return content.strip()
            if isinstance(content, list):
                pieces = [
                    str(item.get("text"))
                    for item in content
                    if isinstance(item, dict) and item.get("text")
                ]
                return "\n".join(pieces).strip()
        output_text = payload.get("output_text")
        if isinstance(output_text, str):
            return output_text.strip()
        content = payload.get("content")
        if isinstance(content, list):
            pieces = [
                str(item.get("text"))
                for item in content
                if isinstance(item, dict) and item.get("text")
            ]
            return "\n".join(pieces).strip()
    return ""


def extract_patch(response_text: str) -> str:
    cleaned = response_text.strip()
    fence = re.search(r"```(?:diff|patch)?\s*(.*?)```", cleaned, flags=re.DOTALL | re.IGNORECASE)
    if fence:
        cleaned = fence.group(1).strip()
    diff_index = cleaned.find("diff --git ")
    if diff_index < 0:
        return ""
    return cleaned[diff_index:].strip() + "\n"


def extract_changed_files_from_patch(patch_text: str) -> list[str]:
    return sorted({
        match.group(1).replace("\\", "/")
        for match in re.finditer(r"^diff --git a/(.*?) b/", patch_text, flags=re.MULTILINE)
    })


def write_session(
    path: Path,
    *,
    spec: dict[str, Any],
    mode: str,
    prompt_text: str,
    response_text: str,
    retrieval_candidates: list[str],
) -> None:
    context_prompt = ""
    if retrieval_candidates:
        context_prompt = "Relevant files for the current task:\n\n" + "\n".join(
            f"- {candidate} | score=baseline"
            for candidate in retrieval_candidates
        )
    session = {
        "savedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "taskRun": {
            "status": "completed" if response_text else "failed",
            "task": str(spec.get("problem_statement") or ""),
            "runtimeConfig": {
                "agentMode": mode,
                "verifyMode": "off",
            },
            "contextPrompt": context_prompt,
            "contextSummary": {
                "compactionMode": mode,
                "priorityPaths": retrieval_candidates,
            },
            "stepCounts": {
                "productive_step_count": 1 if response_text else 0,
                "recovery_step_count": 0,
                "max_productive_steps": 1,
                "max_recovery_steps": 0,
            },
            "toolObservability": {
                "readFileModeCounts": {
                    "full": len(retrieval_candidates),
                    "line_range": 0,
                    "symbol": 0,
                }
            },
        },
        "events": [
            {"role": "user", "content": prompt_text},
            {"role": "assistant", "content": response_text},
        ],
    }
    path.write_text(json.dumps(session, ensure_ascii=False, indent=2), encoding="utf-8")


def write_summary(
    *,
    output_root: Path,
    label: str,
    mode: str,
    model: str,
    results: list[BaselineResult],
) -> None:
    prediction_count = sum(1 for result in results if result.prediction_emitted)
    patch_count = sum(1 for result in results if result.patch_present)
    summary = {
        "run_label": label,
        "mode": mode,
        "model": model,
        "output_roots": [str(output_root)],
        "total": len(results),
        "prediction_count": prediction_count,
        "prediction_emitted_count": prediction_count,
        "patch_accepted_count": patch_count,
        "wrapper_accepted_count": patch_count,
        "status_counts": {
            "prediction_emitted": prediction_count,
            "missing_prediction": len(results) - prediction_count,
        },
        "prediction_emitted_instance_ids": [
            result.instance_id for result in results if result.prediction_emitted
        ],
        "patch_accepted_instance_ids": [
            result.instance_id for result in results if result.patch_present
        ],
        "missing_prediction_ids": [
            result.instance_id for result in results if not result.prediction_emitted
        ],
    }
    process_metrics = {
        "instances": [
            {
                "id": result.instance_id,
                "status": "prediction_emitted" if result.prediction_emitted else "missing_prediction",
                "attempts": 1,
                "patch": result.patch_present,
                "duration_min": result.duration_min,
                "tool_calls": len(result.retrieval_candidates),
                "model_turns": 1 if result.response_path else 0,
                "pre_submit": False,
            }
            for result in results
        ],
        "averages": {
            "duration_min": average([result.duration_min for result in results]),
            "attempts": 1.0 if results else 0.0,
            "tool_calls": average([len(result.retrieval_candidates) for result in results]),
            "model_turns": 1.0 if results else 0.0,
        },
        "pre_submit_count": 0,
        "patch_count": patch_count,
    }
    output_root.joinpath("summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    output_root.joinpath("process_metrics.json").write_text(
        json.dumps(process_metrics, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def write_baseline_progress(
    progress_json: Path,
    progress_md: Path,
    *,
    label: str,
    mode: str,
    completed: int,
    total: int,
    started: float,
    last_instance: str,
    status: str,
) -> None:
    percent = round(completed / total * 100, 2) if total else 0.0
    state = {
        "label": label,
        "mode": mode,
        "status": status,
        "completed": completed,
        "total": total,
        "percent": percent,
        "elapsed_seconds": round(time.monotonic() - started, 1),
        "last_instance": last_instance,
        "progress_json": str(progress_json),
        "progress_md": str(progress_md),
    }
    progress_json.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    progress_md.write_text(
        "\n".join([
            f"# {label} Progress",
            "",
            f"- Status: `{status}`",
            f"- Progress: {render_progress_bar(completed, total)}",
            f"- Last instance: `{last_instance}`",
            f"- Elapsed seconds: {state['elapsed_seconds']}",
            "",
        ]),
        encoding="utf-8",
    )


def render_progress_bar(completed: int, total: int, suffix: str = "") -> str:
    percent = completed / total * 100 if total else 0.0
    width = 24
    filled = round(width * percent / 100) if total else 0
    bar = "#" * filled + "-" * (width - filled)
    text = f"[{bar}] {completed}/{total} {percent:.2f}%"
    return f"{text} {suffix}".rstrip()


def average(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def coerce_string_list(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(item) for item in value if str(item).strip()]
    if isinstance(value, str) and value.strip():
        return [value.strip()]
    return []


def estimate_tokens(text: str) -> int:
    return round(len(text) / 4)


def sanitize_instance_id(instance_id: str) -> str:
    return "".join(
        character if character.isalnum() or character in ("-", "_", ".") else "_"
        for character in instance_id
    )


if __name__ == "__main__":
    raise SystemExit(main())
