from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path
from typing import Any


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build a readable report from an AutoCode focused trace run."
    )
    parser.add_argument("--run-info", required=True, help="Path to trace-run-info.json")
    parser.add_argument(
        "--official-instance-report",
        default="",
        help="Optional focused official harness per-instance report.json",
    )
    parser.add_argument(
        "--official-test-output",
        default="",
        help="Optional focused official harness test_output.txt",
    )
    parser.add_argument(
        "--official-eval-script",
        default="",
        help="Optional focused official harness eval.sh",
    )
    args = parser.parse_args()

    run_info_path = Path(args.run_info)
    run_info = read_json(run_info_path)
    paths = run_info.get("paths", {})
    output_root = Path(paths.get("output_root") or run_info_path.parent)
    instance_output_dir = Path(paths.get("instance_output_dir") or output_root)
    trace_path = Path(paths.get("agent_trace_jsonl") or output_root / "agent-trace.jsonl")
    report_json_path = Path(paths.get("report_json") or output_root / "trace-report.json")
    report_markdown_path = Path(
        paths.get("report_markdown") or output_root / "trace-report.md"
    )

    summary = read_json_if_exists(Path(paths.get("summary_json", "")))
    meta = read_json_if_exists(Path(paths.get("meta_json", "")))
    trace_events, trace_parse_errors = read_jsonl_if_exists(trace_path)
    model_turns = build_model_turns(trace_events)
    turn_artifacts = write_model_turn_artifacts(output_root, model_turns)
    sessions = load_attempt_sessions(instance_output_dir)
    patch_text = read_text_if_exists(instance_output_dir / "patch.diff")
    official = load_official_artifacts(
        report_path=args.official_instance_report,
        test_output_path=args.official_test_output,
        eval_script_path=args.official_eval_script,
    )
    workspace_snapshots = {
        "pre_run_status": read_text_from_optional_path(
            paths.get("pre_run_workspace_status")
        ),
        "pre_run_diff_name_only": read_text_from_optional_path(
            paths.get("pre_run_workspace_diff_name_only")
        ),
        "post_run_status": read_text_from_optional_path(
            paths.get("post_run_workspace_status")
        ),
        "post_run_diff_name_only": read_text_from_optional_path(
            paths.get("post_run_workspace_diff_name_only")
        ),
    }

    report = {
        "run_info": run_info,
        "wrapper_summary": build_wrapper_summary(summary, meta),
        "artifacts": {
            "output_root": str(output_root),
            "instance_output_dir": str(instance_output_dir),
            "agent_trace_jsonl": str(trace_path),
            "trace_run_info_json": str(run_info_path),
            "trace_report_json": str(report_json_path),
            "trace_report_markdown": str(report_markdown_path),
            "turn_artifacts_dir": str(output_root / "trace-turns"),
            "patch_diff": str(instance_output_dir / "patch.diff"),
            "pre_run_workspace_status": paths.get("pre_run_workspace_status"),
            "pre_run_workspace_diff_name_only": paths.get("pre_run_workspace_diff_name_only"),
            "pre_run_workspace_diff": paths.get("pre_run_workspace_diff"),
            "post_run_workspace_status": paths.get("post_run_workspace_status"),
            "post_run_workspace_diff_name_only": paths.get("post_run_workspace_diff_name_only"),
            "post_run_workspace_diff": paths.get("post_run_workspace_diff"),
        },
        "workspace_snapshots": workspace_snapshots,
        "trace": {
            "event_count": len(trace_events),
            "parse_errors": trace_parse_errors,
            "counts_by_kind": dict(Counter(event.get("kind") for event in trace_events)),
            "model_turns": summarize_model_turns(model_turns, turn_artifacts),
            "events": trace_events,
        },
        "sessions": sessions,
        "flow": build_flow_report(
            run_info=run_info,
            summary=summary,
            meta=meta,
            trace_events=trace_events,
            model_turns=model_turns,
            sessions=sessions,
            workspace_snapshots=workspace_snapshots,
            patch_text=patch_text,
            official=official,
        ),
        "official": official,
        "patch_diff": patch_text,
    }

    write_json(report_json_path, report)
    report_markdown_path.write_text(
        render_markdown_report(report, model_turns, turn_artifacts),
        encoding="utf-8",
    )

    print(json.dumps({
        "trace_report_json": str(report_json_path),
        "trace_report_markdown": str(report_markdown_path),
        "model_turn_count": len(model_turns),
        "trace_event_count": len(trace_events),
    }, indent=2))
    return 0


def read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def read_json_if_exists(path: Path) -> Any | None:
    if not str(path) or not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False), encoding="utf-8")


def read_text_if_exists(path: Path) -> str | None:
    if not path.exists():
        return None
    return path.read_text(encoding="utf-8", errors="replace")


def read_text_from_optional_path(value: Any) -> str | None:
    if not value:
        return None
    return read_text_if_exists(Path(str(value)))


