from __future__ import annotations

import argparse
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any


EVALUATION_PROGRESS_PATTERN = re.compile(r"Evaluation:.*?\|\s*(\d+)/(\d+)\s*\[")
RUNNING_INSTANCES_PATTERN = re.compile(r"Running\s+(\d+)\s+instances")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run SWE-bench official evaluation through WSL with live progress files."
    )
    parser.add_argument("--sb-root", required=True)
    parser.add_argument("--distro", default="Ubuntu-24.04")
    parser.add_argument("--dataset-name", default="SWE-bench/SWE-bench_Lite")
    parser.add_argument("--split", default="test")
    parser.add_argument("--predictions-path", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--run-label", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--namespace", default="swebench")
    parser.add_argument("--max-workers", type=int, default=4)
    parser.add_argument("--cache-level", default="env")
    parser.add_argument("--clean", default="True")
    parser.add_argument(
        "--hf-home",
        default=os.environ.get("HF_HOME", ""),
        help="Optional Hugging Face cache root. Defaults to HF_HOME when set.",
    )
    args = parser.parse_args()

    sb_root = Path(args.sb_root)
    run_dir = sb_root / "runs" / args.run_label
    log_dir = sb_root / "logs" / args.run_label
    run_dir.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)
    stdout_path = log_dir / "run-evaluation.stdout.txt"
    stderr_path = log_dir / "run-evaluation.stderr.txt"
    combined_path = log_dir / "run-evaluation.txt"
    progress_json = log_dir / "progress.json"
    progress_md = log_dir / "progress.md"

    instance_ids = load_manifest_instance_ids(Path(args.manifest))
    command = build_wsl_command(
        sb_root=sb_root,
        dataset_name=args.dataset_name,
        split=args.split,
        predictions_path=Path(args.predictions_path),
        instance_ids=instance_ids,
        max_workers=args.max_workers,
        cache_level=args.cache_level,
        clean=args.clean,
        run_id=args.run_id,
        namespace=args.namespace,
        run_dir=run_dir,
        hf_home=args.hf_home,
    )
    state: dict[str, Any] = {
        "run_label": args.run_label,
        "run_id": args.run_id,
        "status": "starting",
        "completed": 0,
        "total": len(instance_ids),
        "percent": 0.0,
        "elapsed_seconds": 0.0,
        "last_output": "",
        "stdout_path": str(stdout_path),
        "stderr_path": str(stderr_path),
        "combined_log_path": str(combined_path),
        "progress_json": str(progress_json),
        "progress_md": str(progress_md),
        "summary_path": "",
        "exit_code": None,
    }
    started = time.monotonic()
    write_progress(progress_json, progress_md, state)

    process = subprocess.Popen(
        ["wsl.exe", "-d", args.distro, "-u", "root", "sh", "-lc", command],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    output_queue: queue.Queue[tuple[str, str | None]] = queue.Queue()
    threads = [
        threading.Thread(
            target=stream_pipe,
            args=(process.stdout, "stdout", output_queue),
            daemon=True,
        ),
        threading.Thread(
            target=stream_pipe,
            args=(process.stderr, "stderr", output_queue),
            daemon=True,
        ),
    ]
    for thread in threads:
        thread.start()

    stdout_file = stdout_path.open("w", encoding="utf-8", errors="replace")
    stderr_file = stderr_path.open("w", encoding="utf-8", errors="replace")
    combined_file = combined_path.open("w", encoding="utf-8", errors="replace")
    try:
        last_progress_print = 0.0
        open_streams = 2
        while open_streams > 0:
            try:
                stream_name, chunk = output_queue.get(timeout=1)
            except queue.Empty:
                update_elapsed(state, started)
                if time.monotonic() - last_progress_print > 15:
                    print(render_bar_line(state), flush=True)
                    last_progress_print = time.monotonic()
                    write_progress(progress_json, progress_md, state)
                if process.poll() is not None and output_queue.empty():
                    break
                continue

            if chunk is None:
                open_streams -= 1
                continue

            target_file = stdout_file if stream_name == "stdout" else stderr_file
            target_file.write(chunk)
            target_file.flush()
            combined_file.write(chunk)
            combined_file.flush()
            update_state_from_chunk(state, chunk)
            update_elapsed(state, started)
            write_progress(progress_json, progress_md, state)
            if should_print_progress(chunk):
                print(render_bar_line(state), flush=True)

        exit_code = process.wait()
    finally:
        stdout_file.close()
        stderr_file.close()
        combined_file.close()

    state["exit_code"] = exit_code
    state["status"] = "completed" if exit_code == 0 else "failed"
    state["summary_path"] = find_summary_path(sb_root / "SWE-bench", args.run_id)
    update_elapsed(state, started)
    if exit_code == 0 and state["completed"] < state["total"]:
        state["completed"] = state["total"]
        state["percent"] = 100.0
    write_progress(progress_json, progress_md, state)
    print(render_bar_line(state), flush=True)
    print(json.dumps(state, ensure_ascii=False, indent=2), flush=True)
    return exit_code


def load_manifest_instance_ids(path: Path) -> list[str]:
    ids: list[str] = []
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        ids.append(str(json.loads(line)["instance_id"]))
    return ids


def build_wsl_command(
    *,
    sb_root: Path,
    dataset_name: str,
    split: str,
    predictions_path: Path,
    instance_ids: list[str],
    max_workers: int,
    cache_level: str,
    clean: str,
    run_id: str,
    namespace: str,
    run_dir: Path,
    hf_home: str,
) -> str:
    instance_ids_arg = " ".join(instance_ids)
    sb_root_wsl = to_wsl_path(sb_root)
    predictions_wsl = to_wsl_path(predictions_path)
    run_dir_wsl = to_wsl_path(run_dir)
    lines = [
        "set -e",
        f"cd '{sb_root_wsl}/SWE-bench'",
        ". .venv-wsl/bin/activate",
        "export HF_HUB_OFFLINE=1",
        "python -m swebench.harness.run_evaluation \\",
        f"  --dataset_name '{dataset_name}' \\",
        f"  --split '{split}' \\",
        f"  --predictions_path '{predictions_wsl}' \\",
        f"  --instance_ids {instance_ids_arg} \\",
        f"  --max_workers {max_workers} \\",
        f"  --cache_level '{cache_level}' \\",
        f"  --clean '{clean}' \\",
        f"  --run_id '{run_id}' \\",
        f"  --namespace '{namespace}' \\",
        f"  --report_dir '{run_dir_wsl}'",
    ]
    if hf_home:
        hf_home_wsl = to_wsl_path(Path(hf_home))
        lines.insert(3, f"export HF_HOME='{hf_home_wsl}'")
    return "\n".join(lines)


def stream_pipe(
    pipe: Any,
    stream_name: str,
    output_queue: queue.Queue[tuple[str, str | None]],
) -> None:
    if pipe is None:
        output_queue.put((stream_name, None))
        return
    while True:
        chunk = pipe.readline()
        if chunk == "":
            break
        output_queue.put((stream_name, chunk))
    output_queue.put((stream_name, None))


def update_state_from_chunk(state: dict[str, Any], chunk: str) -> None:
    clean = chunk.strip()
    if clean:
        state["last_output"] = clean[-500:]
    running_match = RUNNING_INSTANCES_PATTERN.search(chunk)
    if running_match:
        state["total"] = int(running_match.group(1))
        state["status"] = "running"
    for match in EVALUATION_PROGRESS_PATTERN.finditer(chunk.replace("\r", "\n")):
        completed = int(match.group(1))
        total = int(match.group(2))
        state["completed"] = completed
        state["total"] = total
        state["percent"] = round(completed / total * 100, 2) if total else 0.0
        state["status"] = "running"


def update_elapsed(state: dict[str, Any], started: float) -> None:
    state["elapsed_seconds"] = round(time.monotonic() - started, 1)


def write_progress(progress_json: Path, progress_md: Path, state: dict[str, Any]) -> None:
    progress_json.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    progress_md.write_text(render_progress_markdown(state), encoding="utf-8")


def render_progress_markdown(state: dict[str, Any]) -> str:
    return "\n".join([
        f"# {state['run_label']} Progress",
        "",
        f"- Status: `{state['status']}`",
        f"- Progress: {render_bar_line(state)}",
        f"- Elapsed: {format_seconds(float(state.get('elapsed_seconds') or 0))}",
        f"- Summary: `{state.get('summary_path') or ''}`",
        f"- Combined log: `{state['combined_log_path']}`",
        "",
        "## Last Output",
        "",
        "```text",
        str(state.get("last_output") or ""),
        "```",
        "",
    ])


def render_bar_line(state: dict[str, Any]) -> str:
    total = int(state.get("total") or 0)
    completed = int(state.get("completed") or 0)
    percent = float(state.get("percent") or (completed / total * 100 if total else 0))
    width = 24
    filled = int(round(width * percent / 100)) if total else 0
    bar = "#" * filled + "-" * (width - filled)
    return f"[{bar}] {completed}/{total} {percent:.2f}% ({state.get('status')})"


def should_print_progress(chunk: str) -> bool:
    return bool(EVALUATION_PROGRESS_PATTERN.search(chunk) or RUNNING_INSTANCES_PATTERN.search(chunk))


def format_seconds(seconds: float) -> str:
    minutes, sec = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}h {minutes}m {sec}s"
    if minutes:
        return f"{minutes}m {sec}s"
    return f"{sec}s"


def find_summary_path(swebench_root: Path, run_id: str) -> str:
    matches = sorted(
        swebench_root.glob(f"*{run_id}*.json"),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    return str(matches[0]) if matches else ""


def to_wsl_path(path: Path) -> str:
    full_path = str(path.resolve()).replace("\\", "/")
    if re.match(r"^[A-Za-z]:", full_path):
        return f"/mnt/{full_path[0].lower()}{full_path[2:]}"
    return full_path


if __name__ == "__main__":
    raise SystemExit(main())