def read_jsonl_if_exists(path: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if not path.exists():
        return [], [{"path": str(path), "message": "trace file not found"}]

    events: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            value = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append({
                "path": str(path),
                "line": line_number,
                "message": str(exc),
                "raw_preview": preview(line, 300),
            })
            continue
        if isinstance(value, dict):
            events.append(value)
        else:
            errors.append({
                "path": str(path),
                "line": line_number,
                "message": "trace line was not a JSON object",
            })
    return events, errors


def build_model_turns(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    turns: list[dict[str, Any]] = []
    by_key: dict[tuple[str, int], dict[str, Any]] = {}

    for event in events:
        run_id = str(event.get("runId", "unknown-run"))
        turn_index = event.get("turnIndex")
        if not isinstance(turn_index, int):
            continue
        key = (run_id, turn_index)
        kind = event.get("kind")

        if kind == "model_request":
            turn = {
                "sequence": len(turns) + 1,
                "runId": run_id,
                "turnIndex": turn_index,
                "request": event,
                "responses": [],
                "parse_errors": [],
                "parsed_turns": [],
                "model_complete_errors": [],
            }
            turns.append(turn)
            by_key[key] = turn
            continue

        turn = by_key.get(key)
        if turn is None:
            continue
        if kind == "model_response":
            turn["responses"].append(event)
        elif kind == "parse_error":
            turn["parse_errors"].append(event)
        elif kind == "parsed_turn":
            turn["parsed_turns"].append(event)
        elif kind == "model_complete_error":
            turn["model_complete_errors"].append(event)

    return turns


def write_model_turn_artifacts(
    output_root: Path,
    model_turns: list[dict[str, Any]],
) -> dict[int, dict[str, str]]:
    turn_dir = output_root / "trace-turns"
    turn_dir.mkdir(parents=True, exist_ok=True)
    artifacts: dict[int, dict[str, str]] = {}

    for turn in model_turns:
        sequence = int(turn["sequence"])
        run_id = str(turn["runId"])
        turn_index = int(turn["turnIndex"])
        stem = f"turn-{sequence:03d}-{slug(run_id)}-{turn_index:03d}"
        messages = turn.get("request", {}).get("messages", [])
        system_prompt = find_message_content(messages, "system")
        user_prompt = find_message_content(messages, "user")
        response = latest_event_field(turn.get("responses", []), "raw")
        parsed_turn = latest_event_field(turn.get("parsed_turns", []), "parsed")

        paths = {
            "system_prompt": str(turn_dir / f"{stem}-system.txt"),
            "user_prompt": str(turn_dir / f"{stem}-user.txt"),
            "model_response": str(turn_dir / f"{stem}-response.txt"),
            "parsed_turn": str(turn_dir / f"{stem}-parsed.json"),
        }
        Path(paths["system_prompt"]).write_text(system_prompt, encoding="utf-8")
        Path(paths["user_prompt"]).write_text(user_prompt, encoding="utf-8")
        Path(paths["model_response"]).write_text(str(response or ""), encoding="utf-8")
        write_json(Path(paths["parsed_turn"]), parsed_turn)
        artifacts[sequence] = paths

    return artifacts


def find_message_content(messages: Any, role: str) -> str:
    if not isinstance(messages, list):
        return ""
    for message in messages:
        if isinstance(message, dict) and message.get("role") == role:
            return str(message.get("content", ""))
    return ""


def latest_event_field(events: Any, field: str) -> Any:
    if not isinstance(events, list) or not events:
        return None
    event = events[-1]
    if isinstance(event, dict):
        return event.get(field)
    return None


def load_attempt_sessions(instance_output_dir: Path) -> list[dict[str, Any]]:
    sessions: list[dict[str, Any]] = []
    for path in sorted(instance_output_dir.glob("attempt*-session.json")):
        snapshot = read_json_if_exists(path)
        if snapshot is None:
            continue
        events = snapshot.get("events", []) if isinstance(snapshot, dict) else []
        sessions.append({
            "attempt": attempt_number_from_name(path.name),
            "path": str(path),
            "event_count": len(events) if isinstance(events, list) else 0,
            "tool_event_summaries": summarize_session_tool_events(events),
            "snapshot": snapshot,
        })
    return sessions


def summarize_session_tool_events(events: Any) -> list[dict[str, Any]]:
    if not isinstance(events, list):
        return []
    summaries: list[dict[str, Any]] = []
    for index, event in enumerate(events):
        if not isinstance(event, dict) or event.get("role") != "tool":
            continue
        diagnostics = event.get("diagnostics")
        tool_call = event.get("toolCall") if isinstance(event.get("toolCall"), dict) else {}
        summaries.append({
            "index": index,
            "timestamp": event.get("timestamp"),
            "tool": tool_call.get("toolName"),
            "ok": event.get("toolResultOk"),
            "diagnostic_kinds": diagnostic_kinds(diagnostics),
            "content_preview": preview(str(event.get("content", "")), 260),
        })
    return summaries


def build_wrapper_summary(summary: Any, meta: Any) -> dict[str, Any]:
    wrapper = {
        "summary_json_present": summary is not None,
        "meta_json_present": meta is not None,
    }
    if isinstance(summary, dict):
        wrapper["summary"] = {
            "total": summary.get("total"),
            "prediction_count": summary.get("prediction_count"),
            "prediction_emitted_count": summary.get("prediction_emitted_count"),
            "patch_accepted_count": summary.get("patch_accepted_count"),
            "status_counts": summary.get("status_counts"),
            "wrapper_outcome_counts": summary.get("wrapper_outcome_counts"),
            "missing_prediction_ids": summary.get("missing_prediction_ids"),
        }
    if isinstance(meta, dict):
        wrapper["meta"] = {
            "instance_id": meta.get("instance_id"),
            "status": meta.get("status"),
            "wrapper_outcome": meta.get("wrapper_outcome"),
            "task_status": meta.get("task_status"),
            "attempt_count": meta.get("attempt_count"),
            "prediction_emitted": meta.get("prediction_emitted"),
            "patch_accepted": meta.get("patch_accepted"),
            "patch_candidate_status": meta.get("patch_candidate_status"),
            "semantic_confidence": meta.get("semantic_confidence"),
            "diagnostic_flags": meta.get("diagnostic_flags"),
            "patch_acceptance_errors": meta.get("patch_acceptance_errors"),
            "patch_path": meta.get("patch_path"),
            "session_path": meta.get("session_path"),
        }
        wrapper["attempt_logs"] = meta.get("attempt_logs")
    return wrapper


def summarize_model_turns(
    model_turns: list[dict[str, Any]],
    artifacts: dict[int, dict[str, str]],
) -> list[dict[str, Any]]:
    summaries: list[dict[str, Any]] = []
    for turn in model_turns:
        sequence = int(turn["sequence"])
        messages = turn.get("request", {}).get("messages", [])
        system_prompt = find_message_content(messages, "system")
        user_prompt = find_message_content(messages, "user")
        response = latest_event_field(turn.get("responses", []), "raw")
        parsed = latest_event_field(turn.get("parsed_turns", []), "parsed")
        summaries.append({
            "sequence": sequence,
            "runId": turn.get("runId"),
            "turnIndex": turn.get("turnIndex"),
            "system_prompt_chars": len(system_prompt),
            "user_prompt_chars": len(user_prompt),
            "model_response_chars": len(str(response or "")),
            "parsed_type": parsed.get("type") if isinstance(parsed, dict) else None,
            "parse_error_count": len(turn.get("parse_errors", [])),
            "response_preview": preview(str(response or ""), 220),
            "artifacts": artifacts.get(sequence, {}),
        })
    return summaries


def load_official_artifacts(
    report_path: str,
    test_output_path: str,
    eval_script_path: str,
) -> dict[str, Any]:
    report = read_json_if_exists(Path(report_path)) if report_path else None
    test_output = read_text_if_exists(Path(test_output_path)) if test_output_path else None
    eval_script = read_text_if_exists(Path(eval_script_path)) if eval_script_path else None
    return {
        "report_path": report_path or None,
        "test_output_path": test_output_path or None,
        "eval_script_path": eval_script_path or None,
        "report": report,
        "test_output_tail": tail_text(test_output, 12000) if test_output else None,
        "eval_script_patch_preview": extract_eval_script_patch_preview(eval_script)
        if eval_script
        else None,
        "summary": summarize_official_report(report),
    }


def build_flow_report(
    *,
    run_info: dict[str, Any],
    summary: Any,
    meta: Any,
    trace_events: list[dict[str, Any]],
    model_turns: list[dict[str, Any]],
    sessions: list[dict[str, Any]],
    workspace_snapshots: dict[str, str | None],
    patch_text: str | None,
    official: dict[str, Any],
) -> dict[str, Any]:
    meta_dict = meta if isinstance(meta, dict) else {}
    attempts = build_attempt_flows(trace_events, model_turns, meta_dict)
    flow = {
        "task_input": summarize_task_input(meta_dict),
        "model": run_info.get("model", {}),
        "context_assembly": summarize_context_assembly(trace_events, model_turns),
        "tool_surface": summarize_tool_surface(trace_events),
        "attempts": attempts,
        "wrapper_persistence": summarize_wrapper_persistence(
            summary=summary,
            meta=meta_dict,
            workspace_snapshots=workspace_snapshots,
            patch_text=patch_text,
            sessions=sessions,
        ),
        "official": official.get("summary") if isinstance(official, dict) else {},
    }
    flow["findings"] = derive_flow_findings(flow)
    return flow


def build_attempt_flows(
    trace_events: list[dict[str, Any]],
    model_turns: list[dict[str, Any]],
    meta: dict[str, Any],
) -> list[dict[str, Any]]:
    run_order: list[str] = []
    for event in trace_events:
        if event.get("kind") != "agent_run_start":
            continue
        run_id = str(event.get("runId", "unknown-run"))
        if run_id not in run_order:
            run_order.append(run_id)

    events_by_run: dict[str, list[dict[str, Any]]] = {run_id: [] for run_id in run_order}
    for event in trace_events:
        run_id = str(event.get("runId", "unknown-run"))
        if run_id in events_by_run:
            events_by_run[run_id].append(event)

    turns_by_run: dict[str, list[dict[str, Any]]] = {run_id: [] for run_id in run_order}
    for turn in model_turns:
        run_id = str(turn.get("runId", "unknown-run"))
        if run_id in turns_by_run:
            turns_by_run[run_id].append(turn)

    attempt_logs = {
        item.get("attempt"): item
        for item in meta.get("attempt_logs", [])
        if isinstance(item, dict)
    }
    attempts: list[dict[str, Any]] = []
    for index, run_id in enumerate(run_order, 1):
        events = events_by_run.get(run_id, [])
        start = next((event for event in events if event.get("kind") == "agent_run_start"), {})
        attempt_log = attempt_logs.get(index, {})
        attempts.append({
            "attempt": index,
            "runId": run_id,
            "wrapper_attempt": summarize_attempt_log(attempt_log),
            "agent_start": {
                "maxSteps": start.get("maxSteps"),
                "maxRecoverySteps": start.get("maxRecoverySteps"),
                "role": start.get("role"),
                "approvalMode": start.get("approvalMode"),
                "repositoryContextChars": start.get("repositoryContextChars"),
                "initialEventCount": start.get("initialEventCount"),
            },
            "model_turns": summarize_attempt_model_turns(turns_by_run.get(run_id, [])),
            "system_actions": summarize_attempt_system_actions(events),
        })
    return attempts


def summarize_attempt_log(attempt_log: Any) -> dict[str, Any]:
    if not isinstance(attempt_log, dict):
        return {}
    return {
        "max_steps": attempt_log.get("max_steps"),
        "returncode": attempt_log.get("returncode"),
        "task_status": attempt_log.get("task_status"),
        "patch_candidate_status": attempt_log.get("patch_candidate_status"),
        "model_transport_error": attempt_log.get("model_transport_error"),
        "transport_only_error": attempt_log.get("transport_only_error"),
        "stdout_path": attempt_log.get("stdout_path"),
        "stderr_path": attempt_log.get("stderr_path"),
        "session_path": attempt_log.get("session_path"),
    }


def summarize_attempt_model_turns(turns: list[dict[str, Any]]) -> list[dict[str, Any]]:
    summaries: list[dict[str, Any]] = []
    for turn in turns:
        messages = turn.get("request", {}).get("messages", [])
        user_prompt = find_message_content(messages, "user")
        parsed = latest_event_field(turn.get("parsed_turns", []), "parsed")
        raw = str(latest_event_field(turn.get("responses", []), "raw") or "")
        summaries.append({
            "sequence": turn.get("sequence"),
            "turnIndex": turn.get("turnIndex"),
            "historyEventCount": turn.get("request", {}).get("historyEventCount"),
            "user_prompt_chars": len(user_prompt),
            "repository_context_preview": extract_prompt_section_preview(
                user_prompt,
                "Repository context:",
                "Conversation history:",
                260,
            ),
            "conversation_history_chars": len(
                extract_prompt_section(user_prompt, "Conversation history:", None)
            ),
            "wrapper_retry_feedback_present": "Wrapper retry feedback:" in user_prompt,
            "materialized_retry_context_present": (
                "Materialized repository context already read before the model transport failure"
                in user_prompt
            ),
            "response_preview": preview(raw, 360),
            "parsed_action": summarize_parsed_action(parsed),
            "model_error": latest_model_complete_error(turn),
        })
    return summaries


def summarize_attempt_system_actions(events: list[dict[str, Any]]) -> dict[str, Any]:
    tool_results: list[dict[str, Any]] = []
    gate_events: list[dict[str, Any]] = []
    materializations: list[dict[str, Any]] = []
    model_errors: list[dict[str, Any]] = []
    final_gate_events: list[dict[str, Any]] = []

    for event in events:
        kind = event.get("kind")
        if kind == "tool_execute_result":
            tool_results.append(summarize_tool_result_event(event))
        elif kind == "tool_gate_violation":
            gate_events.append(summarize_gate_event(event))
        elif kind == "tool_auto_materialization":
            materializations.append(summarize_materialization_event(event))
        elif kind == "model_complete_error":
            model_errors.append({
                "turnIndex": event.get("turnIndex"),
                "error": event.get("error"),
            })
        elif kind == "final_gate_violation":
            final_gate_events.append(summarize_gate_event(event))

    return {
        "tool_results": tool_results,
        "gate_events": gate_events,
        "final_gate_events": final_gate_events,
        "auto_materializations": materializations,
        "model_complete_errors": model_errors,
        "successful_writes": [
            item for item in tool_results
            if item.get("tool") in {"apply_patch", "replace_range", "write_file"}
            and item.get("ok") is True
        ],
        "failed_writes": [
            item for item in tool_results
            if item.get("tool") in {"apply_patch", "replace_range", "write_file"}
            and item.get("ok") is False
        ],
        "verification_shells": [
            item for item in tool_results
            if item.get("tool") == "shell"
            and re.search(r"\b(pytest|tox|unittest|npm\s+test|npm\.cmd\s+test)\b", str(item.get("command") or ""), re.I)
        ],
        "diff_inspections": [
            item for item in tool_results
            if item.get("tool") == "shell"
            and re.search(r"\bgit\s+diff\b", str(item.get("command") or ""), re.I)
        ],
    }


def summarize_tool_result_event(event: dict[str, Any]) -> dict[str, Any]:
    args = event.get("args") if isinstance(event.get("args"), dict) else {}
    content = str(event.get("content", ""))
    return {
        "turnIndex": event.get("turnIndex"),
        "tool": event.get("toolName"),
        "ok": event.get("ok"),
        "args": args,
        "command": args.get("command"),
        "diagnostic_kinds": diagnostic_kinds(event.get("diagnostics")),
        "content_preview": preview(content, 420),
        "content_tail_preview": preview(tail_text(content, 1600), 420),
        "failure_markers": detect_failure_markers(content),
    }


def summarize_gate_event(event: dict[str, Any]) -> dict[str, Any]:
    violation = event.get("violation") if isinstance(event.get("violation"), dict) else {}
    return {
        "turnIndex": event.get("turnIndex"),
        "gate": event.get("gate"),
        "action": violation.get("action"),
        "blockedTool": violation.get("blockedTool"),
        "blockedCommand": violation.get("blockedCommand"),
        "diagnostic_kind": violation.get("kind"),
        "message": preview(str(violation.get("message", "")), 360),
    }


def summarize_materialization_event(event: dict[str, Any]) -> dict[str, Any]:
    result = event.get("result") if isinstance(event.get("result"), dict) else {}
    return {
        "turnIndex": event.get("turnIndex"),
        "reason": event.get("reason"),
        "originalStep": event.get("originalStep"),
        "materializedTool": event.get("materializedTool"),
        "materializedArgs": event.get("materializedArgs"),
        "ok": result.get("ok"),
        "diagnostic_kinds": diagnostic_kinds(event.get("diagnostics")),
        "content_preview": preview(str(result.get("content", "")), 360),
    }


def summarize_task_input(meta: dict[str, Any]) -> dict[str, Any]:
    base_task_path = meta.get("base_task_path")
    latest_task_path = meta.get("latest_attempt_task_path") or meta.get("task_path")
    base_task = read_text_from_optional_path(base_task_path)
    latest_task = read_text_from_optional_path(latest_task_path)
    return {
        "repo_path": meta.get("repo_path"),
        "base_task_path": base_task_path,
        "latest_attempt_task_path": latest_task_path,
        "base_task_chars": len(base_task or ""),
        "latest_attempt_task_chars": len(latest_task or ""),
        "base_task_preview": preview(base_task or "", 700),
        "latest_attempt_retry_feedback_present": "Wrapper retry feedback:" in (latest_task or ""),
        "latest_attempt_structured_retry_target_present": "WRAPPER_STRUCTURED_RETRY_TARGET_JSON:" in (latest_task or ""),
    }


def summarize_context_assembly(
    trace_events: list[dict[str, Any]],
    model_turns: list[dict[str, Any]],
) -> dict[str, Any]:
    starts = [event for event in trace_events if event.get("kind") == "agent_run_start"]
    first_turn = model_turns[0] if model_turns else {}
    first_user_prompt = find_message_content(
        first_turn.get("request", {}).get("messages", []),
        "user",
    )
    latest_turn = model_turns[-1] if model_turns else {}
    latest_user_prompt = find_message_content(
        latest_turn.get("request", {}).get("messages", []),
        "user",
    )
    return {
        "agent_run_count": len(starts),
        "repository_context_chars_by_attempt": [
            event.get("repositoryContextChars") for event in starts
        ],
        "first_user_prompt_chars": len(first_user_prompt),
        "latest_user_prompt_chars": len(latest_user_prompt),
        "first_repository_context_preview": extract_prompt_section_preview(
            first_user_prompt,
            "Repository context:",
            "Conversation history:",
            700,
        ),
        "latest_repository_context_preview": extract_prompt_section_preview(
            latest_user_prompt,
            "Repository context:",
            "Conversation history:",
            700,
        ),
    }


def summarize_tool_surface(trace_events: list[dict[str, Any]]) -> dict[str, Any]:
    start = next((event for event in trace_events if event.get("kind") == "agent_run_start"), {})
    tools = start.get("toolDefinitions") if isinstance(start, dict) else []
    if not isinstance(tools, list):
        tools = []
    return {
        "tool_count": len(tools),
        "tool_names": [
            str(tool.get("name"))
            for tool in tools
            if isinstance(tool, dict) and tool.get("name") is not None
        ],
    }


def summarize_wrapper_persistence(
    *,
    summary: Any,
    meta: dict[str, Any],
    workspace_snapshots: dict[str, str | None],
    patch_text: str | None,
    sessions: list[dict[str, Any]],
) -> dict[str, Any]:
    summary_dict = summary if isinstance(summary, dict) else {}
    return {
        "summary_status_counts": summary_dict.get("status_counts"),
        "prediction_count": summary_dict.get("prediction_count"),
        "prediction_emitted_count": summary_dict.get("prediction_emitted_count"),
        "patch_accepted_count": summary_dict.get("patch_accepted_count"),
        "status": meta.get("status"),
        "task_status": meta.get("task_status"),
        "auto_code_returncode": meta.get("auto_code_returncode"),
        "latest_attempt_returncode": meta.get("latest_attempt_returncode"),
        "selected_attempt": meta.get("selected_attempt"),
        "latest_attempt": meta.get("latest_attempt"),
        "patch_candidate_status": meta.get("patch_candidate_status"),
        "patch_accepted": meta.get("patch_accepted"),
        "patch_changed_files": meta.get("patch_changed_files"),
        "patch_write_evidence_files": meta.get("patch_write_evidence_files"),
        "patch_chars": len(patch_text or ""),
        "pre_run_changed_files": split_nonempty_lines(
            workspace_snapshots.get("pre_run_diff_name_only")
        ),
        "post_run_changed_files": split_nonempty_lines(
            workspace_snapshots.get("post_run_diff_name_only")
        ),
        "session_paths": [session.get("path") for session in sessions],
        "source_session_path": meta.get("source_session_path"),
        "latest_attempt_source_session_path": meta.get("latest_attempt_source_session_path"),
    }


def summarize_official_report(report: Any) -> dict[str, Any]:
    if not isinstance(report, dict):
        return {"present": False}
    instance_id = next(iter(report.keys()), None)
    instance_report = report.get(instance_id) if instance_id else None
    if not isinstance(instance_report, dict):
        return {"present": True, "instance_id": instance_id}
    tests_status = instance_report.get("tests_status")
    fail_to_pass = {}
    pass_to_pass = {}
    if isinstance(tests_status, dict):
        fail_to_pass = tests_status.get("FAIL_TO_PASS") or {}
        pass_to_pass = tests_status.get("PASS_TO_PASS") or {}
    return {
        "present": True,
        "instance_id": instance_id,
        "patch_successfully_applied": instance_report.get("patch_successfully_applied"),
        "resolved": instance_report.get("resolved"),
        "fail_to_pass_success": fail_to_pass.get("success") if isinstance(fail_to_pass, dict) else None,
        "fail_to_pass_failure": fail_to_pass.get("failure") if isinstance(fail_to_pass, dict) else None,
        "pass_to_pass_success_count": len(pass_to_pass.get("success", []))
        if isinstance(pass_to_pass, dict) and isinstance(pass_to_pass.get("success"), list)
        else None,
        "pass_to_pass_failure": pass_to_pass.get("failure") if isinstance(pass_to_pass, dict) else None,
    }


def derive_flow_findings(flow: dict[str, Any]) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    attempts = flow.get("attempts", [])
    wrapper = flow.get("wrapper_persistence", {})
    official = flow.get("official", {})

    if wrapper.get("patch_accepted") and wrapper.get("task_status") == "failed":
        findings.append({
            "stage": "verification/persistence",
            "kind": "patch_exported_from_failed_agent_run",
            "message": (
                "Wrapper emitted an accepted prediction from a failed AutoCode task run. "
                "Patch provenance existed, but the Agent did not complete its own verification/finalization loop."
            ),
        })

    if any(find_attempt_final_write_gate(attempt) for attempt in attempts):
        findings.append({
            "stage": "model_return_to_system_recovery",
            "kind": "no_diff_final_recovered",
            "message": (
                "A model final that claimed edits without write evidence was blocked and converted into recovery state."
            ),
        })

    if any(find_attempt_diagnostic(attempt, "recoverable_edit_failure") for attempt in attempts):
        findings.append({
            "stage": "tool_execution_recovery",
            "kind": "apply_patch_mismatch_normalized",
            "message": (
                "An apply_patch exact-string mismatch was surfaced as replace_range-required recovery state."
            ),
        })

    if any(find_attempt_diagnostic(attempt, "python_edit_safety_recovery_symbol_read_materialized") for attempt in attempts):
        findings.append({
            "stage": "system_recovery_materialization",
            "kind": "safety_symbol_read_materialized",
            "message": (
                "Python edit-safety recovery auto-materialized the exact symbol read instead of only prompting the model."
            ),
        })

    failed_verifications = collect_failed_verification_shells(attempts)
    if failed_verifications:
        if any(
            "python_collections_mapping_compat" in item.get("failure_markers", [])
            for item in failed_verifications
        ):
            findings.append({
                "stage": "verification",
                "kind": "local_verification_environment_blocker",
                "message": (
                    "Agent-side pytest attempts failed on the Windows/local environment before exercising the target semantics "
                    "(observed Python compatibility error around collections.Mapping)."
                ),
            })
        else:
            findings.append({
                "stage": "verification",
                "kind": "agent_verification_failed_before_final",
                "message": (
                    "Agent-side verification shell command failed before the Agent produced a successful final result."
                ),
            })

    if official.get("present") and official.get("resolved") is False:
        findings.append({
            "stage": "verification_feedback",
            "kind": "official_fail_to_pass_still_failed",
            "message": (
                "Focused official harness applied the patch but FAIL_TO_PASS still failed: "
                + ", ".join(official.get("fail_to_pass_failure") or [])
            ),
        })

    if wrapper.get("patch_accepted") and official.get("resolved") is False:
        findings.append({
            "stage": "wrapper_acceptance_vs_semantics",
            "kind": "patch_shape_accepted_but_semantics_unresolved",
            "message": (
                "Wrapper patch/provenance acceptance was not equivalent to semantic correctness. "
                "The next generic improvement should materialize verification failure feedback into a retry target, not hard-code the task answer."
            ),
        })

    return findings


def collect_failed_verification_shells(
    attempts: Any,
) -> list[dict[str, Any]]:
    failed: list[dict[str, Any]] = []
    if not isinstance(attempts, list):
        return failed
    for attempt in attempts:
        if not isinstance(attempt, dict):
            continue
        actions = attempt.get("system_actions", {})
        if not isinstance(actions, dict):
            continue
        for item in actions.get("verification_shells", []):
            if isinstance(item, dict) and item.get("ok") is False:
                failed.append(item)
    return failed


def detect_failure_markers(content: str) -> list[str]:
    markers: list[str] = []
    if "collections.Mapping" in content:
        markers.append("python_collections_mapping_compat")
    if re.search(r"\bModuleNotFoundError\b|\bImportError\b", content):
        markers.append("python_import_error")
    if re.search(r"\bAssertionError\b|\bFAILED\b", content):
        markers.append("test_assertion_failure")
    return markers


def find_attempt_final_write_gate(attempt: dict[str, Any]) -> bool:
    actions = attempt.get("system_actions", {})
    return any(
        event.get("diagnostic_kind") == "final_without_write_tool_evidence"
        for event in actions.get("final_gate_events", [])
    )


def find_attempt_diagnostic(attempt: dict[str, Any], diagnostic_kind: str) -> bool:
    actions = attempt.get("system_actions", {})
    for key in ("tool_results", "auto_materializations"):
        for event in actions.get(key, []):
            if diagnostic_kind in event.get("diagnostic_kinds", []):
                return True
    return False


def summarize_parsed_action(parsed: Any) -> dict[str, Any] | None:
    if not isinstance(parsed, dict):
        return None
    parsed_type = parsed.get("type")
    if parsed_type == "tool":
        return {
            "type": "tool",
            "tool": parsed.get("tool"),
            "args_preview": preview(json.dumps(parsed.get("args", {}), ensure_ascii=False), 220),
        }
    if parsed_type == "batch":
        steps = parsed.get("steps") if isinstance(parsed.get("steps"), list) else []
        return {
            "type": "batch",
            "tools": [
                step.get("tool")
                for step in steps
                if isinstance(step, dict)
            ],
            "step_count": len(steps),
        }
    if parsed_type == "final":
        return {
            "type": "final",
            "summary_preview": preview(str(parsed.get("summary", "")), 260),
        }
    return {"type": parsed_type}


def latest_model_complete_error(turn: dict[str, Any]) -> Any:
    errors = turn.get("model_complete_errors")
    if isinstance(errors, list) and errors:
        return errors[-1].get("error")
    return None


def extract_prompt_section_preview(
    prompt: str,
    start_marker: str,
    end_marker: str | None,
    limit: int,
) -> str:
    return preview(extract_prompt_section(prompt, start_marker, end_marker), limit)


def extract_prompt_section(
    prompt: str,
    start_marker: str,
    end_marker: str | None,
) -> str:
    if not prompt or start_marker not in prompt:
        return ""
    start = prompt.index(start_marker) + len(start_marker)
    if end_marker and end_marker in prompt[start:]:
        end = start + prompt[start:].index(end_marker)
        return prompt[start:end].strip()
    return prompt[start:].strip()


def extract_eval_script_patch_preview(eval_script: str | None) -> str | None:
    if not eval_script:
        return None
    match = re.search(r"git apply -v - <<'[^']+'\n(?P<patch>.*?)(?:\n[A-Z0-9_]+|\n: '>>>>> Start Test Output')", eval_script, re.S)
    if match:
        return preview(match.group("patch"), 4000)
    return preview(eval_script, 4000)


def split_nonempty_lines(text: str | None) -> list[str]:
    if not text:
        return []
    return [line.strip() for line in text.splitlines() if line.strip()]


def tail_text(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[-limit:]


def render_flow_report_markdown(flow: Any) -> list[str]:
    if not isinstance(flow, dict):
        return []
    task_input = flow.get("task_input", {})
    context = flow.get("context_assembly", {})
    tool_surface = flow.get("tool_surface", {})
    wrapper = flow.get("wrapper_persistence", {})
    official = flow.get("official", {})

    lines = [
        "## Chain Diagnosis",
        "",
        "### Findings",
    ]
    findings = flow.get("findings", [])
    if isinstance(findings, list) and findings:
        for finding in findings:
            if not isinstance(finding, dict):
                continue
            lines.append(
                f"- `{finding.get('stage')}` / `{finding.get('kind')}`: {finding.get('message')}"
            )
    else:
        lines.append("- No automated chain findings were derived.")

    lines.extend([
        "",
        "### Input And Context",
        f"- Repo path: `{task_input.get('repo_path')}`",
        f"- Base task: `{task_input.get('base_task_path')}` ({task_input.get('base_task_chars')} chars)",
        f"- Latest attempt task: `{task_input.get('latest_attempt_task_path')}` ({task_input.get('latest_attempt_task_chars')} chars)",
        f"- Latest attempt retry feedback present: `{task_input.get('latest_attempt_retry_feedback_present')}`",
        f"- Latest attempt structured retry target present: `{task_input.get('latest_attempt_structured_retry_target_present')}`",
        f"- Agent runs: `{context.get('agent_run_count')}`",
        f"- Repository context chars by attempt: `{context.get('repository_context_chars_by_attempt')}`",
        f"- First user prompt chars: `{context.get('first_user_prompt_chars')}`",
        f"- Latest user prompt chars: `{context.get('latest_user_prompt_chars')}`",
        f"- Tool surface ({tool_surface.get('tool_count')}): `{', '.join(tool_surface.get('tool_names') or [])}`",
        "",
        "### Wrapper And Verification",
        f"- Wrapper status: `{wrapper.get('status')}`",
        f"- AutoCode task status: `{wrapper.get('task_status')}`",
        f"- AutoCode return code: `{wrapper.get('auto_code_returncode')}`",
        f"- Patch accepted: `{wrapper.get('patch_accepted')}`",
        f"- Patch candidate: `{wrapper.get('patch_candidate_status')}`",
        f"- Patch changed files: `{wrapper.get('patch_changed_files')}`",
        f"- Patch chars: `{wrapper.get('patch_chars')}`",
        f"- Official report present: `{official.get('present')}`",
        f"- Official resolved: `{official.get('resolved')}`",
        f"- Official FAIL_TO_PASS failures: `{official.get('fail_to_pass_failure')}`",
        f"- Official PASS_TO_PASS failure list: `{official.get('pass_to_pass_failure')}`",
        "",
        "### Attempts",
        "| attempt | runId | wrapper result | model turns | key system actions | writes | verification | transport errors |",
        "|---:|---|---|---:|---|---|---|---|",
    ])

    attempts = flow.get("attempts", [])
    if isinstance(attempts, list):
        for attempt in attempts:
            if not isinstance(attempt, dict):
                continue
            actions = attempt.get("system_actions", {})
            wrapper_attempt = attempt.get("wrapper_attempt", {})
            key_actions = summarize_key_system_actions_for_markdown(actions)
            write_summary = summarize_write_actions_for_markdown(actions)
            verification_summary = summarize_verification_for_markdown(actions)
            transport_errors = actions.get("model_complete_errors", [])
            wrapper_result = (
                f"rc={wrapper_attempt.get('returncode')}; "
                f"task={wrapper_attempt.get('task_status')}; "
                f"patch={wrapper_attempt.get('patch_candidate_status')}"
            )
            lines.append(
                "| {attempt} | `{run}` | {wrapper_result} | {turns} | {key_actions} | {writes} | {verification} | {transport_errors} |".format(
                    attempt=attempt.get("attempt"),
                    run=markdown_table_escape(str(attempt.get("runId"))),
                    wrapper_result=markdown_table_escape(wrapper_result),
                    turns=len(attempt.get("model_turns", [])),
                    key_actions=markdown_table_escape(key_actions),
                    writes=markdown_table_escape(write_summary),
                    verification=markdown_table_escape(verification_summary),
                    transport_errors=markdown_table_escape(str(len(transport_errors))),
                )
            )

    return lines


def summarize_key_system_actions_for_markdown(actions: Any) -> str:
    if not isinstance(actions, dict):
        return ""
    parts: list[str] = []
    final_gates = actions.get("final_gate_events", [])
    if final_gates:
        parts.append(
            "final gates=" + ",".join(
                str(item.get("diagnostic_kind") or item.get("action"))
                for item in final_gates
                if isinstance(item, dict)
            )
        )
    gate_events = actions.get("gate_events", [])
    if gate_events:
        counts = Counter(
            str(item.get("action") or item.get("gate"))
            for item in gate_events
            if isinstance(item, dict)
        )
        parts.append("tool gates=" + ",".join(f"{key}:{value}" for key, value in counts.items()))
    materializations = actions.get("auto_materializations", [])
    if materializations:
        parts.append(
            "materialized=" + ",".join(
                str(item.get("materializedTool"))
                for item in materializations
                if isinstance(item, dict)
            )
        )
    failed_writes = actions.get("failed_writes", [])
    if failed_writes:
        diagnostics = [
            ",".join(item.get("diagnostic_kinds", []))
            for item in failed_writes
            if isinstance(item, dict)
        ]
        parts.append("failed writes=" + ",".join(filter(None, diagnostics)))
    return "; ".join(parts) if parts else "(none)"


def summarize_write_actions_for_markdown(actions: Any) -> str:
    if not isinstance(actions, dict):
        return ""
    successful = actions.get("successful_writes", [])
    failed = actions.get("failed_writes", [])
    parts: list[str] = []
    if successful:
        parts.append(
            "ok " + ",".join(
                str(item.get("tool"))
                for item in successful
                if isinstance(item, dict)
            )
        )
    if failed:
        parts.append(
            "failed " + ",".join(
                str(item.get("tool"))
                for item in failed
                if isinstance(item, dict)
            )
        )
    return "; ".join(parts) if parts else "(none)"


def summarize_verification_for_markdown(actions: Any) -> str:
    if not isinstance(actions, dict):
        return ""
    verifications = actions.get("verification_shells", [])
    if not verifications:
        return "(none)"
    return "; ".join(
        f"{'ok' if item.get('ok') else 'fail'} {preview(str(item.get('command') or ''), 120)}"
        for item in verifications
        if isinstance(item, dict)
    )


def render_markdown_report(
    report: dict[str, Any],
    model_turns: list[dict[str, Any]],
    artifacts: dict[int, dict[str, str]],
) -> str:
    run_info = report["run_info"]
    wrapper = report["wrapper_summary"]
    meta = wrapper.get("meta", {})
    summary = wrapper.get("summary", {})
    trace = report["trace"]
    lines = [
        "# AutoCode Focused Trace",
        "",
        "## Run",
        f"- Instance: `{run_info.get('instance_id')}`",
        f"- Run label: `{run_info.get('run_label')}`",
        f"- Provider: `{run_info.get('model', {}).get('provider')}`",
        f"- Model: `{run_info.get('model', {}).get('model')}`",
        f"- Base URL: `{run_info.get('model', {}).get('base_url')}`",
        f"- Output root: `{report['artifacts']['output_root']}`",
        "",
        "## Wrapper Outcome",
        f"- Status: `{meta.get('status')}`",
        f"- Wrapper outcome: `{meta.get('wrapper_outcome')}`",
        f"- Prediction emitted: `{meta.get('prediction_emitted')}`",
        f"- Patch accepted: `{meta.get('patch_accepted')}`",
        f"- Patch candidate: `{meta.get('patch_candidate_status')}`",
        f"- Prediction count: `{summary.get('prediction_count')}`",
        f"- Attempt count: `{meta.get('attempt_count')}`",
        f"- Patch acceptance errors: `{json.dumps(meta.get('patch_acceptance_errors'), ensure_ascii=False)}`",
        "",
        "## Trace Artifacts",
        f"- Raw agent trace JSONL: `{report['artifacts']['agent_trace_jsonl']}`",
        f"- Full report JSON: `{report['artifacts']['trace_report_json']}`",
        f"- Per-turn prompt/response dumps: `{report['artifacts']['turn_artifacts_dir']}`",
        f"- Session snapshots loaded: `{len(report['sessions'])}`",
        f"- Trace event count: `{trace['event_count']}`",
        f"- Trace event kinds: `{json.dumps(trace['counts_by_kind'], ensure_ascii=False)}`",
        "",
        "## Workspace Snapshots",
        f"- Pre-run status path: `{report['artifacts'].get('pre_run_workspace_status')}`",
        f"- Pre-run diff path: `{report['artifacts'].get('pre_run_workspace_diff')}`",
        f"- Post-run status path: `{report['artifacts'].get('post_run_workspace_status')}`",
        f"- Post-run diff path: `{report['artifacts'].get('post_run_workspace_diff')}`",
        f"- Pre-run changed files: `{preview(str(report.get('workspace_snapshots', {}).get('pre_run_diff_name_only') or ''), 240)}`",
        f"- Post-run changed files: `{preview(str(report.get('workspace_snapshots', {}).get('post_run_diff_name_only') or ''), 240)}`",
        "",
    ]
    lines.extend(render_flow_report_markdown(report.get("flow", {})))
    lines.extend([
        "",
        "## Model Turns",
        "| # | runId | turn | system chars | user chars | response chars | parsed | parse errors | files |",
        "|---|---|---:|---:|---:|---:|---|---:|---|",
    ])

    for turn in summarize_model_turns(model_turns, artifacts):
        files = turn.get("artifacts", {})
        file_text = "<br>".join(
            f"{name}: `{path}`" for name, path in sorted(files.items())
        )
        lines.append(
            "| {sequence} | `{run}` | {turn_index} | {system_chars} | {user_chars} | "
            "{response_chars} | `{parsed}` | {parse_errors} | {files} |".format(
                sequence=turn["sequence"],
                run=markdown_table_escape(str(turn.get("runId"))),
                turn_index=turn.get("turnIndex"),
                system_chars=turn["system_prompt_chars"],
                user_chars=turn["user_prompt_chars"],
                response_chars=turn["model_response_chars"],
                parsed=markdown_table_escape(str(turn.get("parsed_type"))),
                parse_errors=turn["parse_error_count"],
                files=file_text,
            )
        )

    lines.extend([
        "",
        "## System Execution Events",
        "| # | kind | tool/gate | ok | diagnostics | preview |",
        "|---|---|---|---|---|---|",
    ])
    interesting_events = [
        event for event in trace.get("events", [])
        if event.get("kind") in {
            "tool_step_start",
            "tool_gate_violation",
            "tool_auto_materialization",
            "tool_auto_materialization_skipped",
            "tool_execute_start",
            "tool_execute_result",
            "tool_execute_error",
        }
    ]
    for index, event in enumerate(interesting_events[:120], 1):
        tool_or_gate = event.get("toolName") or event.get("gate") or event.get("materializedTool")
        result = event.get("result") if isinstance(event.get("result"), dict) else {}
        ok = event.get("ok", result.get("ok"))
        diagnostics = event.get("diagnostics")
        preview_text = event.get("content") or result.get("content") or event.get("message") or ""
        lines.append(
            "| {index} | `{kind}` | `{tool}` | `{ok}` | `{diagnostics}` | {preview} |".format(
                index=index,
                kind=markdown_table_escape(str(event.get("kind"))),
                tool=markdown_table_escape(str(tool_or_gate)),
                ok=markdown_table_escape(str(ok)),
                diagnostics=markdown_table_escape(",".join(diagnostic_kinds(diagnostics))),
                preview=markdown_table_escape(preview(str(preview_text), 180)),
            )
        )

    if len(interesting_events) > 120:
        lines.append(
            f"| ... | `truncated` |  |  |  | {len(interesting_events) - 120} more events in JSON |"
        )

    lines.extend([
        "",
        "## Session Tool Summaries",
    ])
    for session in report["sessions"]:
        lines.append("")
        lines.append(f"### Attempt {session.get('attempt')}")
        lines.append(f"- Session: `{session.get('path')}`")
        lines.append("| event | tool | ok | diagnostics | preview |")
        lines.append("|---:|---|---|---|---|")
        for item in session.get("tool_event_summaries", [])[:80]:
            lines.append(
                "| {index} | `{tool}` | `{ok}` | `{diagnostics}` | {preview} |".format(
                    index=item.get("index"),
                    tool=markdown_table_escape(str(item.get("tool"))),
                    ok=markdown_table_escape(str(item.get("ok"))),
                    diagnostics=markdown_table_escape(",".join(item.get("diagnostic_kinds", []))),
                    preview=markdown_table_escape(str(item.get("content_preview", ""))),
                )
            )

    return "\n".join(lines) + "\n"


def attempt_number_from_name(name: str) -> int | None:
    match = re.search(r"attempt(\d+)-session\.json$", name)
    if not match:
        return None
    return int(match.group(1))


def diagnostic_kinds(diagnostics: Any) -> list[str]:
    if not isinstance(diagnostics, list):
        return []
    kinds: list[str] = []
    for diagnostic in diagnostics:
        if isinstance(diagnostic, dict):
            kind = diagnostic.get("kind")
            if kind is not None:
                kinds.append(str(kind))
    return kinds


def preview(text: str, limit: int) -> str:
    compact = " ".join(text.replace("\r", "\n").split())
    if len(compact) <= limit:
        return compact
    return compact[: max(0, limit - 3)] + "..."


def markdown_table_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("|", "\\|").replace("\n", " ")


def slug(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", value).strip("_")
    if not cleaned:
        return "run"
    return cleaned[:80]


if __name__ == "__main__":
    raise SystemExit(main())
