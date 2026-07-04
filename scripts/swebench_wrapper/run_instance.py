from __future__ import annotations

import argparse
import ast
import io
import json
import os
import re
import shlex
import shutil
import subprocess
import tokenize
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any

from .patch_utils import export_repo_patch, write_patch_file
from .prompt_builder import (
    DEFAULT_PROMPT_PROFILE,
    build_pytest_commands_from_hints,
    build_task_prompt,
    format_verifier_test_patch_context,
    looks_like_layout_affecting_option_task,
    looks_like_multi_entry_api_matrix_task,
    normalize_test_hint,
    normalize_prompt_profile,
)
from .session_utils import (
    SessionSummary,
    extract_session_path,
    fallback_latest_session,
    list_session_files,
    load_session_summary,
)


@dataclass
class WrapperConfig:
    node_executable: str
    auto_code_entry: str
    model_name_or_path: str
    default_agent_mode: str
    default_verify_mode: str
    default_approval_mode: str
    default_provider: str
    default_max_steps: int
    default_max_recovery_steps: int | None
    max_attempts: int
    pre_submit_python_executable: str
    auto_pre_submit_verification: bool
    auto_pre_submit_include_pass_to_pass: bool
    auto_pre_submit_max_commands: int
    auto_pre_submit_runner: str
    pre_submit_wsl_distro: str
    pre_submit_docker_image_template: str
    pre_submit_docker_setup_command: str
    pre_submit_apply_test_patch: bool
    auto_pre_submit_warm_instance_image_on_missing: bool
    pre_submit_dataset_name: str
    pre_submit_dataset_split: str
    pre_submit_image_namespace: str | None
    pre_submit_instance_image_tag: str
    pre_submit_env_image_tag: str
    reject_pre_submit_environment_failures: bool
    reject_removed_python_definitions: bool
    retry_on_no_patch: bool
    retry_on_patch_acceptance_failure: bool
    retry_max_steps_increment: int
    required_env: list[str]
    extra_auto_code_args: list[str] = field(default_factory=list)


@dataclass
class InstanceSpec:
    instance_id: str
    repo_path: str
    problem_statement: str
    hints_text: str = ""
    pre_submit_verification_commands: list[str] | None = None
    oracle_rules: list[dict[str, Any]] | None = None
    verified_findings: list[str] | None = None
    implementation_guardrails: list[str] | None = None
    required_changed_files: list[str] | None = None
    auto_pre_submit_verification: bool | None = None
    auto_pre_submit_include_pass_to_pass: bool | None = None
    reject_removed_python_definitions: bool | None = None
    reject_pre_submit_environment_failures: bool | None = None
    pre_submit_docker_setup_command: str | None = None
    pre_submit_apply_test_patch: bool | None = None
    test_patch: str = ""
    fail_to_pass: list[str] | None = None
    pass_to_pass: list[str] | None = None
    target_files: list[str] | None = None
    verification_commands: list[str] | None = None
    retry_instructions: str = ""
    structured_retry_target: dict[str, Any] | None = None
    semantic_inspection_hints: dict[str, Any] | None = None
    semantic_inspection_neighborhood: list[dict[str, Any]] | None = None
    prompt_profile: str = DEFAULT_PROMPT_PROFILE


@dataclass
class AttemptOutcome:
    attempt: int
    max_steps: int
    process: subprocess.CompletedProcess[str]
    source_session_path: Path | None
    session_summary: SessionSummary
    task_path: Path
    patch_text: str
    patch_error: str | None
    patch_changed_files: list[str]
    patch_acceptance_errors: list[str]
    patch_acceptance_diagnostics: list[dict[str, Any]]
    pre_submit_verification_results: list[dict[str, Any]]
    agent_diagnostics: list[dict[str, Any]]
    diagnostic_flags: list[str]
    stdout_path: Path
    stderr_path: Path
    agent_trace_path: Path
    pre_attempt_workspace_dirty_files: list[str] = field(default_factory=list)
    patch_write_evidence_files: list[str] = field(default_factory=list)
    verifier_test_patch_context: str = ""
    patch_acceptance_shadow_warnings: list[str] = field(default_factory=list)
    patch_acceptance_shadow_diagnostics: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class PreSubmitInstanceImageWarmupContext:
    instance_id: str
    wsl_distro: str
    dataset_name: str
    dataset_split: str
    image_namespace: str | None
    instance_image_tag: str
    env_image_tag: str
    enabled: bool = True


_EMPTY_STRUCTURED_RETRY_TARGET_GATE_OBSERVABILITY = {
    "read_only_loop_before_diff": 0,
    "verification_before_diff": 0,
    "verification_before_diff_inspection": 0,
    "final_before_diff": 0,
    "final_before_diff_inspection": 0,
}


@dataclass
class _PatchHunkLine:
    kind: str
    text: str
    old_lineno: int | None
    new_lineno: int | None


@dataclass
class _PatchHunk:
    file: str
    old_start: int
    new_start: int
    lines: list[_PatchHunkLine]


@dataclass
class _PythonFunctionInfo:
    qualified_name: str
    lineno: int
    end_lineno: int
    node: ast.AST


@dataclass
class _PythonClassInfo:
    qualified_name: str
    lineno: int
    end_lineno: int
    init_parameter_names: set[str]


@dataclass
class _ClaimedInitKwargClaim:
    kwargs: list[str]
    line_number: int


def load_config(path: Path) -> WrapperConfig:
    payload = json.loads(path.read_text(encoding="utf-8"))
    image_namespace = _normalize_optional_config_string(
        payload.get("pre_submit_image_namespace")
    )
    return WrapperConfig(
        node_executable=payload.get("node_executable", "node"),
        auto_code_entry=payload["auto_code_entry"],
        model_name_or_path=payload["model_name_or_path"],
        default_agent_mode=payload.get("default_agent_mode", "single"),
        default_verify_mode=payload.get("default_verify_mode", "auto"),
        default_approval_mode=payload.get("default_approval_mode", "always"),
        default_provider=payload.get("default_provider", "openai-compatible"),
        default_max_steps=int(payload.get("default_max_steps", 12)),
        default_max_recovery_steps=(
            int(payload["default_max_recovery_steps"])
            if payload.get("default_max_recovery_steps") is not None
            else None
        ),
        max_attempts=max(1, int(payload.get("max_attempts", 3))),
        pre_submit_python_executable=payload.get("pre_submit_python_executable", "python"),
        auto_pre_submit_verification=bool(payload.get("auto_pre_submit_verification", True)),
        auto_pre_submit_include_pass_to_pass=bool(payload.get("auto_pre_submit_include_pass_to_pass", False)),
        auto_pre_submit_max_commands=max(1, int(payload.get("auto_pre_submit_max_commands", 2))),
        auto_pre_submit_runner=payload.get("auto_pre_submit_runner", "wsl_docker_instance_apply_patch"),
        pre_submit_wsl_distro=payload.get("pre_submit_wsl_distro", "Ubuntu-24.04"),
        pre_submit_docker_image_template=payload.get(
            "pre_submit_docker_image_template",
            "sweb.eval.x86_64.{instance_id}:latest",
        ),
        pre_submit_docker_setup_command=payload.get("pre_submit_docker_setup_command", ""),
        pre_submit_apply_test_patch=bool(payload.get("pre_submit_apply_test_patch", True)),
        auto_pre_submit_warm_instance_image_on_missing=bool(
            payload.get("auto_pre_submit_warm_instance_image_on_missing", True)
        ),
        pre_submit_dataset_name=payload.get(
            "pre_submit_dataset_name",
            "SWE-bench/SWE-bench_Lite",
        ),
        pre_submit_dataset_split=payload.get("pre_submit_dataset_split", "test"),
        pre_submit_image_namespace=image_namespace,
        pre_submit_instance_image_tag=payload.get("pre_submit_instance_image_tag", "latest"),
        pre_submit_env_image_tag=payload.get("pre_submit_env_image_tag", "latest"),
        reject_pre_submit_environment_failures=bool(
            payload.get("reject_pre_submit_environment_failures", False)
        ),
        reject_removed_python_definitions=bool(payload.get("reject_removed_python_definitions", True)),
        retry_on_no_patch=bool(payload.get("retry_on_no_patch", True)),
        retry_on_patch_acceptance_failure=bool(payload.get("retry_on_patch_acceptance_failure", True)),
        retry_max_steps_increment=int(payload.get("retry_max_steps_increment", 8)),
        required_env=list(payload.get("required_env", [])),
        extra_auto_code_args=_coerce_string_list(payload.get("extra_auto_code_args")) or [],
    )


def load_instance_spec(path: Path) -> InstanceSpec:
    payload = json.loads(path.read_text(encoding="utf-8"))
    return _instance_spec_from_payload(payload)


def run_single_instance(
    config: WrapperConfig,
    spec: InstanceSpec,
    output_dir: Path,
) -> dict[str, Any]:
    output_dir.mkdir(parents=True, exist_ok=True)
    repo_path = Path(spec.repo_path).resolve()
    if not repo_path.exists():
        raise FileNotFoundError(f"Repository path does not exist: {repo_path}")

    _ensure_required_env(config.required_env)

    stdout_path = output_dir / "stdout.txt"
    stderr_path = output_dir / "stderr.txt"
    task_path = output_dir / "task.txt"
    patch_path = output_dir / "patch.diff"
    meta_path = output_dir / "meta.json"
    retry_note_path = output_dir / "retry-note.txt"
    prompt_profile = normalize_prompt_profile(spec.prompt_profile)
    effective_pre_submit_verification_commands = _resolve_pre_submit_verification_commands(
        config=config,
        spec=spec,
        repo_path=repo_path,
        output_dir=output_dir,
    )
    semantic_gate_status = _classify_semantic_gate_status(
        config=config,
        spec=spec,
        repo_path=repo_path,
        effective_pre_submit_verification_commands=effective_pre_submit_verification_commands,
    )
    pre_submit_instance_image_warmup_context = (
        _build_pre_submit_instance_image_warmup_context(
            config=config,
            spec=spec,
        )
    )
    effective_pre_submit_apply_test_patch = (
        spec.pre_submit_apply_test_patch
        if spec.pre_submit_apply_test_patch is not None
        else config.pre_submit_apply_test_patch
    )
    verifier_test_patch_context = (
        format_verifier_test_patch_context(
            spec.test_patch,
            fail_to_pass=spec.fail_to_pass or [],
        )
        if effective_pre_submit_apply_test_patch
        else ""
    )

    base_task = build_task_prompt({
        "problem_statement": spec.problem_statement,
        "hints_text": spec.hints_text,
        "pre_submit_verification_commands": effective_pre_submit_verification_commands,
        "verified_findings": spec.verified_findings or [],
        "implementation_guardrails": spec.implementation_guardrails or [],
        "required_changed_files": spec.required_changed_files or [],
        "FAIL_TO_PASS": spec.fail_to_pass or [],
        "PASS_TO_PASS": spec.pass_to_pass or [],
        "target_files": spec.target_files or [],
        "verification_commands": spec.verification_commands or [],
        "retry_instructions": spec.retry_instructions,
        "semantic_inspection_hints": spec.semantic_inspection_hints or {},
        "semantic_inspection_neighborhood": spec.semantic_inspection_neighborhood or [],
        "prompt_profile": prompt_profile,
        "pre_submit_apply_test_patch": effective_pre_submit_apply_test_patch,
        "test_patch": spec.test_patch,
    })
    if spec.structured_retry_target is not None:
        base_task = _append_retry_feedback(
            base_task,
            "",
            structured_retry_target=spec.structured_retry_target,
        )
    initial_workspace_dirty_files = _collect_workspace_dirty_paths(repo_path)
    initial_workspace_cleaned = False
    if initial_workspace_dirty_files:
        _reset_repo_workspace(repo_path)
        initial_workspace_cleaned = True

    previous_sessions = list_session_files(repo_path)
    attempt_logs: list[dict[str, Any]] = []
    attempt_outcomes: list[AttemptOutcome] = []
    retry_reason: str | None = None
    max_steps = config.default_max_steps
    semantic_attempt_count = 0
    transport_retry_count = 0
    max_transport_retries = _max_model_transport_retries(config)
    attempt_number = 0
    pre_submit_environment_failure_cache: dict[str, dict[str, Any]] = {}

    while semantic_attempt_count < config.max_attempts + 1:
        attempt_number += 1
        attempt_label = f"attempt{attempt_number}"
        pre_attempt_workspace_dirty_files = _collect_workspace_dirty_paths(repo_path)
        if pre_attempt_workspace_dirty_files:
            _reset_repo_workspace(repo_path)
            previous_sessions = list_session_files(repo_path)
        retry_feedback_outcome = (
            _select_retry_feedback_outcome(attempt_outcomes)
            if attempt_outcomes
            else None
        )
        structured_retry_target = (
            _build_structured_retry_target_for_attempts(attempt_outcomes)
            if attempt_outcomes
            else None
        )
        retry_feedback = (
            _build_retry_feedback_for_attempts(attempt_outcomes)
            if attempt_outcomes
            else ""
        )
        task = _append_retry_feedback(
            base_task,
            retry_feedback,
            structured_retry_target=structured_retry_target,
        )
        current_task_path = (
            task_path if attempt_number == 1 else output_dir / f"{attempt_label}-task.txt"
        )
        current_task_path.write_text(task, encoding="utf-8")
        current_agent_trace_path = output_dir / f"{attempt_label}-agent-trace.jsonl"
        process = _run_autocode_process_with_agent_trace(
            config,
            repo_path,
            task,
            max_steps=max_steps,
            task_file=current_task_path,
            agent_trace_path=current_agent_trace_path,
        )
        current_stdout_path = stdout_path if attempt_number == 1 else output_dir / f"{attempt_label}-stdout.txt"
        current_stderr_path = stderr_path if attempt_number == 1 else output_dir / f"{attempt_label}-stderr.txt"
        current_stdout_path.write_text(process.stdout, encoding="utf-8")
        current_stderr_path.write_text(process.stderr, encoding="utf-8")

        session_path = extract_session_path(process.stdout, process.stderr)
        if session_path is None:
            session_path = fallback_latest_session(repo_path, previous_sessions)
        current_session_summary = load_session_summary(session_path)
        current_source_session_path = current_session_summary.session_path
        current_session_summary = _materialize_session_summary(
            current_session_summary,
            output_dir=output_dir,
            attempt_label=attempt_label,
        )

        current_patch_text = ""
        current_patch_error: str | None = None
        current_patch_changed_files: list[str] = []
        current_patch_acceptance_errors: list[str] = []
        current_patch_acceptance_diagnostics: list[dict[str, Any]] = []
        current_patch_acceptance_shadow_warnings: list[str] = []
        current_patch_acceptance_shadow_diagnostics: list[dict[str, Any]] = []
        current_pre_submit_verification_results: list[dict[str, Any]] = []
        current_patch_write_evidence_files = _collect_session_write_evidence_files(
            current_session_summary,
        )
        try:
            current_patch_text = export_repo_patch(repo_path)
            current_patch_changed_files = _extract_changed_files_from_patch(current_patch_text)
            current_patch_acceptance_errors, current_pre_submit_verification_results = _evaluate_patch_acceptance(
                repo_path=repo_path,
                patch_text=current_patch_text,
                changed_files=current_patch_changed_files,
                required_changed_files=spec.required_changed_files or [],
                pre_submit_verification_commands=effective_pre_submit_verification_commands,
                oracle_rules=spec.oracle_rules or [],
                problem_statement=spec.problem_statement,
                fail_to_pass=spec.fail_to_pass or [],
                pass_to_pass=spec.pass_to_pass or [],
                reject_removed_python_definitions=_resolve_reject_removed_python_definitions(
                    config=config,
                    spec=spec,
                ),
                reject_pre_submit_environment_failures=_resolve_reject_pre_submit_environment_failures(
                    config=config,
                    spec=spec,
                ),
                python_executable=config.pre_submit_python_executable,
                output_dir=output_dir,
                attempt_label=attempt_label,
                environment_failure_cache=pre_submit_environment_failure_cache,
                instance_image_warmup_context=pre_submit_instance_image_warmup_context,
                session_summary=current_session_summary,
            )
        except Exception as error:  # pragma: no cover - kept explicit for wrapper diagnostics
            current_patch_error = str(error)

        current_patch_acceptance_errors = _dedupe_strings([
            *current_patch_acceptance_errors,
            *_extract_failed_summary_patch_acceptance_errors(
                current_session_summary.final_summary
            ),
        ])
        current_agent_diagnostics = _collect_agent_diagnostics(
            stdout=process.stdout,
            stderr=process.stderr,
            session_summary=current_session_summary,
        )
        current_semantic_inspection_observability = _collect_semantic_inspection_observability(
            current_session_summary,
            spec=spec,
        )
        current_structured_retry_target_gate_observability = (
            _collect_structured_retry_target_gate_observability(
                current_session_summary
            )
        )
        current_layout_closure_observability_status = _classify_layout_closure_observability_status(
            spec=spec,
            observability=current_semantic_inspection_observability,
        )
        layout_closure_diagnostic = _build_layout_closure_gap_diagnostic(
            status=current_layout_closure_observability_status,
            observability=current_semantic_inspection_observability,
        )
        current_api_matrix_observability_status = _classify_api_matrix_observability_status(
            spec=spec,
            observability=current_semantic_inspection_observability,
        )
        multi_entry_api_closure_diagnostic = _build_multi_entry_api_closure_gap_diagnostic(
            status=current_api_matrix_observability_status,
            observability=current_semantic_inspection_observability,
        )
        current_effective_structured_retry_target = (
            structured_retry_target
            if structured_retry_target is not None
            else spec.structured_retry_target
        )
        current_round_trip_contract_observability_status = (
            _classify_round_trip_contract_observability_status(
                structured_retry_target=current_effective_structured_retry_target,
                observability=current_semantic_inspection_observability,
            )
        )
        round_trip_contract_observability_diagnostic = (
            _build_round_trip_contract_observability_diagnostic(
                status=current_round_trip_contract_observability_status,
                structured_retry_target=current_effective_structured_retry_target,
                observability=current_semantic_inspection_observability,
            )
        )
        if current_patch_text.strip() and _should_enforce_semantic_closure_patch_gate(
            semantic_gate_status=semantic_gate_status,
            pre_submit_verification_results=current_pre_submit_verification_results,
        ):
            layout_closure_error = _build_layout_closure_gap_error(
                status=current_layout_closure_observability_status,
                observability=current_semantic_inspection_observability,
            )
            if layout_closure_error:
                current_patch_acceptance_shadow_warnings = _dedupe_strings([
                    *current_patch_acceptance_shadow_warnings,
                    layout_closure_error,
                ])
            multi_entry_api_closure_error = _build_multi_entry_api_closure_gap_error(
                status=current_api_matrix_observability_status,
                observability=current_semantic_inspection_observability,
            )
            if multi_entry_api_closure_error:
                current_patch_acceptance_shadow_warnings = _dedupe_strings([
                    *current_patch_acceptance_shadow_warnings,
                    multi_entry_api_closure_error,
                ])
        if layout_closure_diagnostic:
            current_agent_diagnostics = _dedupe_agent_diagnostics([
                *current_agent_diagnostics,
                layout_closure_diagnostic,
            ])
        if multi_entry_api_closure_diagnostic:
            current_agent_diagnostics = _dedupe_agent_diagnostics([
                *current_agent_diagnostics,
                multi_entry_api_closure_diagnostic,
            ])
        if round_trip_contract_observability_diagnostic:
            current_agent_diagnostics = _dedupe_agent_diagnostics([
                *current_agent_diagnostics,
                round_trip_contract_observability_diagnostic,
            ])
        recovery_transport_diagnostic = _build_recovery_request_transport_diagnostic(
            stdout=process.stdout,
            stderr=process.stderr,
            session_summary=current_session_summary,
            agent_trace_path=current_agent_trace_path,
            agent_diagnostics=current_agent_diagnostics,
        )
        if recovery_transport_diagnostic:
            current_agent_diagnostics = _dedupe_agent_diagnostics([
                *current_agent_diagnostics,
                recovery_transport_diagnostic,
            ])
        if current_patch_text.strip():
            shape_matrix_local_sibling_error = (
                _build_shape_matrix_local_sibling_incomplete_error(
                    current_agent_diagnostics,
                    raw_events=current_session_summary.raw_events or [],
                )
            )
            if shape_matrix_local_sibling_error:
                current_patch_acceptance_shadow_warnings = _dedupe_strings([
                    *current_patch_acceptance_shadow_warnings,
                    shape_matrix_local_sibling_error,
                ])
        current_patch_acceptance_errors, split_shadow_warnings = (
            _split_patch_acceptance_hard_and_shadow(current_patch_acceptance_errors)
        )
        current_patch_acceptance_shadow_warnings = _dedupe_strings([
            *current_patch_acceptance_shadow_warnings,
            *split_shadow_warnings,
        ])
        current_patch_acceptance_diagnostics = _build_patch_acceptance_diagnostics(
            current_patch_acceptance_errors
        )
        current_patch_acceptance_shadow_diagnostics = _build_patch_acceptance_diagnostics(
            current_patch_acceptance_shadow_warnings
        )
        diagnostic_flags = _collect_attempt_flags(
            stdout=process.stdout,
            stderr=process.stderr,
            session_summary=current_session_summary,
            patch_acceptance_errors=current_patch_acceptance_errors,
            pre_submit_verification_results=current_pre_submit_verification_results,
            agent_diagnostics=current_agent_diagnostics,
        )
        current_outcome = AttemptOutcome(
            attempt=attempt_number,
            max_steps=max_steps,
            process=process,
            source_session_path=current_source_session_path,
            session_summary=current_session_summary,
            task_path=current_task_path,
            patch_text=current_patch_text,
            patch_error=current_patch_error,
            patch_changed_files=current_patch_changed_files,
            patch_acceptance_errors=current_patch_acceptance_errors,
            patch_acceptance_diagnostics=current_patch_acceptance_diagnostics,
            pre_submit_verification_results=current_pre_submit_verification_results,
            agent_diagnostics=current_agent_diagnostics,
            diagnostic_flags=diagnostic_flags,
            stdout_path=current_stdout_path,
            stderr_path=current_stderr_path,
            agent_trace_path=current_agent_trace_path,
            pre_attempt_workspace_dirty_files=pre_attempt_workspace_dirty_files,
            patch_write_evidence_files=current_patch_write_evidence_files,
            verifier_test_patch_context=verifier_test_patch_context,
            patch_acceptance_shadow_warnings=current_patch_acceptance_shadow_warnings,
            patch_acceptance_shadow_diagnostics=current_patch_acceptance_shadow_diagnostics,
        )
        attempt_outcomes.append(current_outcome)
        attempt_logs.append(_attempt_log_from_outcome(
            current_outcome,
            semantic_gate_status=semantic_gate_status,
            semantic_inspection_observability=current_semantic_inspection_observability,
            layout_closure_observability_status=current_layout_closure_observability_status,
            api_matrix_observability_status=current_api_matrix_observability_status,
            round_trip_contract_observability_status=(
                current_round_trip_contract_observability_status
            ),
            structured_retry_target_gate_observability=(
                current_structured_retry_target_gate_observability
            ),
            structured_retry_target=_build_structured_retry_target(current_outcome),
        ))
        transport_only_failure = _is_model_transport_only_failure(current_outcome)
        if transport_only_failure:
            transport_retry_count += 1
        else:
            semantic_attempt_count += 1

        verification_environment_no_patch_retry_target = (
            _has_no_patch_verification_environment_guard_target(current_outcome)
        )
        concrete_fail_to_pass_extra_retry_budget_remaining = (
            _should_grant_concrete_fail_to_pass_semantic_extra_retry(
                current_outcome,
                semantic_attempt_count=semantic_attempt_count,
                max_attempts=config.max_attempts,
            )
        )
        verification_environment_extra_retry_budget_remaining = (
            _should_grant_verification_environment_no_patch_semantic_extra_retry(
                current_outcome,
                semantic_attempt_count=semantic_attempt_count,
                max_attempts=config.max_attempts,
            )
        )
        extra_semantic_retry_budget_remaining = (
            concrete_fail_to_pass_extra_retry_budget_remaining
            or verification_environment_extra_retry_budget_remaining
        )
        semantic_retry_budget_remaining = (
            semantic_attempt_count < config.max_attempts
            or extra_semantic_retry_budget_remaining
        )
        transport_retry_budget_remaining = (
            transport_only_failure
            and transport_retry_count <= max_transport_retries
        )
        semantic_failure_retry_budget_remaining = (
            semantic_retry_budget_remaining
            and not transport_only_failure
        )
        should_retry = not current_patch_error and (
            (transport_retry_budget_remaining and config.retry_on_no_patch) or (
                semantic_failure_retry_budget_remaining
                and
                config.retry_on_no_patch
                and (
                    (
                        not current_patch_text.strip()
                        and _should_retry_no_patch(
                            process.stdout,
                            process.stderr,
                            current_session_summary,
                            current_agent_diagnostics,
                        )
                    ) or verification_environment_no_patch_retry_target
                    or _should_retry_step_limited_patch(
                        stdout=process.stdout,
                        stderr=process.stderr,
                        session_summary=current_session_summary,
                        patch_text=current_patch_text,
                        agent_diagnostics=current_agent_diagnostics,
                    ) or _should_retry_missing_verification_patch(
                        session_summary=current_session_summary,
                        patch_text=current_patch_text,
                    )
                )
            ) or (
                semantic_failure_retry_budget_remaining
                and
                config.retry_on_patch_acceptance_failure
                and _should_retry_patch_acceptance_failure(
                    patch_acceptance_errors=current_patch_acceptance_errors,
                )
            )
        )
        if should_retry:
            retry_reason = _build_retry_reason_for_attempts(attempt_outcomes)
            retry_note_path.write_text(retry_reason, encoding="utf-8")
            _reset_repo_workspace(repo_path)
            max_steps = config.default_max_steps + max(config.retry_max_steps_increment, 1)
            previous_sessions = list_session_files(repo_path)
            continue
        break

    selected_outcome, preservation_reason = _select_final_attempt(attempt_outcomes)
    latest_outcome = attempt_outcomes[-1]
    selected_patch_text = selected_outcome.patch_text
    selected_patch_error = selected_outcome.patch_error
    selected_session_summary = selected_outcome.session_summary
    selected_patch_usable = _is_usable_patch(selected_outcome)
    selected_reporting_meta = _build_patch_reporting_meta(selected_outcome)
    latest_reporting_meta = _build_patch_reporting_meta(latest_outcome)
    selected_semantic_inspection_observability = _collect_semantic_inspection_observability(
        selected_session_summary,
        spec=spec,
    )
    latest_semantic_inspection_observability = _collect_semantic_inspection_observability(
        latest_outcome.session_summary,
        spec=spec,
    )
    selected_layout_closure_observability_status = _classify_layout_closure_observability_status(
        spec=spec,
        observability=selected_semantic_inspection_observability,
    )
    latest_layout_closure_observability_status = _classify_layout_closure_observability_status(
        spec=spec,
        observability=latest_semantic_inspection_observability,
    )
    selected_api_matrix_observability_status = _classify_api_matrix_observability_status(
        spec=spec,
        observability=selected_semantic_inspection_observability,
    )
    latest_api_matrix_observability_status = _classify_api_matrix_observability_status(
        spec=spec,
        observability=latest_semantic_inspection_observability,
    )
    selected_effective_structured_retry_target = (
        structured_retry_target
        if structured_retry_target is not None
        else spec.structured_retry_target
    )
    selected_round_trip_contract_observability_status = (
        _classify_round_trip_contract_observability_status(
            structured_retry_target=selected_effective_structured_retry_target,
            observability=selected_semantic_inspection_observability,
        )
    )
    latest_effective_structured_retry_target = (
        structured_retry_target
        if structured_retry_target is not None
        else spec.structured_retry_target
    )
    latest_round_trip_contract_observability_status = (
        _classify_round_trip_contract_observability_status(
            structured_retry_target=latest_effective_structured_retry_target,
            observability=latest_semantic_inspection_observability,
        )
    )
    selected_structured_retry_target_gate_observability = (
        _collect_structured_retry_target_gate_observability(
            selected_session_summary
        )
    )
    latest_structured_retry_target_gate_observability = (
        _collect_structured_retry_target_gate_observability(
            latest_outcome.session_summary
        )
    )

    if selected_patch_text:
        write_patch_file(selected_patch_text, patch_path)

    prediction_record = (
        {
            "instance_id": spec.instance_id,
            "model_name_or_path": config.model_name_or_path,
            "model_patch": selected_patch_text,
        }
        if selected_patch_text and selected_patch_usable
        else None
    )
    patch_accepted = bool(selected_patch_text and selected_patch_usable)
    prediction_emitted = bool(prediction_record)

    status = _classify_result(
        task_status=selected_session_summary.task_status,
        final_verdict_status=selected_session_summary.final_verdict_status,
        patch_text=selected_patch_text,
        patch_error=selected_patch_error,
        patch_usable=selected_patch_usable,
    )
    diagnostics = list(selected_outcome.diagnostic_flags)
    if preservation_reason:
        diagnostics = _dedupe_strings([
            *diagnostics,
            "preserved_patch_from_earlier_attempt",
        ])
    latest_non_transport_outcome = _find_latest_non_transport_attempt(attempt_outcomes)
    latest_useful_outcome = _find_latest_useful_attempt(attempt_outcomes)
    latest_structured_retry_target_outcome = _select_structured_retry_target_outcome_for_attempts(
        attempt_outcomes
    )
    structured_retry_target_consumption_meta = (
        _build_structured_retry_target_consumption_meta(
            attempt_outcomes,
            latest_outcome=latest_outcome,
        )
    )
    latest_structured_retry_target = (
        _build_structured_retry_target_for_attempts(attempt_outcomes)
        if latest_structured_retry_target_outcome is not None
        else None
    )
    if status == "resolved":
        structured_retry_target = None
        structured_retry_target_attempt = None
    else:
        retry_target_outcome = latest_structured_retry_target_outcome
        structured_retry_target = latest_structured_retry_target
        structured_retry_target_attempt = (
            retry_target_outcome.attempt if structured_retry_target else None
        )
    effective_diagnostic_outcome = (
        selected_outcome
        if selected_outcome.agent_diagnostics
        else latest_useful_outcome or selected_outcome
    )
    if effective_diagnostic_outcome is not selected_outcome and effective_diagnostic_outcome.agent_diagnostics:
        diagnostics = _dedupe_strings([
            *diagnostics,
            *effective_diagnostic_outcome.diagnostic_flags,
            "preserved_latest_useful_attempt_diagnostics",
        ])
    model_transport_error_attempts = [
        outcome.attempt for outcome in attempt_outcomes if _is_model_transport_failure(outcome)
    ]
    transport_only_error_attempts = [
        outcome.attempt for outcome in attempt_outcomes if _is_model_transport_only_failure(outcome)
    ]
    semantic_attempts = [
        outcome.attempt for outcome in attempt_outcomes if not _is_model_transport_only_failure(outcome)
    ]
    selected_patch_change_observability = _build_patch_change_observability(
        selected_outcome.patch_changed_files
    )

    result = {
        "autocode_report_schema_version": "min_invasive_v1_2",
        "instance_id": spec.instance_id,
        "repo_path": str(repo_path),
        "status": status,
        "wrapper_outcome": _classify_wrapper_outcome(
            status=status,
            patch_accepted=patch_accepted,
            prediction_emitted=prediction_emitted,
        ),
        **selected_reporting_meta,
        "prediction_emitted": prediction_emitted,
        "prediction_submitted": prediction_emitted,
        "patch_accepted": patch_accepted,
        "wrapper_accepted": patch_accepted,
        "auto_code_returncode": selected_outcome.process.returncode,
        "latest_attempt_returncode": latest_outcome.process.returncode,
        "task_status": selected_session_summary.task_status,
        "final_verdict_status": selected_session_summary.final_verdict_status,
        "final_summary": selected_session_summary.final_summary,
        "session_path": str(selected_session_summary.session_path) if selected_session_summary.session_path else None,
        "source_session_path": str(selected_outcome.source_session_path) if selected_outcome.source_session_path else None,
        "latest_attempt_session_path": str(latest_outcome.session_summary.session_path) if latest_outcome.session_summary.session_path else None,
        "latest_attempt_source_session_path": str(latest_outcome.source_session_path) if latest_outcome.source_session_path else None,
        "stdout_path": str(selected_outcome.stdout_path),
        "stderr_path": str(selected_outcome.stderr_path),
        "agent_trace_path": str(selected_outcome.agent_trace_path),
        "latest_attempt_stdout_path": str(latest_outcome.stdout_path),
        "latest_attempt_stderr_path": str(latest_outcome.stderr_path),
        "latest_attempt_agent_trace_path": str(latest_outcome.agent_trace_path),
        "task_path": str(selected_outcome.task_path),
        "base_task_path": str(task_path),
        "latest_attempt_task_path": str(latest_outcome.task_path),
        "patch_path": str(patch_path) if selected_patch_text else None,
        "patch_error": selected_patch_error,
        **selected_patch_change_observability,
        "patch_changed_files": selected_outcome.patch_changed_files,
        "patch_write_evidence_files": selected_outcome.patch_write_evidence_files,
        "patch_acceptance_errors": selected_outcome.patch_acceptance_errors,
        "patch_acceptance_diagnostics": selected_outcome.patch_acceptance_diagnostics,
        "patch_acceptance_shadow_warnings": (
            selected_outcome.patch_acceptance_shadow_warnings
        ),
        "patch_acceptance_shadow_diagnostics": (
            selected_outcome.patch_acceptance_shadow_diagnostics
        ),
        "pre_submit_verification_results": selected_outcome.pre_submit_verification_results,
        "agent_diagnostics": selected_outcome.agent_diagnostics,
        "latest_attempt_patch_error": latest_outcome.patch_error,
        "latest_attempt_patch_changed_files": latest_outcome.patch_changed_files,
        "latest_attempt_patch_write_evidence_files": latest_outcome.patch_write_evidence_files,
        "latest_attempt_patch_acceptance_errors": latest_outcome.patch_acceptance_errors,
        "latest_attempt_patch_acceptance_diagnostics": latest_outcome.patch_acceptance_diagnostics,
        "latest_attempt_patch_acceptance_shadow_warnings": (
            latest_outcome.patch_acceptance_shadow_warnings
        ),
        "latest_attempt_patch_acceptance_shadow_diagnostics": (
            latest_outcome.patch_acceptance_shadow_diagnostics
        ),
        "latest_attempt_pre_submit_verification_results": latest_outcome.pre_submit_verification_results,
        "latest_attempt_agent_diagnostics": latest_outcome.agent_diagnostics,
        "latest_attempt_patch_candidate_status": latest_reporting_meta["patch_candidate_status"],
        "latest_attempt_local_verification_status": latest_reporting_meta["local_verification_status"],
        "latest_attempt_semantic_confidence": latest_reporting_meta["semantic_confidence"],
        "latest_attempt_official_status": latest_reporting_meta["official_status"],
        "semantic_inspection_observability": selected_semantic_inspection_observability,
        "latest_attempt_semantic_inspection_observability": (
            latest_semantic_inspection_observability
        ),
        "structured_retry_target_gate_observability": (
            selected_structured_retry_target_gate_observability
        ),
        "latest_attempt_structured_retry_target_gate_observability": (
            latest_structured_retry_target_gate_observability
        ),
        "layout_closure_observability_status": selected_layout_closure_observability_status,
        "latest_attempt_layout_closure_observability_status": (
            latest_layout_closure_observability_status
        ),
        "api_matrix_observability_status": selected_api_matrix_observability_status,
        "latest_attempt_api_matrix_observability_status": (
            latest_api_matrix_observability_status
        ),
        "round_trip_contract_observability_status": (
            selected_round_trip_contract_observability_status
        ),
        "latest_attempt_round_trip_contract_observability_status": (
            latest_round_trip_contract_observability_status
        ),
        "changed_files": selected_session_summary.changed_files,
        "retry_reason": retry_reason,
        "structured_retry_target": structured_retry_target,
        "structured_retry_target_attempt": structured_retry_target_attempt,
        "latest_structured_retry_target": latest_structured_retry_target,
        "latest_structured_retry_target_attempt": (
            latest_structured_retry_target_outcome.attempt
            if latest_structured_retry_target is not None
            else None
        ),
        **structured_retry_target_consumption_meta,
        "attempt_count": len(attempt_logs),
        "selected_attempt": selected_outcome.attempt,
        "latest_attempt": latest_outcome.attempt,
        "latest_non_transport_attempt": (
            latest_non_transport_outcome.attempt if latest_non_transport_outcome else None
        ),
        "latest_useful_attempt": (
            latest_useful_outcome.attempt if latest_useful_outcome else None
        ),
        "preserved_patch_from_earlier_attempt": bool(preservation_reason),
        "preservation_reason": preservation_reason,
        "attempt_logs": attempt_logs,
        "diagnostic_flags": diagnostics,
        "latest_attempt_diagnostic_flags": latest_outcome.diagnostic_flags,
        "semantic_attempt_count": len(semantic_attempts),
        "semantic_attempts": semantic_attempts,
        "max_semantic_attempts": config.max_attempts + 1,
        "semantic_retry_budget": config.max_attempts,
        "transport_attempt_count": len(model_transport_error_attempts),
        "transport_attempts": model_transport_error_attempts,
        "transport_only_attempt_count": len(transport_only_error_attempts),
        "transport_retry_count": len(transport_only_error_attempts),
        "model_transport_error_count": len(model_transport_error_attempts),
        "transport_only_error_count": len(transport_only_error_attempts),
        "model_transport_error_attempts": model_transport_error_attempts,
        "transport_only_error_attempts": transport_only_error_attempts,
        "transport_retry_exhausted": bool(
            transport_only_error_attempts
            and latest_outcome.attempt == transport_only_error_attempts[-1]
            and len(transport_only_error_attempts) > max_transport_retries
        ),
        "max_transport_retries": max_transport_retries,
        "effective_agent_diagnostics": effective_diagnostic_outcome.agent_diagnostics,
        "effective_diagnostic_flags": effective_diagnostic_outcome.diagnostic_flags,
        "effective_diagnostics_attempt": effective_diagnostic_outcome.attempt,
        "initial_workspace_dirty_files": initial_workspace_dirty_files,
        "initial_workspace_cleaned": initial_workspace_cleaned,
        "semantic_gate_status": semantic_gate_status,
        "latest_attempt_semantic_gate_status": semantic_gate_status,
        "preserved_agent_diagnostics_from_attempt": (
            effective_diagnostic_outcome.attempt
            if effective_diagnostic_outcome is not selected_outcome
            and effective_diagnostic_outcome.agent_diagnostics
            else None
        ),
        "prediction_record": prediction_record,
        "spec": asdict(spec),
        "effective_pre_submit_verification_commands": effective_pre_submit_verification_commands,
    }
    meta_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return result


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Run auto-code on one materialized SWE-bench instance.")
    parser.add_argument("--config", required=True, help="Path to wrapper config JSON.")
    parser.add_argument("--spec-file", required=True, help="Path to one instance spec JSON file.")
    parser.add_argument("--output-dir", required=True, help="Directory to store logs, task text, patch, and metadata.")
    parser.add_argument(
        "--prompt-profile",
        default=None,
        help="Optional prompt profile override for this run. Unknown values fall back to default.",
    )
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    config = load_config(Path(args.config))
    spec = load_instance_spec(Path(args.spec_file))
    if args.prompt_profile:
        spec = replace(spec, prompt_profile=normalize_prompt_profile(args.prompt_profile))
    result = run_single_instance(config, spec, Path(args.output_dir))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] != "wrapper_error" else 1


def _instance_spec_from_payload(payload: dict[str, Any]) -> InstanceSpec:
    return InstanceSpec(
        instance_id=_require_string(payload, "instance_id"),
        repo_path=_require_string(payload, "repo_path"),
        problem_statement=_require_string(payload, "problem_statement"),
        hints_text=_coerce_optional_string(payload.get("hints_text")) or "",
        pre_submit_verification_commands=_coerce_string_list(payload.get("pre_submit_verification_commands")),
        oracle_rules=_coerce_dict_list(payload.get("oracle_rules")),
        verified_findings=_coerce_string_list(payload.get("verified_findings")),
        implementation_guardrails=_coerce_string_list(payload.get("implementation_guardrails")),
        required_changed_files=_coerce_string_list(payload.get("required_changed_files")),
        auto_pre_submit_verification=_coerce_optional_bool(payload.get("auto_pre_submit_verification")),
        auto_pre_submit_include_pass_to_pass=_coerce_optional_bool(payload.get("auto_pre_submit_include_pass_to_pass")),
        reject_removed_python_definitions=_coerce_optional_bool(payload.get("reject_removed_python_definitions")),
        reject_pre_submit_environment_failures=_coerce_optional_bool(
            payload.get("reject_pre_submit_environment_failures")
        ),
        pre_submit_docker_setup_command=_coerce_optional_string(payload.get("pre_submit_docker_setup_command")),
        pre_submit_apply_test_patch=_coerce_optional_bool(payload.get("pre_submit_apply_test_patch")),
        test_patch=_coerce_optional_raw_string(payload.get("test_patch")) or "",
        fail_to_pass=_coerce_string_list(payload.get("FAIL_TO_PASS")),
        pass_to_pass=_coerce_string_list(payload.get("PASS_TO_PASS")),
        target_files=_coerce_string_list(payload.get("target_files")),
        verification_commands=_coerce_string_list(payload.get("verification_commands")),
        retry_instructions=_coerce_optional_string(payload.get("retry_instructions")) or "",
        structured_retry_target=_coerce_optional_dict(payload.get("structured_retry_target")),
        semantic_inspection_hints=_coerce_optional_dict(
            payload.get("semantic_inspection_hints")
            or payload.get("semanticInspectionHints")
        ),
        semantic_inspection_neighborhood=_coerce_dict_list(
            payload.get("semantic_inspection_neighborhood")
            or payload.get("semanticInspectionNeighborhood")
        ),
        prompt_profile=normalize_prompt_profile(payload.get("prompt_profile")),
    )


def _build_autocode_command(config: WrapperConfig, repo_path: Path, task: str) -> list[str]:
    return _build_autocode_command_with_steps(
        config=config,
        repo_path=repo_path,
        task=task,
        max_steps=config.default_max_steps,
    )


def _build_autocode_command_with_steps(
    config: WrapperConfig,
    repo_path: Path,
    task: str,
    max_steps: int,
    task_file: Path | None = None,
) -> list[str]:
    task_args = ["--task-file", str(task_file)] if task_file is not None else [task]
    command = [
        config.node_executable,
        config.auto_code_entry,
        "run",
        *task_args,
        "--cwd",
        str(repo_path),
        "--agent-mode",
        config.default_agent_mode,
        "--verify-mode",
        config.default_verify_mode,
        "--approval",
        config.default_approval_mode,
        "--provider",
        config.default_provider,
        "--max-steps",
        str(max_steps),
    ]
    if config.default_max_recovery_steps is not None:
        command.extend([
            "--max-recovery-steps",
            str(config.default_max_recovery_steps),
        ])
    command.extend(config.extra_auto_code_args)
    return command


def _run_autocode_process_with_agent_trace(
    config: WrapperConfig,
    repo_path: Path,
    task: str,
    *,
    max_steps: int,
    task_file: Path | None = None,
    agent_trace_path: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    if agent_trace_path is None:
        return _run_autocode_process(
            config,
            repo_path,
            task,
            max_steps=max_steps,
            task_file=task_file,
        )

    if agent_trace_path is not None:
        agent_trace_path.parent.mkdir(parents=True, exist_ok=True)
    previous_trace_path = os.environ.get("AUTO_CODE_AGENT_TRACE_PATH")
    os.environ["AUTO_CODE_AGENT_TRACE_PATH"] = str(agent_trace_path)
    try:
        return _run_autocode_process(
            config,
            repo_path,
            task,
            max_steps=max_steps,
            task_file=task_file,
        )
    finally:
        if previous_trace_path is None:
            os.environ.pop("AUTO_CODE_AGENT_TRACE_PATH", None)
        else:
            os.environ["AUTO_CODE_AGENT_TRACE_PATH"] = previous_trace_path


def _run_autocode_process(
    config: WrapperConfig,
    repo_path: Path,
    task: str,
    *,
    max_steps: int,
    task_file: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        _build_autocode_command_with_steps(
            config,
            repo_path,
            task,
            max_steps=max_steps,
            task_file=task_file,
        ),
        cwd=repo_path,
        env=os.environ.copy(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def _attempt_log_from_outcome(
    outcome: AttemptOutcome,
    *,
    semantic_gate_status: str,
    semantic_inspection_observability: dict[str, Any],
    layout_closure_observability_status: str,
    api_matrix_observability_status: str,
    round_trip_contract_observability_status: str,
    structured_retry_target_gate_observability: dict[str, int],
    structured_retry_target: dict[str, Any] | None,
) -> dict[str, Any]:
    model_transport_error = _is_model_transport_failure(outcome)
    recovery_request_transport_error = _has_recovery_request_transport_failure(
        outcome
    )
    transport_only_error = _is_model_transport_only_failure(outcome)
    reporting_meta = _build_patch_reporting_meta(outcome)
    return {
        "attempt": outcome.attempt,
        "max_steps": outcome.max_steps,
        "stdout_path": str(outcome.stdout_path),
        "stderr_path": str(outcome.stderr_path),
        "agent_trace_path": str(outcome.agent_trace_path),
        "task_path": str(outcome.task_path),
        "returncode": outcome.process.returncode,
        "pre_attempt_workspace_dirty_files": outcome.pre_attempt_workspace_dirty_files,
        "session_path": str(outcome.session_summary.session_path) if outcome.session_summary.session_path else None,
        "source_session_path": str(outcome.source_session_path) if outcome.source_session_path else None,
        "task_status": outcome.session_summary.task_status,
        "final_verdict_status": outcome.session_summary.final_verdict_status,
        "final_summary_present": bool(outcome.session_summary.final_summary),
        "patch_present": bool(outcome.patch_text.strip()),
        "patch_error": outcome.patch_error,
        "patch_changed_files": outcome.patch_changed_files,
        "patch_write_evidence_files": outcome.patch_write_evidence_files,
        "patch_acceptance_errors": outcome.patch_acceptance_errors,
        "patch_acceptance_diagnostics": outcome.patch_acceptance_diagnostics,
        "patch_acceptance_shadow_warnings": outcome.patch_acceptance_shadow_warnings,
        "patch_acceptance_shadow_diagnostics": outcome.patch_acceptance_shadow_diagnostics,
        "pre_submit_verification_results": outcome.pre_submit_verification_results,
        "agent_diagnostics": outcome.agent_diagnostics,
        "patch_usable": _is_usable_patch(outcome),
        "diagnostic_flags": outcome.diagnostic_flags,
        "model_transport_error": model_transport_error,
        "recovery_request_transport_error": recovery_request_transport_error,
        "transport_only_error": transport_only_error,
        "semantic_attempt": not transport_only_error,
        "attempt_kind": "transport_only" if transport_only_error else "semantic",
        "semantic_gate_status": semantic_gate_status,
        "semantic_inspection_observability": semantic_inspection_observability,
        "structured_retry_target_gate_observability": (
            structured_retry_target_gate_observability
        ),
        "layout_closure_observability_status": layout_closure_observability_status,
        "api_matrix_observability_status": api_matrix_observability_status,
        "round_trip_contract_observability_status": (
            round_trip_contract_observability_status
        ),
        "structured_retry_target": structured_retry_target,
        **reporting_meta,
    }


def _build_structured_retry_target_consumption_meta(
    attempts: list[AttemptOutcome],
    *,
    latest_outcome: AttemptOutcome,
) -> dict[str, Any]:
    target_attempts = [
        outcome.attempt
        for outcome in attempts
        if _build_structured_retry_target(outcome) is not None
    ]
    consumed_attempts = [
        attempt
        for attempt in target_attempts
        if attempt < latest_outcome.attempt
    ]
    unconsumed_attempts = [
        attempt
        for attempt in target_attempts
        if attempt >= latest_outcome.attempt
    ]
    latest_target_attempt = target_attempts[-1] if target_attempts else None
    return {
        "structured_retry_target_attempts": target_attempts,
        "structured_retry_target_consumed_attempts": consumed_attempts,
        "structured_retry_target_unconsumed_attempts": unconsumed_attempts,
        "latest_structured_retry_target_consumed": (
            latest_target_attempt < latest_outcome.attempt
            if latest_target_attempt is not None
            else None
        ),
    }


def _max_model_transport_retries(config: WrapperConfig) -> int:
    return min(2, max(1, config.max_attempts // 2))


def _is_model_transport_failure(outcome: AttemptOutcome) -> bool:
    return (
        _session_has_model_transport_error(outcome.session_summary)
        or _has_model_transport_error(outcome.process.stdout, outcome.process.stderr)
    )


def _is_model_transport_only_failure(outcome: AttemptOutcome) -> bool:
    recovery_request_transport_failure = _has_recovery_request_transport_failure(outcome)
    return (
        _is_model_transport_failure(outcome)
        and not outcome.patch_text.strip()
        and outcome.patch_error is None
        and not outcome.patch_changed_files
        and not outcome.patch_write_evidence_files
        and (
            recovery_request_transport_failure
            or _has_only_transport_noise_agent_diagnostics(outcome.agent_diagnostics)
        )
        and not outcome.session_summary.final_summary
        and not outcome.session_summary.changed_files
        and (
            recovery_request_transport_failure
            or not _has_attempt_repository_evidence(outcome)
        )
    )


def _has_recovery_request_transport_failure(outcome: AttemptOutcome) -> bool:
    if not _is_model_transport_failure(outcome):
        return False
    if any(
        diagnostic.get("kind") == "recovery_request_transport_failure"
        for diagnostic in outcome.agent_diagnostics
    ):
        return True
    return _latest_recovery_gate_diagnostic(
        outcome.agent_diagnostics,
        raw_events=outcome.session_summary.raw_events or [],
    ) is not None


def _build_recovery_request_transport_diagnostic(
    *,
    stdout: str,
    stderr: str,
    session_summary: Any,
    agent_trace_path: Path,
    agent_diagnostics: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if (
        not _session_has_model_transport_error(session_summary)
        and not _has_model_transport_error(stdout, stderr)
    ):
        return None

    trace_context, trace_had_explicit_context = (
        _read_recovery_request_transport_context_from_trace(
        agent_trace_path
        )
    )
    if trace_context is not None:
        return _recovery_request_transport_diagnostic_from_context(
            trace_context,
            source="agent_trace",
        )
    if trace_had_explicit_context:
        return None

    gate_diagnostic = _latest_recovery_gate_diagnostic(
        agent_diagnostics,
        raw_events=getattr(session_summary, "raw_events", None) or [],
    )
    if gate_diagnostic is None:
        return None
    return _recovery_request_transport_diagnostic_from_context(
        {
            "gate": _recovery_gate_name(gate_diagnostic),
            "diagnosticKind": gate_diagnostic.get("kind"),
            "action": gate_diagnostic.get("action"),
            "trigger": gate_diagnostic.get("trigger"),
            "blockedTool": gate_diagnostic.get("blockedTool"),
        },
        source="session_diagnostics",
    )


def _read_recovery_request_transport_context_from_trace(
    agent_trace_path: Path,
) -> tuple[dict[str, Any] | None, bool]:
    if not agent_trace_path.exists():
        return None, False
    latest_context: dict[str, Any] | None = None
    latest_context_was_explicit = False
    try:
        lines = agent_trace_path.read_text(
            encoding="utf-8",
            errors="replace",
        ).splitlines()
    except OSError:
        return None, False
    for line in lines:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue
        kind = str(event.get("kind") or "").strip()
        if kind == "model_request":
            latest_context_was_explicit = "recoveryRequestAfterGate" in event
            context = event.get("recoveryRequestAfterGate")
            latest_context = (
                context if isinstance(context, dict) else None
            )
            continue
        if kind == "model_complete_error" and latest_context is not None:
            return latest_context, True
        if kind == "model_complete_error" and latest_context_was_explicit:
            return None, True
        if kind == "model_response":
            latest_context = None
            latest_context_was_explicit = False
    return None, False


def _latest_recovery_gate_diagnostic(
    agent_diagnostics: list[dict[str, Any]],
    *,
    raw_events: list[dict[str, Any]],
) -> dict[str, Any] | None:
    for event in reversed(raw_events):
        if not isinstance(event, dict):
            continue
        diagnostics = list(_coerce_dict_list(event.get("diagnostics")))
        content = event.get("content")
        if isinstance(content, str):
            diagnostics.extend(_extract_agent_diagnostics_from_text(content))
        if not diagnostics:
            continue
        for diagnostic in reversed(diagnostics):
            if _is_recovery_gate_diagnostic(diagnostic):
                return _normalize_agent_diagnostic(diagnostic)
        return None

    for diagnostic in reversed(agent_diagnostics):
        if _is_recovery_gate_diagnostic(diagnostic):
            return diagnostic
    return None


def _is_recovery_gate_diagnostic(diagnostic: dict[str, Any]) -> bool:
    return diagnostic.get("kind") in {
        "final_without_write_tool_evidence",
        "post_inspection_edit_decision_gate",
    }


def _recovery_gate_name(diagnostic: dict[str, Any]) -> str:
    kind = diagnostic.get("kind")
    if kind == "final_without_write_tool_evidence":
        return "final_write_evidence"
    if kind == "post_inspection_edit_decision_gate":
        return "post_inspection_edit_decision"
    return ""


def _recovery_request_transport_diagnostic_from_context(
    context: dict[str, Any],
    *,
    source: str,
) -> dict[str, Any]:
    return _normalize_agent_diagnostic({
        "kind": "recovery_request_transport_failure",
        "source": source,
        "gate": str(context.get("gate") or "").strip(),
        "diagnosticKind": str(context.get("diagnosticKind") or "").strip(),
        "action": str(context.get("action") or "").strip(),
        "trigger": str(context.get("trigger") or "").strip(),
        "blockedTool": str(context.get("blockedTool") or "").strip(),
    })


def _has_only_transport_noise_agent_diagnostics(
    diagnostics: list[dict[str, Any]] | None,
) -> bool:
    if not diagnostics:
        return True
    return all(_is_transport_noise_only_diagnostic(diagnostic) for diagnostic in diagnostics)


def _is_transport_noise_only_diagnostic(diagnostic: dict[str, Any]) -> bool:
    kind = str(diagnostic.get("kind") or "").strip()
    if kind == "layout_semantic_closure_gap":
        return (
            str(diagnostic.get("observed_status") or "").strip() == "no_layout_read_evidence"
            and not _coerce_string_list(diagnostic.get("read_file_paths"))
            and not _coerce_string_list(diagnostic.get("distinct_read_targets"))
            and not _coerce_dict_list(diagnostic.get("python_symbol_reads"))
            and not bool(diagnostic.get("cross_target_read_observed"))
        )
    if kind == "multi_entry_api_closure_gap":
        return (
            str(diagnostic.get("observed_status") or "").strip() == "no_multi_form_read_evidence"
            and not _coerce_string_list(diagnostic.get("distinct_read_targets"))
            and not _coerce_dict_list(diagnostic.get("matched_multi_entry_form_targets"))
            and not _coerce_string_list(diagnostic.get("multi_entry_form_tags"))
            and not bool(diagnostic.get("multi_form_read_observed"))
        )
    if kind == "round_trip_contract_observability_gap":
        return (
            str(diagnostic.get("observed_status") or "").strip() == "no_symbol_read_evidence"
            and not _coerce_string_list(diagnostic.get("observed_symbols"))
        )
    return False


def _session_has_model_transport_error(session_summary: Any) -> bool:
    raw_task_run = getattr(session_summary, "raw_task_run", None)
    if not isinstance(raw_task_run, dict):
        return False
    failure_telemetry = raw_task_run.get("failureTelemetry")
    if not isinstance(failure_telemetry, dict):
        return False
    return (
        failure_telemetry.get("model_transport_error") is True
        or failure_telemetry.get("modelTransportError") is True
    )


def _has_attempt_repository_evidence(outcome: AttemptOutcome) -> bool:
    raw_events = outcome.session_summary.raw_events or []
    if _iter_pre_edit_read_entries(raw_events):
        return True
    return _has_successful_repository_tool_event(raw_events)


def _has_successful_repository_tool_event(raw_events: list[dict[str, Any]]) -> bool:
    repository_context_tools = {
        "grep",
        "list_files",
        "read_file",
        "repo_dependency_path",
        "repo_neighbors",
        "repo_overview",
        "repo_projects",
        "shell",
    }
    for event in raw_events:
        if not isinstance(event, dict):
            continue
        if str(event.get("role") or "").strip() != "tool":
            continue
        if not _event_tool_result_succeeded(event):
            continue
        tool_call = event.get("toolCall")
        if not isinstance(tool_call, dict):
            continue
        tool_name = str(tool_call.get("toolName") or "").strip()
        if tool_name not in repository_context_tools:
            continue
        body = _extract_tool_result_body_text(str(event.get("content") or ""))
        if body.strip():
            return True
    return False


_PATCH_ACCEPTANCE_SHADOW_WARNING_PREFIXES = (
    "layout_semantic_closure_gap:",
    "multi_entry_api_closure_gap:",
    "shape_matrix_local_sibling_incomplete:",
)


def _is_patch_acceptance_shadow_warning(error: str) -> bool:
    return error.startswith(_PATCH_ACCEPTANCE_SHADOW_WARNING_PREFIXES)


def _split_patch_acceptance_hard_and_shadow(
    errors: list[str],
) -> tuple[list[str], list[str]]:
    hard_errors: list[str] = []
    shadow_warnings: list[str] = []
    for error in errors:
        if _is_patch_acceptance_shadow_warning(error):
            shadow_warnings.append(error)
        else:
            hard_errors.append(error)
    return _dedupe_strings(hard_errors), _dedupe_strings(shadow_warnings)


def _build_patch_reporting_meta(outcome: AttemptOutcome) -> dict[str, Any]:
    patch_candidate_status = _classify_patch_candidate_status(outcome)
    local_verification_status = _classify_local_verification_status(
        outcome.pre_submit_verification_results,
        patch_acceptance_errors=outcome.patch_acceptance_errors,
    )
    hard_gate_count = len(outcome.patch_acceptance_errors)
    shadow_warning_count = len(outcome.patch_acceptance_shadow_warnings)
    patch_acceptance_hard_passed = (
        bool(outcome.patch_text.strip())
        and not outcome.patch_error
        and hard_gate_count == 0
    )
    return {
        "patch_candidate_status": patch_candidate_status,
        "local_verification_status": local_verification_status,
        "pre_submit_status": local_verification_status,
        "pre_submit_passed": _pre_submit_verification_passed(
            outcome.pre_submit_verification_results,
        ),
        "patch_acceptance_hard_passed": patch_acceptance_hard_passed,
        "patch_acceptance_shadow_only": (
            patch_acceptance_hard_passed
            and shadow_warning_count > 0
        ),
        "hard_gate_count": hard_gate_count,
        "shadow_warning_count": shadow_warning_count,
        "shadow_gate_count": shadow_warning_count,
        "diagnostic_shell_before_diff_count": (
            _count_diagnostic_shell_before_diff(outcome.session_summary)
        ),
        "verification_shell_blocked_before_diff_count": (
            _collect_structured_retry_target_gate_observability(
                outcome.session_summary
            ).get("verification_before_diff", 0)
        ),
        "semantic_confidence": _classify_semantic_confidence(
            patch_candidate_status=patch_candidate_status,
            local_verification_status=local_verification_status,
            patch_acceptance_errors=outcome.patch_acceptance_errors,
            pre_submit_verification_results=outcome.pre_submit_verification_results,
        ),
        "official_status": None,
    }


def _classify_patch_candidate_status(outcome: AttemptOutcome) -> str:
    if outcome.patch_error:
        return "export_error"
    if not outcome.patch_text.strip():
        return "missing"
    if _is_usable_patch(outcome):
        return "accepted"
    return "rejected"


def _classify_local_verification_status(
    pre_submit_verification_results: list[dict[str, Any]],
    *,
    patch_acceptance_errors: list[str],
) -> str:
    if not pre_submit_verification_results:
        return "not_run"

    failed_results = [
        result
        for result in pre_submit_verification_results
        if result.get("returncode", 1) != 0
    ]
    if not failed_results:
        return "passed"

    if _has_semantic_failure_patch_acceptance_error(patch_acceptance_errors):
        return "failed"

    if all(result.get("failure_kind") == "environment" for result in failed_results):
        return "environment_blocked"
    return "failed"


def _pre_submit_verification_passed(
    pre_submit_verification_results: list[dict[str, Any]],
) -> bool:
    return bool(pre_submit_verification_results) and all(
        result.get("returncode", 1) == 0
        for result in pre_submit_verification_results
    )


def _should_enforce_semantic_closure_patch_gate(
    *,
    semantic_gate_status: str,
    pre_submit_verification_results: list[dict[str, Any]],
) -> bool:
    if semantic_gate_status == "unavailable":
        return False
    if _pre_submit_verification_passed(pre_submit_verification_results):
        return False
    return True


def _build_shape_matrix_local_sibling_incomplete_error(
    agent_diagnostics: list[dict[str, Any]],
    *,
    raw_events: list[dict[str, Any]] | None = None,
) -> str | None:
    event_error, observed_event_diagnostic = (
        _build_shape_matrix_local_sibling_incomplete_error_from_events(raw_events or [])
    )
    if observed_event_diagnostic:
        return event_error

    for diagnostic in agent_diagnostics:
        if diagnostic.get("kind") != "evidence_shape_matrix_gate":
            continue
        missing = _coerce_string_list(diagnostic.get("missingLocalSiblingSymbols"))
        if not missing:
            continue
        changed = _coerce_string_list(diagnostic.get("changedLocalSiblingSymbols"))
        return _format_shape_matrix_local_sibling_incomplete_error(
            changed=changed,
            missing=missing,
        )
    return None


def _build_shape_matrix_local_sibling_incomplete_error_from_events(
    raw_events: list[dict[str, Any]],
) -> tuple[str | None, bool]:
    pending: list[dict[str, list[str]]] = []
    observed_diagnostic = False

    for event in raw_events:
        if not isinstance(event, dict):
            continue
        for diagnostic in _iter_shape_matrix_local_sibling_gate_diagnostics(event):
            missing = _coerce_string_list(diagnostic.get("missingLocalSiblingSymbols"))
            if not missing:
                continue
            observed_diagnostic = True
            pending.append({
                "changed": _coerce_string_list(
                    diagnostic.get("changedLocalSiblingSymbols")
                ),
                "missing": missing,
            })

        if not pending:
            continue
        wanted_symbols = _dedupe_strings([
            symbol
            for diagnostic in pending
            for symbol in diagnostic["missing"]
        ])
        changed_symbols = _collect_python_symbols_changed_by_event(
            event,
            wanted_symbols=wanted_symbols,
        )
        if not changed_symbols:
            continue
        changed_symbol_set = set(changed_symbols)
        next_pending: list[dict[str, list[str]]] = []
        for diagnostic in pending:
            remaining_missing = [
                symbol
                for symbol in diagnostic["missing"]
                if symbol not in changed_symbol_set
            ]
            if remaining_missing:
                next_pending.append({
                    "changed": diagnostic["changed"],
                    "missing": remaining_missing,
                })
        pending = next_pending

    if not pending:
        return None, observed_diagnostic
    first_pending = pending[0]
    return (
        _format_shape_matrix_local_sibling_incomplete_error(
            changed=first_pending["changed"],
            missing=first_pending["missing"],
        ),
        observed_diagnostic,
    )


def _iter_shape_matrix_local_sibling_gate_diagnostics(
    event: dict[str, Any],
) -> list[dict[str, Any]]:
    diagnostics: list[dict[str, Any]] = []
    event_diagnostics = event.get("diagnostics")
    if isinstance(event_diagnostics, list):
        for diagnostic in event_diagnostics:
            if isinstance(diagnostic, dict):
                diagnostics.append(_normalize_agent_diagnostic(diagnostic))

    content = event.get("content")
    if isinstance(content, str) and "DIAGNOSTIC_JSON:" in content:
        diagnostics.extend(_extract_agent_diagnostics_from_text(content))

    return [
        diagnostic
        for diagnostic in diagnostics
        if diagnostic.get("kind") == "evidence_shape_matrix_gate"
        and _coerce_string_list(diagnostic.get("missingLocalSiblingSymbols"))
    ]


def _collect_python_symbols_changed_by_event(
    event: dict[str, Any],
    *,
    wanted_symbols: list[str],
) -> list[str]:
    if not wanted_symbols or not _event_tool_result_succeeded(event):
        return []
    change_ledger_entry = event.get("changeLedgerEntry")
    if not isinstance(change_ledger_entry, dict):
        return []

    changed_symbols: list[str] = []
    for change in _coerce_dict_list(change_ledger_entry.get("fileChanges")):
        path = str(change.get("path") or "").strip().replace("\\", "/")
        if path and not path.endswith(".py"):
            continue
        before_content = change.get("beforeContent")
        after_content = change.get("afterContent")
        if not isinstance(before_content, str) or not isinstance(after_content, str):
            continue
        if before_content == after_content:
            continue
        for symbol in wanted_symbols:
            if symbol in changed_symbols:
                continue
            if _python_symbol_source_changed(
                before_content,
                after_content,
                symbol,
            ):
                changed_symbols.append(symbol)
    return changed_symbols


def _python_symbol_source_changed(
    before_content: str,
    after_content: str,
    symbol: str,
) -> bool:
    before_segments = _extract_python_symbol_source_segments(before_content, symbol)
    after_segments = _extract_python_symbol_source_segments(after_content, symbol)
    if not before_segments and not after_segments:
        return False
    return before_segments != after_segments


def _extract_python_symbol_source_segments(source: str, symbol: str) -> list[str]:
    target_name = symbol.rsplit(".", 1)[-1].strip()
    if not target_name:
        return []
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return []

    segments: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if node.name != target_name:
            continue
        segment = ast.get_source_segment(source, node)
        if segment is None and hasattr(node, "end_lineno"):
            lines = source.splitlines()
            segment = "\n".join(lines[node.lineno - 1:node.end_lineno])
        if segment:
            segments.append(_normalize_python_source_segment(segment))
    return segments


def _normalize_python_source_segment(segment: str) -> str:
    return segment.replace("\r\n", "\n").replace("\r", "\n").strip()


def _format_shape_matrix_local_sibling_incomplete_error(
    *,
    changed: list[str],
    missing: list[str],
) -> str:
    return (
        "shape_matrix_local_sibling_incomplete: "
        f"changed={', '.join(changed)}; missing={', '.join(missing)}"
    )


def _classify_semantic_confidence(
    *,
    patch_candidate_status: str,
    local_verification_status: str,
    patch_acceptance_errors: list[str],
    pre_submit_verification_results: list[dict[str, Any]],
) -> str:
    if patch_candidate_status == "accepted" and local_verification_status == "passed":
        return "locally_supported"

    if patch_candidate_status not in {"accepted", "rejected"}:
        return "unknown"

    if _has_semantic_failure_patch_acceptance_error(patch_acceptance_errors):
        return "known_failed"

    if (
        local_verification_status == "failed"
        and any(
            result.get("returncode", 1) != 0
            and result.get("failure_kind") != "environment"
            for result in pre_submit_verification_results
        )
    ):
        return "known_failed"

    return "unknown"


def _has_semantic_failure_patch_acceptance_error(errors: list[str]) -> bool:
    semantic_prefixes = (
        "pre_submit_verification_failed:",
        "oracle_rule_verification_failed:",
        "pre_submit_fail_to_pass_failed:",
        "pre_submit_pass_to_pass_regressed:",
    )
    return any(error.startswith(semantic_prefixes) for error in errors)


def _has_model_transport_error(stdout: str, stderr: str) -> bool:
    return any(
        _MODEL_TRANSPORT_ERROR_PATTERN.search(line)
        for line in _iter_model_transport_error_candidate_lines(stdout=stdout, stderr=stderr)
    )


def _has_network_error(stdout: str, stderr: str) -> bool:
    return any(
        _NETWORK_ERROR_PATTERN.search(line)
        for line in _iter_model_transport_error_candidate_lines(stdout=stdout, stderr=stderr)
    )


def _collect_provider_transport_flags(stdout: str, stderr: str) -> list[str]:
    flags: list[str] = []
    for line in _iter_model_transport_error_candidate_lines(stdout=stdout, stderr=stderr):
        diagnostic = _extract_provider_transport_diagnostic(line)
        if diagnostic is not None:
            flags.extend(_classify_provider_transport_diagnostic(diagnostic))
        flags.extend(_classify_provider_transport_line(line))
    return _dedupe_strings(flags)


def _extract_provider_transport_diagnostic(line: str) -> dict[str, Any] | None:
    match = _PROVIDER_TRANSPORT_DIAGNOSTIC_PATTERN.search(line)
    if not match:
        return None
    try:
        payload = json.loads(match.group(1))
    except json.JSONDecodeError:
        return None
    return payload if isinstance(payload, dict) else None


def _classify_provider_transport_diagnostic(diagnostic: dict[str, Any]) -> list[str]:
    flags: list[str] = []
    status = diagnostic.get("httpStatus")
    if isinstance(status, int) and 500 <= status <= 599:
        flags.append("provider_http_5xx")
    provider_error = diagnostic.get("providerError")
    if isinstance(provider_error, dict) and provider_error:
        flags.append("provider_upstream_api_error")
    if "emptyContentAttemptIndex" in diagnostic:
        flags.append("provider_empty_content")
    provider_error_text = _provider_error_text(provider_error)
    if _PROVIDER_TIMEOUT_PATTERN.search(provider_error_text):
        flags.append("provider_timeout")
    if _PROVIDER_FETCH_ERROR_PATTERN.search(provider_error_text):
        flags.append("provider_fetch_error")
    return flags


def _provider_error_text(provider_error: Any) -> str:
    if not isinstance(provider_error, dict):
        return ""
    return " ".join(
        str(provider_error.get(name) or "")
        for name in ("message", "type", "code")
    )


def _classify_provider_transport_line(line: str) -> list[str]:
    flags: list[str] = []
    if _PROVIDER_EMPTY_CONTENT_PATTERN.search(line):
        flags.append("provider_empty_content")
    if _PROVIDER_HTTP_5XX_PATTERN.search(line):
        flags.append("provider_http_5xx")
    if _PROVIDER_UPSTREAM_API_ERROR_PATTERN.search(line):
        flags.append("provider_upstream_api_error")
    if _PROVIDER_TIMEOUT_PATTERN.search(line):
        flags.append("provider_timeout")
    if _PROVIDER_FETCH_ERROR_PATTERN.search(line):
        flags.append("provider_fetch_error")
    return flags


def _iter_model_transport_error_candidate_lines(
    *,
    stdout: str,
    stderr: str,
) -> list[str]:
    lines: list[str] = []
    lines.extend(stderr.splitlines())
    for line in stdout.splitlines():
        stripped = line.strip()
        if (
            stripped.startswith("[task]")
            or stripped.startswith("failed |")
            or stripped.startswith("Task failed")
        ):
            lines.append(line)
    return lines


def _find_latest_non_transport_attempt(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    for attempt in reversed(attempts):
        if not _is_model_transport_only_failure(attempt):
            return attempt
    return None


def _find_latest_useful_attempt(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    for attempt in reversed(attempts):
        if _is_retry_feedback_useful_attempt(attempt):
            return attempt
    return None


def _find_latest_patch_acceptance_failure(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    for attempt in reversed(attempts):
        if attempt.patch_acceptance_errors:
            return attempt
    return None


def _find_latest_structured_retry_target_outcome(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    for attempt in reversed(attempts):
        if _build_structured_retry_target(attempt) is not None:
            return attempt
    return None


def _is_retry_feedback_useful_attempt(outcome: AttemptOutcome) -> bool:
    if _is_model_transport_only_failure(outcome):
        return False
    return bool(
        outcome.patch_text.strip()
        or outcome.agent_diagnostics
        or outcome.session_summary.final_summary
        or outcome.session_summary.changed_files
        or _has_attempt_repository_evidence(outcome)
    )


def _is_no_new_patch_feedback_attempt(outcome: AttemptOutcome) -> bool:
    return (
        not outcome.patch_text.strip()
        and not outcome.patch_acceptance_errors
        and _is_retry_feedback_useful_attempt(outcome)
    )


def _select_retry_feedback_outcome(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome:
    latest = attempts[-1]
    previous = attempts[:-1]
    if _is_model_transport_only_failure(latest):
        if previous:
            carried = _select_retry_feedback_outcome(previous)
            if _is_retry_feedback_useful_attempt(carried):
                return carried
        return latest
    if _is_no_new_patch_feedback_attempt(latest):
        return _find_latest_patch_acceptance_failure(previous) or latest
    return latest


def _build_retry_feedback_for_attempts(attempts: list[AttemptOutcome]) -> str:
    if not attempts:
        return ""
    latest = attempts[-1]
    feedback_outcome = _select_retry_feedback_outcome(attempts)
    lines: list[str] = []
    if _is_model_transport_failure(latest):
        lines.extend(_format_model_transport_retry_feedback(
            latest=latest,
            carried=feedback_outcome if feedback_outcome is not latest else None,
        ))
    elif feedback_outcome is not latest:
        lines.append(
            "The latest attempt produced no new patch acceptance evidence; preserving "
            f"wrapper rejection feedback from attempt {feedback_outcome.attempt}."
        )
    feedback = _build_retry_feedback(feedback_outcome)
    if feedback:
        lines.append(feedback)
    lines.extend(_format_retry_read_context_for_attempts(
        attempts=attempts,
        latest=latest,
        feedback_outcome=feedback_outcome,
    ))
    return "\n".join(line for line in lines if line.strip())


def _build_structured_retry_target(
    outcome: AttemptOutcome | None,
) -> dict[str, Any] | None:
    if outcome is None:
        return None

    constraints: list[dict[str, Any]] = []

    for detail in _collect_docstring_live_code_boundary_details(
        outcome.patch_acceptance_errors,
    ):
        file_path = str(detail.get("file") or "").strip()
        class_scope = str(detail.get("class_scope") or "").strip()
        kwargs = _coerce_string_list(detail.get("kwargs"))
        categories = _coerce_string_list(detail.get("categories"))
        disallowed_actions = [
            "broad_python_rewrite",
            "neighboring_definition_rewrite",
            "write_inside_docstring_block",
            "write_inside_example_block",
        ]
        if class_scope:
            disallowed_actions.append("insert_constructor_inside_docstring")
        repair_target: dict[str, Any] = {
            "kind": "docstring_live_code_boundary",
            "path": file_path,
            "class_scope": class_scope,
            "kwargs": kwargs,
            "non_live_categories": categories,
            "changed_lines": detail.get("changed_lines"),
        }
        if class_scope:
            repair_target["function"] = class_scope
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "docstring_boundary_live_code_repair",
            "focus_files": _dedupe_strings([file_path, *outcome.patch_changed_files]),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": disallowed_actions,
            "repair_target": repair_target,
            "acceptance_invariants": [
                "keep the class or function docstring/example text unchanged unless the task explicitly requires documentation edits",
                "do not place live implementation statements inside docstring or Example:: blocks",
                (
                    "if adding constructor/API support, place the live __init__ edit after the closing docstring delimiter "
                    "so the real signature/body accepts the claimed kwargs"
                ),
            ],
            "must_do_first": [
                "reread_exact_python_symbol_body",
                "restore_docstring_region_from_head_if_needed",
                "apply_live_edit_after_docstring_boundary",
            ],
            "must_not_do": disallowed_actions,
            "only_after_diff_exists": [
                "inspect_git_diff_name_only",
                "run_verification",
                "emit_final_summary",
            ],
        })

    semantic_verification_constraint = _build_semantic_verification_failure_constraint(
        outcome
    )
    if semantic_verification_constraint is not None:
        _append_retry_constraint_unique(constraints, semantic_verification_constraint)

    duplicated_details = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("duplicated_live_implementation_block:")
    ]
    for detail in duplicated_details:
        parsed = _parse_duplicated_live_block_detail(detail)
        file_path = str(parsed.get("file") or "").strip()
        targets = _coerce_string_list(parsed.get("targets"))
        stale_context_start = _coerce_int(parsed.get("stale_context_start"))
        added_new_start = _coerce_int(parsed.get("added_new_start"))
        block_width = max(
            1,
            _coerce_int(parsed.get("block_length")) or len(targets),
        )
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "in_place_live_block_repair",
            "focus_files": _dedupe_strings([
                file_path,
                *outcome.patch_changed_files,
            ]),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "full_function_rewrite",
                "neighboring_definition_rewrite",
                "stack_new_block_before_stale_block",
            ],
            "repair_target": {
                "kind": "duplicated_live_implementation_block",
                "file": file_path,
                "function": str(parsed.get("function") or "").strip(),
                "name": str(parsed.get("name") or "").strip(),
                "targets": targets,
                "added_new_start": added_new_start,
                "added_new_end": (
                    added_new_start + block_width - 1 if added_new_start else None
                ),
                "stale_context_start": stale_context_start,
                "stale_context_end": (
                    stale_context_start + block_width - 1 if stale_context_start else None
                ),
            },
            "acceptance_invariants": [
                "restore the stale live block from HEAD before applying the replacement",
                "replace the stale live block in place instead of stacking another block above it",
                "keep the edit inside the current function body",
            ],
            "must_do_first": [
                "reread_exact_stale_new_line_range",
                "restore_stale_block_from_head",
                "replace_stale_block_in_place",
            ],
            "must_not_do": [
                "full_function_rewrite",
                "neighboring_definition_rewrite",
                "stack_new_block_before_stale_block",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        })

    stale_assignment_details = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("stale_assignment_override:")
    ]
    if stale_assignment_details:
        parsed_details = [
            _parse_key_value_detail(detail)
            for detail in stale_assignment_details
        ]
        focus_files = _dedupe_strings([
            str(parsed.get("file") or "").strip()
            for parsed in parsed_details
        ] + outcome.patch_changed_files)
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "remove_stale_assignment_override",
            "focus_files": focus_files,
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "stack_new_assignment_before_stale_assignment",
                "full_function_rewrite",
                "neighboring_definition_rewrite",
            ],
            "repair_target": {
                "kind": "stale_assignment_override",
                "details": parsed_details,
            },
            "acceptance_invariants": [
                "do not leave a later stale assignment overriding the newly added assignment",
                "inspect the content diff for the changed scope before verification",
            ],
            "must_do_first": [
                "inspect_git_diff_function_context",
                "replace_or_remove_stale_assignment_in_place",
            ],
            "must_not_do": [
                "stack_new_assignment_before_stale_assignment",
                "full_function_rewrite",
                "neighboring_definition_rewrite",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        })

    missing_import_details = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("missing_internal_import_symbol:")
    ]
    if missing_import_details:
        parsed_details = [
            _parse_key_value_detail(detail)
            for detail in missing_import_details
        ]
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "repair_missing_internal_import_symbol",
            "focus_files": _dedupe_strings(outcome.patch_changed_files),
            "preferred_tools": [
                "read_file",
                "grep",
                "replace_range",
            ],
            "disallowed_actions": [
                "invent_internal_import_symbol",
                "reuse_same_import_without_reading_target_module",
            ],
            "repair_target": {
                "kind": "missing_internal_import_symbol",
                "details": parsed_details,
            },
            "acceptance_invariants": [
                "new imports from repository modules must use symbols actually exported by the target module",
                "read or search the target module before adding a replacement import",
            ],
            "must_do_first": [
                "read_import_target_module",
                "search_real_helper_symbol",
                "repair_import_or_call_site",
            ],
            "must_not_do": [
                "invent_internal_import_symbol",
                "reuse_same_import_without_reading_target_module",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        })

    removed_decorator_details = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("removed_python_decorator:")
    ]
    if removed_decorator_details:
        parsed_details = [
            _parse_key_value_detail(detail)
            for detail in removed_decorator_details
        ]
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "restore_python_decorator_contract",
            "focus_files": _dedupe_strings(outcome.patch_changed_files),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "remove_existing_decorator_from_unchanged_definition",
                "neighboring_definition_rewrite",
            ],
            "repair_target": {
                "kind": "removed_python_decorator",
                "details": parsed_details,
            },
            "acceptance_invariants": [
                "preserve decorators on existing Python definitions unless the task explicitly changes the decorator contract",
                "inspect the content diff before verification to confirm decorators and headers remain intact",
            ],
            "must_do_first": [
                "reread_decorated_definition",
                "restore_removed_decorator",
                "inspect_git_diff_function_context",
            ],
            "must_not_do": [
                "remove_existing_decorator_from_unchanged_definition",
                "neighboring_definition_rewrite",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        })

    diff_inspection_errors = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("missing_diff_content_inspection_after_edit_recovery:")
    ]
    if diff_inspection_errors:
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "inspect_content_diff_after_edit_recovery",
            "focus_files": _dedupe_strings(outcome.patch_changed_files),
            "preferred_tools": [
                "shell",
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "git_diff_name_only_as_only_diff_check",
                "verification_before_content_diff_inspection",
                "final_without_content_diff_inspection",
            ],
            "repair_target": {
                "kind": "missing_diff_content_inspection_after_edit_recovery",
                "changed_files": _dedupe_strings([
                    item
                    for detail in diff_inspection_errors
                    for item in _split_error_values(detail)
                ]),
            },
            "acceptance_invariants": [
                "after edit/apply recovery, inspect git diff content for every changed file",
                "git diff --name-only alone is not enough after recovery from an apply mismatch",
            ],
            "must_do_first": [
                "inspect_git_diff_function_context",
                "verify_diff_preserves_decorators_and_stale_lines",
            ],
            "must_not_do": [
                "git_diff_name_only_as_only_diff_check",
                "verification_before_content_diff_inspection",
                "final_without_content_diff_inspection",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        })

    removed_definitions = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("removed_python_definitions:")
    ]
    moved_definitions = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("moved_python_definitions:")
    ]
    missing_definitions = [
        error.split(":", 1)[1].strip()
        for error in outcome.patch_acceptance_errors
        if error.startswith("missing_python_definitions:")
    ]
    if removed_definitions or moved_definitions or missing_definitions:
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "restore_definition_boundaries",
            "focus_files": _dedupe_strings(outcome.patch_changed_files),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "full_function_rewrite",
                "neighboring_definition_rewrite",
                "definition_delete",
                "definition_move_across_boundary",
            ],
            "repair_target": {
                "kind": "python_definition_boundary",
                "files": _dedupe_strings(outcome.patch_changed_files),
                "preserve_definitions": _dedupe_strings([
                    *removed_definitions,
                    *missing_definitions,
                ]),
                "moved_definitions": _dedupe_strings(moved_definitions),
                "missing_definitions": _dedupe_strings(missing_definitions),
            },
            "acceptance_invariants": [
                "restore missing or moved definitions at their original qualified boundary before further behavioral edits",
                "do not broaden to a full-function or neighboring-definition rewrite",
                "keep the next diff focused on the already changed implementation files",
            ],
            "must_do_first": [
                "reread_original_definition_boundary",
                "restore_missing_or_moved_definitions",
            ],
            "must_not_do": [
                "full_function_rewrite",
                "neighboring_definition_rewrite",
                "definition_delete",
                "definition_move_across_boundary",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        })

    for error in outcome.patch_acceptance_errors:
        constraint = _build_python_boundary_constraint_from_patch_error(
            error=error,
            changed_files=outcome.patch_changed_files,
        )
        if constraint is not None:
            _append_retry_constraint_unique(constraints, constraint)

    for python_edit_safety_diagnostic in (
        diagnostic
        for diagnostic in outcome.agent_diagnostics
        if diagnostic.get("kind") == "python_edit_safety_violation"
    ):
        _append_retry_constraint_unique(
            constraints,
            _build_python_boundary_constraint_from_diagnostic(
                diagnostic=python_edit_safety_diagnostic,
                changed_files=outcome.patch_changed_files,
            ),
        )

    for final_before_tools_diagnostic in (
        diagnostic
        for diagnostic in outcome.agent_diagnostics
        if diagnostic.get("kind") == "final_before_tool_results_protocol_error"
    ):
        payload_sequence = _summarize_protocol_diagnostic_excerpt(
            str(final_before_tools_diagnostic.get("raw_excerpt") or "")
        )
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "tool_then_wait_protocol_repair",
            "focus_files": [],
            "preferred_tools": [],
            "disallowed_actions": [
                "final_with_tool_payload",
                "adjacent_json_payloads",
            ],
            "repair_target": {
                "kind": "protocol_turn_order",
                "payload_sequence": payload_sequence,
            },
            "acceptance_invariants": [
                "request tool calls and wait for their results before sending any final or summary payload",
                "emit exactly one JSON object per response",
            ],
            "must_do_first": [
                "emit_tool_only_turn",
                "wait_for_tool_results",
            ],
            "must_not_do": [
                "final_with_tool_payload",
                "adjacent_json_payloads",
            ],
            "only_after_diff_exists": [],
        })

    final_summary = str(outcome.session_summary.final_summary or "").strip()
    provenance_errors = [
        error
        for error in outcome.patch_acceptance_errors
        if error.startswith("patch_without_write_tool_provenance:")
    ]
    if provenance_errors:
        changed_files: list[str] = []
        write_evidence_files: list[str] = []
        for error in provenance_errors:
            detail = error.split(":", 1)[1].strip()
            changed_text, evidence_text = _split_patch_provenance_error_detail(detail)
            changed_files.extend(_split_error_values(changed_text))
            if evidence_text and evidence_text != "<none>":
                write_evidence_files.extend(_split_error_values(evidence_text))
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "force_patch_write_tool_provenance",
            "focus_files": _dedupe_strings([
                *outcome.patch_changed_files,
                *changed_files,
            ]),
            "preferred_tools": [
                "replace_range",
                "apply_patch",
                "write_file",
            ],
            "disallowed_actions": [
                "reuse_existing_workspace_diff",
                "verification_before_edit",
                "final_without_write_tool",
            ],
            "repair_target": {
                "kind": "patch_write_tool_provenance_missing",
                "changed_files": _dedupe_strings(changed_files),
                "write_evidence_files": _dedupe_strings(write_evidence_files),
            },
            "acceptance_invariants": [
                "exported source diffs must be created by write tools in this same session",
                "confirm git diff --name-only only after the write tool succeeds",
            ],
            "must_do_first": [
                "create_minimal_write_tool_diff",
                "inspect_git_diff_name_only",
            ],
            "must_not_do": [
                "reuse_existing_workspace_diff",
                "verification_before_edit",
                "final_without_write_tool",
            ],
            "only_after_diff_exists": [
                "run_available_narrow_check",
                "emit_final_summary",
            ],
        })

    no_write_diagnostic = next((
        diagnostic
        for diagnostic in outcome.agent_diagnostics
        if diagnostic.get("kind") in {
            "shell_write_intent_without_effect",
            "edit_apply_without_effect",
        }
    ), None)
    if (
        not outcome.patch_text.strip()
        and (
            _looks_like_no_write_evidence_summary(final_summary)
            or no_write_diagnostic is not None
        )
    ):
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "force_minimal_write_evidence",
            "focus_files": _dedupe_strings([
                *outcome.patch_changed_files,
                *outcome.session_summary.changed_files,
            ]),
            "preferred_tools": [
                "replace_range",
                "apply_patch",
                "write_file",
            ],
            "disallowed_actions": [
                "read_only_loop",
                "verification_before_edit",
                "final_without_write_tool",
            ],
            "repair_target": {
                "kind": "write_tool_evidence_missing",
                "task_status": outcome.session_summary.task_status,
                "final_verdict_status": outcome.session_summary.final_verdict_status,
                "changed_files": _dedupe_strings(outcome.session_summary.changed_files),
                "final_summary": final_summary,
                "diagnostic_kind": str(
                    no_write_diagnostic.get("kind") or ""
                ).strip() if no_write_diagnostic is not None else "",
                "command_excerpt": str(
                    no_write_diagnostic.get("command_excerpt") or ""
                ).strip() if no_write_diagnostic is not None else "",
            },
            "acceptance_invariants": [
                "produce a minimal repository diff with a write tool before further verification or finalization",
                "confirm git diff --name-only after the first edit",
            ],
            "must_do_first": [
                "create_minimal_write_tool_diff",
                "inspect_git_diff_name_only",
            ],
            "must_not_do": [
                "read_only_loop",
                "verification_before_edit",
                "final_without_write_tool",
            ],
            "only_after_diff_exists": [
                "run_available_narrow_check",
                "emit_final_summary",
            ],
        })

    verification_environment_diagnostic = next((
        diagnostic
        for diagnostic in outcome.agent_diagnostics
        if diagnostic.get("kind") == "verification_environment_failure"
    ), None)
    if verification_environment_diagnostic is None:
        verification_environment_result = next((
            result
            for result in outcome.pre_submit_verification_results
            if result.get("failure_kind") == "environment"
        ), None)
        if verification_environment_result is not None:
            failure_summary = verification_environment_result.get("failure_summary")
            verification_environment_diagnostic = {
                "environment_failure_kind": str(
                    verification_environment_result.get("environment_failure_kind") or ""
                ).strip(),
                "missing_module": "",
                "command_excerpt": str(verification_environment_result.get("command") or "").strip(),
                "failure_excerpt": (
                    str((failure_summary or {}).get("output_excerpt") or "").strip()
                    if isinstance(failure_summary, dict)
                    else ""
                ),
            }
    if verification_environment_diagnostic is not None:
        _append_retry_constraint_unique(constraints, {
            "retry_mode": "verification_environment_guard",
            "focus_files": _dedupe_strings([
                *outcome.patch_changed_files,
                *outcome.session_summary.changed_files,
            ]),
            "preferred_tools": [
                "replace_range",
                "apply_patch",
                "write_file",
            ],
            "disallowed_actions": [
                "repeat_environment_blocked_command",
                "unavailable_verification_before_edit",
            ],
            "repair_target": {
                "kind": "verification_environment_failure",
                "environment_failure_kind": str(
                    verification_environment_diagnostic.get("environment_failure_kind") or ""
                ).strip(),
                "missing_module": str(
                    verification_environment_diagnostic.get("missing_module") or ""
                ).strip(),
                "command_excerpt": str(
                    verification_environment_diagnostic.get("command_excerpt") or ""
                ).strip(),
                "failure_excerpt": str(
                    verification_environment_diagnostic.get("failure_excerpt") or ""
                ).strip(),
            },
            "acceptance_invariants": [
                "do not rerun the same unavailable verification command before producing a source diff",
                "after the source diff exists, run only an available narrow check or report the blocker",
            ],
            "must_do_first": [
                "produce_source_diff_before_verification",
            ],
            "must_not_do": [
                "repeat_environment_blocked_command",
                "unavailable_verification_before_edit",
            ],
            "only_after_diff_exists": [
                "run_available_narrow_check",
                "report_environment_blocker",
            ],
        })

    if not constraints:
        return None

    return _build_structured_retry_target_from_constraints(constraints)


def _build_structured_retry_target_for_attempts(
    attempts: list[AttemptOutcome],
) -> dict[str, Any] | None:
    if not attempts:
        return None

    constraints: list[dict[str, Any]] = []
    semantic_outcome = _find_strongest_semantic_structured_retry_target_outcome(
        attempts
    )
    latest_outcome = _find_latest_structured_retry_target_outcome(attempts)
    selected_outcomes = _dedupe_attempt_outcomes([
        semantic_outcome,
        latest_outcome,
        _select_retry_feedback_outcome(attempts),
    ])
    for outcome in selected_outcomes:
        target = _build_structured_retry_target(outcome)
        if target is None:
            continue
        for constraint in _structured_retry_target_constraints(target):
            _append_retry_constraint_unique(constraints, constraint)

    if not constraints:
        return None
    return _build_structured_retry_target_from_constraints(constraints)


def _find_latest_semantic_structured_retry_target_outcome(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    for attempt in reversed(attempts):
        if _build_semantic_verification_failure_constraint(attempt) is not None:
            return attempt
    return None


def _find_strongest_semantic_structured_retry_target_outcome(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    best_outcome: AttemptOutcome | None = None
    best_score: tuple[int, int] | None = None
    for attempt in attempts:
        constraint = _build_semantic_verification_failure_constraint(attempt)
        if constraint is None:
            continue
        score = (
            _semantic_retry_constraint_strength(constraint),
            attempt.attempt,
        )
        if best_score is None or score > best_score:
            best_outcome = attempt
            best_score = score
    return best_outcome


def _select_structured_retry_target_outcome_for_attempts(
    attempts: list[AttemptOutcome],
) -> AttemptOutcome | None:
    return (
        _find_strongest_semantic_structured_retry_target_outcome(attempts)
        or _find_latest_structured_retry_target_outcome(attempts)
    )


def _dedupe_attempt_outcomes(
    outcomes: list[AttemptOutcome | None],
) -> list[AttemptOutcome]:
    seen: set[int] = set()
    result: list[AttemptOutcome] = []
    for outcome in outcomes:
        if outcome is None:
            continue
        key = id(outcome)
        if key in seen:
            continue
        seen.add(key)
        result.append(outcome)
    return result


def _structured_retry_target_constraints(
    target: dict[str, Any],
) -> list[dict[str, Any]]:
    constraints: list[dict[str, Any]] = []
    primary = target.get("primary_repair_target")
    if isinstance(primary, dict):
        constraints.append(primary)
    secondary = target.get("secondary_constraints")
    if isinstance(secondary, list):
        constraints.extend(
            constraint for constraint in secondary if isinstance(constraint, dict)
        )
    return constraints


def _build_semantic_verification_failure_constraint(
    outcome: AttemptOutcome,
) -> dict[str, Any] | None:
    semantic_errors = [
        error
        for error in outcome.patch_acceptance_errors
        if _is_semantic_verification_patch_acceptance_error(error)
    ]
    semantic_results = _collect_semantic_verification_failure_results(outcome)
    if not semantic_errors and not semantic_results:
        return None

    parsed_errors = [
        _parse_semantic_verification_patch_acceptance_error(error)
        for error in semantic_errors
    ]
    commands = _dedupe_strings([
        str(parsed.get("command") or "").strip()
        for parsed in parsed_errors
        if str(parsed.get("command") or "").strip()
    ] + [
        str(result.get("command") or "").strip()
        for result in semantic_results
        if str(result.get("command") or "").strip()
    ])
    failed_tests = _dedupe_strings([
        item
        for parsed in parsed_errors
        for item in _coerce_string_list(parsed.get("failed_tests"))
    ] + [
        item
        for result in semantic_results
        for item in _semantic_verification_result_failed_tests(result)
    ] + [
        item
        for command in commands
        for item in _extract_pytest_targets_from_command(command)
    ])
    exception_types = _dedupe_strings([
        item
        for parsed in parsed_errors
        for item in _coerce_string_list(parsed.get("exception_types"))
    ] + [
        item
        for result in semantic_results
        for item in _semantic_verification_result_exception_types(result)
    ])
    assertion_excerpt = _first_nonempty_string([
        str(parsed.get("assertion_excerpt") or "").strip()
        for parsed in parsed_errors
    ] + [
        _semantic_verification_result_summary_text(result, "assertion_excerpt")
        for result in semantic_results
    ])
    output_excerpt = _first_nonempty_string([
        str(parsed.get("stdout_tail") or "").strip()
        for parsed in parsed_errors
    ] + [
        str(parsed.get("stderr_tail") or "").strip()
        for parsed in parsed_errors
    ] + [
        _semantic_verification_result_summary_text(result, "output_excerpt")
        for result in semantic_results
    ])
    implementation_context_reads = _collect_semantic_retry_context_reads(outcome)
    failure_line_references = _collect_semantic_failure_line_references(
        parsed_errors=parsed_errors,
        semantic_results=semantic_results,
    )
    previous_patch_hunks = _summarize_retry_patch_hunks(outcome)
    verifier_test_patch_context = _compact_multiline_excerpt(
        outcome.verifier_test_patch_context,
        max_chars=4000,
    )
    semantic_contract_hints = _infer_semantic_contract_hints(
        assertion_excerpt=assertion_excerpt,
        output_excerpt=output_excerpt,
        verifier_test_patch_context=verifier_test_patch_context,
        previous_patch_hunks=previous_patch_hunks,
    )
    primary_context_read = next((
        entry for entry in implementation_context_reads if entry.get("symbol")
    ), implementation_context_reads[0] if implementation_context_reads else None)

    repair_target: dict[str, Any] = {
        "kind": _semantic_verification_failure_kind(
            semantic_errors=semantic_errors,
            semantic_results=semantic_results,
        ),
        "commands": commands,
        "failed_tests": failed_tests,
        "exception_types": exception_types,
        "assertion_excerpt": _compact_excerpt(assertion_excerpt, max_chars=600),
        "output_excerpt": _compact_excerpt(output_excerpt, max_chars=1200),
        "previous_changed_files": _dedupe_strings(outcome.patch_changed_files),
        "previous_patch_shape": _summarize_retry_patch_shape(outcome),
        "previous_patch_hunks": previous_patch_hunks,
        "failure_line_references": failure_line_references,
        "verifier_test_patch_context": verifier_test_patch_context,
        "implementation_context_reads": implementation_context_reads,
    }
    if semantic_contract_hints:
        repair_target["semantic_contract_hints"] = semantic_contract_hints
    if primary_context_read is not None:
        repair_target["file"] = str(primary_context_read.get("path") or "").strip()
        repair_target["function"] = str(primary_context_read.get("symbol") or "").strip()

    implementation_context_files = [
        str(entry.get("path") or "").strip()
        for entry in implementation_context_reads
        if str(entry.get("path") or "").strip()
    ]
    focus_files = _dedupe_strings([
        *outcome.patch_changed_files,
        *implementation_context_files,
        *[
            failed_test.split("::", 1)[0].replace("\\", "/")
            for failed_test in failed_tests
            if failed_test.split("::", 1)[0].strip()
        ],
    ])
    must_do_first = [
        (
            "reread_exact_python_symbol_body"
            if any(entry.get("symbol") for entry in implementation_context_reads)
            else "reread_changed_implementation_context"
        ),
        "repair_semantic_failure_before_verification",
        "create_minimal_write_tool_diff",
        "inspect_git_diff_name_only",
    ]
    return {
        "retry_mode": "semantic_verification_failure_repair",
        "focus_files": focus_files,
        "preferred_tools": [
            "read_file",
            "replace_range",
            "apply_patch",
            "write_file",
        ],
        "disallowed_actions": [
            "reuse_previous_patch_without_semantic_change",
            "reuse_same_patch_shape",
            "drop_official_failure_context",
            "verification_before_edit",
            "final_without_write_tool",
        ],
        "repair_target": repair_target,
        "acceptance_invariants": [
            "preserve the official verification failure target until a new source diff addresses it",
            "use the carried failure tests, exception summary, previous patch shape, and read symbol body to choose the next edit",
            "the previous patch already produced a diff but did not satisfy the failing assertion",
            "do not replace this semantic target with transport recovery or python safety recovery alone",
        ],
        "must_do_first": must_do_first,
        "must_not_do": [
            "reuse_previous_patch_without_semantic_change",
            "reuse_same_patch_shape",
            "drop_official_failure_context",
            "verification_before_edit",
            "final_without_write_tool",
        ],
        "only_after_diff_exists": [
            "run_available_narrow_check",
            "emit_final_summary",
        ],
    }


def _infer_semantic_contract_hints(
    *,
    assertion_excerpt: str,
    output_excerpt: str,
    verifier_test_patch_context: str,
    previous_patch_hunks: list[dict[str, Any]],
) -> list[str]:
    combined_failure_text = f"{assertion_excerpt}\n{output_excerpt}".lower()
    test_context = verifier_test_patch_context
    test_context_lower = test_context.lower()
    previous_patch_text = "\n".join(
        str(hunk.get("excerpt") or "")
        for hunk in previous_patch_hunks
        if isinstance(hunk, dict)
    ).lower()
    hints: list[str] = []

    result_indices = {
        int(match.group(1))
        for match in re.finditer(r"\bresult\s*\[\s*(\d+)\s*\]", test_context)
    }
    expected_indices = {
        int(match.group(1))
        for match in re.finditer(
            r"\b(?:expected|expect|inp|input|inputs|wanted|want)\s*\[\s*(\d+)\s*\]",
            test_context,
        )
    }
    has_component_assertion = (
        len(result_indices) >= 2
        and (
            "assert_array_equal" in test_context
            or "assert_equal" in test_context
            or "assert " in test_context_lower
        )
    )
    has_shape_or_value_mismatch = any(
        marker in combined_failure_text
        for marker in (
            "shapes",
            "shape mismatch",
            "arrays are not equal",
            "items are not equal",
            "not equal",
        )
    )
    if has_component_assertion and has_shape_or_value_mismatch:
        if expected_indices:
            hints.append(
                "Verifier assertions compare aggregate result[i] entries against "
                "expected/input[i] entries; preserve the component-wise output "
                "shape and value for every asserted index instead of only matching "
                "the aggregate container shape."
            )
        else:
            hints.append(
                "Verifier assertions inspect multiple aggregate result[i] entries; "
                "preserve each component independently instead of replacing the "
                "whole result with one uniform placeholder."
            )

    if (
        hints
        and re.search(r"\b(?:zeros|empty|full)\s*\(\s*\(\s*0\b", previous_patch_text)
    ):
        hints.append(
            "The previous patch used an all-empty array placeholder; avoid erasing "
            "non-empty sibling components unless the verifier explicitly expects "
            "that component to be empty."
        )

    return _dedupe_strings(hints)


def _semantic_retry_constraint_strength(constraint: dict[str, Any]) -> int:
    repair_target = constraint.get("repair_target")
    if not isinstance(repair_target, dict):
        return 0
    score = 0
    previous_changed_files = _coerce_string_list(
        repair_target.get("previous_changed_files")
    )
    if previous_changed_files:
        score += 8
    previous_patch_shape = repair_target.get("previous_patch_shape")
    if isinstance(previous_patch_shape, dict):
        if _coerce_int(previous_patch_shape.get("hunk_count")):
            score += 6
        if (
            _coerce_int(previous_patch_shape.get("added_lines"))
            or _coerce_int(previous_patch_shape.get("removed_lines"))
        ):
            score += 4
    context_reads = repair_target.get("implementation_context_reads")
    if isinstance(context_reads, list) and context_reads:
        score += 3
    previous_patch_hunks = repair_target.get("previous_patch_hunks")
    if isinstance(previous_patch_hunks, list) and previous_patch_hunks:
        score += 3
    if str(repair_target.get("verifier_test_patch_context") or "").strip():
        score += 3
    failure_line_references = repair_target.get("failure_line_references")
    if isinstance(failure_line_references, list) and failure_line_references:
        score += 2
    if str(repair_target.get("assertion_excerpt") or "").strip():
        score += 2
    if _coerce_string_list(repair_target.get("failed_tests")):
        score += 2
    if _coerce_string_list(repair_target.get("exception_types")):
        score += 1
    return score


def _is_semantic_verification_patch_acceptance_error(error: str) -> bool:
    return error.startswith((
        "pre_submit_verification_failed:",
        "oracle_rule_verification_failed:",
        "pre_submit_fail_to_pass_failed:",
        "pre_submit_pass_to_pass_regressed:",
    ))


def _parse_semantic_verification_patch_acceptance_error(
    error: str,
) -> dict[str, Any]:
    kind, _separator, detail = error.partition(":")
    parts = [part.strip() for part in detail.strip().split(" | ") if part.strip()]
    parsed: dict[str, Any] = {"kind": kind.strip(), "command": parts[0] if parts else ""}
    parsed.update(_parse_pre_submit_detail_parts(parts[1:]))
    return parsed


def _collect_semantic_verification_failure_results(
    outcome: AttemptOutcome,
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    for result in outcome.pre_submit_verification_results:
        if not isinstance(result, dict):
            continue
        if result.get("returncode") == 0:
            continue
        if result.get("failure_kind") == "environment":
            continue
        results.append(result)
    return results


def _semantic_verification_result_failed_tests(result: dict[str, Any]) -> list[str]:
    failure_summary = result.get("failure_summary")
    if isinstance(failure_summary, dict):
        return _coerce_string_list(failure_summary.get("failed_tests"))
    return []


def _semantic_verification_result_exception_types(result: dict[str, Any]) -> list[str]:
    failure_summary = result.get("failure_summary")
    if isinstance(failure_summary, dict):
        return _coerce_string_list(failure_summary.get("exception_types"))
    return []


def _semantic_verification_result_summary_text(
    result: dict[str, Any],
    key: str,
) -> str:
    failure_summary = result.get("failure_summary")
    if not isinstance(failure_summary, dict):
        return ""
    return str(failure_summary.get(key) or "").strip()


def _semantic_verification_failure_kind(
    *,
    semantic_errors: list[str],
    semantic_results: list[dict[str, Any]],
) -> str:
    for kind in (
        "pre_submit_fail_to_pass_failed",
        "pre_submit_pass_to_pass_regressed",
        "pre_submit_verification_failed",
        "oracle_rule_verification_failed",
    ):
        if any(error.startswith(f"{kind}:") for error in semantic_errors):
            return kind
    if semantic_results:
        return "pre_submit_verification_failed"
    return "semantic_verification_failed"


def _extract_pytest_targets_from_command(command: str) -> list[str]:
    normalized_command = command.replace("\\", "/")
    regex_targets = [
        match.group("target").strip("'\"")
        for match in re.finditer(
            r"(?P<target>(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+\.py(?:::[A-Za-z_][A-Za-z0-9_]*)+)",
            normalized_command,
        )
    ]
    if regex_targets:
        return _dedupe_strings(regex_targets)

    try:
        tokens = shlex.split(command)
    except ValueError:
        tokens = command.split()
    targets: list[str] = []
    for token in tokens:
        normalized = token.strip().strip("'\"").replace("\\", "/")
        if not normalized or normalized.startswith("-"):
            continue
        if any(marker in normalized for marker in (" ", ";", "|", "&", "(", ")")):
            continue
        if ".py::" in normalized or normalized.startswith("tests/"):
            targets.append(normalized)
    return _dedupe_strings(targets)


def _collect_semantic_retry_context_reads(
    outcome: AttemptOutcome,
) -> list[dict[str, Any]]:
    raw_events = outcome.session_summary.raw_events or []
    read_entries = _iter_pre_edit_read_entries(raw_events)
    changed_files = set(outcome.patch_changed_files)
    context_reads: list[dict[str, Any]] = []
    for entry in read_entries:
        path = str(entry.get("path") or "").strip().replace("\\", "/")
        if not path or _is_test_related_path(path):
            continue
        if changed_files and path not in changed_files:
            continue
        body = _truncate_retry_read_context_body(
            str(entry.get("body") or ""),
            max_chars=2200,
        )
        if not body:
            continue
        context_reads.append({
            "path": path,
            "symbol": str(entry.get("symbol") or "").strip(),
            "target": str(entry.get("target") or "").strip(),
            "body_excerpt": body,
        })
    return context_reads[-4:]


def _summarize_retry_patch_shape(outcome: AttemptOutcome) -> dict[str, Any]:
    hunks = _parse_patch_hunks(
        outcome.patch_text,
        changed_files=outcome.patch_changed_files,
    )
    added_lines = 0
    removed_lines = 0
    changed_ranges: list[dict[str, Any]] = []
    for hunk in hunks:
        for line in hunk.lines:
            if line.kind == "+":
                added_lines += 1
            elif line.kind == "-":
                removed_lines += 1
        changed_ranges.append({
            "file": hunk.file,
            "old_start": hunk.old_start,
            "new_start": hunk.new_start,
            "changed_lines": sum(1 for line in hunk.lines if line.kind in {"+", "-"}),
        })
    return {
        "files": _dedupe_strings(outcome.patch_changed_files),
        "hunk_count": len(hunks),
        "added_lines": added_lines,
        "removed_lines": removed_lines,
        "changed_ranges": changed_ranges[:8],
    }


def _summarize_retry_patch_hunks(outcome: AttemptOutcome) -> list[dict[str, Any]]:
    hunks = _parse_patch_hunks(
        outcome.patch_text,
        changed_files=outcome.patch_changed_files,
    )
    summaries: list[dict[str, Any]] = []
    for hunk in hunks[:6]:
        excerpt = "\n".join(
            f"{line.kind}{line.text}"
            for line in hunk.lines[:40]
        )
        summaries.append({
            "file": hunk.file,
            "old_start": hunk.old_start,
            "new_start": hunk.new_start,
            "excerpt": _compact_multiline_excerpt(excerpt, max_chars=1600),
        })
    return summaries


def _collect_semantic_failure_line_references(
    *,
    parsed_errors: list[dict[str, Any]],
    semantic_results: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    texts: list[str] = []
    for parsed in parsed_errors:
        for key in (
            "assertion_excerpt",
            "stdout_tail",
            "stderr_tail",
            "error",
        ):
            value = str(parsed.get(key) or "").strip()
            if value:
                texts.append(value)
    for result in semantic_results:
        failure_summary = result.get("failure_summary")
        if isinstance(failure_summary, dict):
            for key in ("assertion_excerpt", "output_excerpt"):
                value = str(failure_summary.get(key) or "").strip()
                if value:
                    texts.append(value)
        stdout_excerpt = _read_pre_submit_output_excerpt(
            result.get("stdout_path"),
            max_lines=40,
        )
        stderr_excerpt = _read_pre_submit_output_excerpt(
            result.get("stderr_path"),
            max_lines=40,
        )
        if stdout_excerpt:
            texts.append(stdout_excerpt)
        if stderr_excerpt:
            texts.append(stderr_excerpt)

    references: list[dict[str, Any]] = []
    seen: set[tuple[str, int, str]] = set()
    pattern = re.compile(
        r"(?P<path>(?:[A-Za-z]:)?[^\s|]+?\.py):(?P<line>\d+):\s*(?P<text>[^\n\r|]+)"
    )
    for text in texts:
        for match in pattern.finditer(text.replace("\\", "/")):
            path = match.group("path").strip()
            line = int(match.group("line"))
            message = match.group("text").strip()
            key = (path, line, message)
            if key in seen:
                continue
            seen.add(key)
            references.append({
                "path": path,
                "line": line,
                "text": message,
            })
    return references[:8]


def _first_nonempty_string(values: list[str]) -> str:
    for value in values:
        text = str(value or "").strip()
        if text:
            return text
    return ""


def _build_structured_retry_target_from_constraints(
    constraints: list[dict[str, Any]],
) -> dict[str, Any]:
    primary_repair_target = constraints[0]
    secondary_constraints = constraints[1:]
    all_retry_modes = [
        str(constraint.get("retry_mode") or "").strip()
        for constraint in constraints
        if str(constraint.get("retry_mode") or "").strip()
    ]
    must_do_first = _collect_retry_constraint_action_list(
        constraints,
        "must_do_first",
    )
    must_not_do = _collect_retry_constraint_action_list(
        constraints,
        "must_not_do",
    )
    only_after_diff_exists = _collect_retry_constraint_action_list(
        constraints,
        "only_after_diff_exists",
    )

    return {
        "schema_version": 2,
        "primary_repair_target": primary_repair_target,
        "secondary_constraints": secondary_constraints,
        "all_retry_modes": _dedupe_strings(all_retry_modes),
        "must_do_first": must_do_first,
        "must_not_do": must_not_do,
        "only_after_diff_exists": only_after_diff_exists,
        "retry_mode": primary_repair_target.get("retry_mode"),
        "repair_target": primary_repair_target.get("repair_target"),
        "focus_files": primary_repair_target.get("focus_files"),
        "preferred_tools": primary_repair_target.get("preferred_tools"),
        "disallowed_actions": primary_repair_target.get("disallowed_actions"),
        "acceptance_invariants": primary_repair_target.get("acceptance_invariants"),
    }


def _append_retry_constraint_unique(
    constraints: list[dict[str, Any]],
    constraint: dict[str, Any],
) -> None:
    retry_mode = str(constraint.get("retry_mode") or "").strip()
    if not retry_mode:
        return
    candidate_key = json.dumps(
        {
            "retry_mode": retry_mode,
            "repair_target": constraint.get("repair_target"),
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    if any(
        json.dumps(
            {
                "retry_mode": str(existing.get("retry_mode") or "").strip(),
                "repair_target": existing.get("repair_target"),
            },
            sort_keys=True,
            ensure_ascii=False,
        ) == candidate_key
        for existing in constraints
    ):
        return
    constraints.append(constraint)


def _collect_retry_constraint_action_list(
    constraints: list[dict[str, Any]],
    key: str,
) -> list[str]:
    actions: list[str] = []
    for constraint in constraints:
        actions.extend(_coerce_string_list(constraint.get(key)))
    return _dedupe_strings(actions)


def _build_python_boundary_constraint_from_diagnostic(
    *,
    diagnostic: dict[str, Any],
    changed_files: list[str],
) -> dict[str, Any]:
    path = str(diagnostic.get("path") or "").strip()
    reason = str(diagnostic.get("reason") or "").strip()
    start_line = _coerce_int(diagnostic.get("startLine"))
    end_line = _coerce_int(diagnostic.get("endLine"))
    disallowed_actions = [
        "broad_python_rewrite",
        "neighboring_definition_rewrite",
    ]
    if reason == "unsafe_existing_python_full_write":
        disallowed_actions.append("write_file_overwrite_python_implementation")
    return {
        "retry_mode": "python_boundary_safe_local_edit",
        "focus_files": _dedupe_strings([path, *changed_files]),
        "preferred_tools": [
            "read_file",
            "replace_range",
        ],
        "disallowed_actions": disallowed_actions,
        "repair_target": {
            "kind": "python_edit_safety_violation",
            "path": path,
            "reason": reason,
            "startLine": start_line,
            "endLine": end_line,
            "message": str(diagnostic.get("message") or "").strip(),
        },
        "acceptance_invariants": [
            "keep the edit inside the intended existing Python symbol body",
            "preserve surrounding indentation, control-flow scaffolding, and neighboring definitions",
            "prefer a local replace_range edit over a broad rewrite",
        ],
        "must_do_first": [
            "reread_exact_python_symbol_body",
            "apply_body_local_edit",
        ],
        "must_not_do": disallowed_actions,
        "only_after_diff_exists": [
            "run_verification",
            "emit_final_summary",
        ],
    }


def _build_python_boundary_constraint_from_patch_error(
    *,
    error: str,
    changed_files: list[str],
) -> dict[str, Any] | None:
    if error.startswith("python_syntax_error:"):
        detail = error.split(":", 1)[1].strip()
        path = _extract_python_syntax_error_file(error)
        line_match = re.match(r"[^:]+:(\d+):", detail)
        line_number = int(line_match.group(1)) if line_match else None
        return {
            "retry_mode": "python_boundary_safe_local_edit",
            "focus_files": _dedupe_strings([path, *changed_files]),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "broad_python_rewrite",
                "neighboring_definition_rewrite",
            ],
            "repair_target": {
                "kind": "python_syntax_error",
                "path": path,
                "line": line_number,
                "detail": detail,
            },
            "acceptance_invariants": [
                "repair the syntax without changing the intended behavior",
                "keep the edit inside the intended existing Python symbol body",
            ],
            "must_do_first": [
                "inspect_reported_syntax_line",
                "reread_exact_python_symbol_body",
            ],
            "must_not_do": [
                "broad_python_rewrite",
                "neighboring_definition_rewrite",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        }
    if error.startswith("unsafe_implementation_boundary_hunk:"):
        detail = error.split(":", 1)[1].strip()
        parsed = _parse_key_value_detail(detail)
        file_path = str(parsed.get("file") or "").strip()
        return {
            "retry_mode": "python_boundary_safe_local_edit",
            "focus_files": _dedupe_strings([file_path, *changed_files]),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "broad_python_rewrite",
                "neighboring_definition_rewrite",
            ],
            "repair_target": {
                "kind": "unsafe_implementation_boundary_hunk",
                "path": file_path,
                "old_start": _coerce_int(parsed.get("old_start")),
                "new_start": _coerce_int(parsed.get("new_start")),
                "detail": detail,
            },
            "acceptance_invariants": [
                "replace only the smallest local block inside the existing Python symbol",
                "keep docstrings, definition headers, and neighboring definitions intact",
            ],
            "must_do_first": [
                "reread_exact_python_symbol_body",
                "shrink_edit_range_inside_existing_body",
            ],
            "must_not_do": [
                "broad_python_rewrite",
                "neighboring_definition_rewrite",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        }
    if error.startswith("removed_local_assignment_with_later_use:"):
        detail = error.split(":", 1)[1].strip()
        parsed = _parse_key_value_detail(detail)
        file_path = str(parsed.get("file") or "").strip()
        return {
            "retry_mode": "python_boundary_safe_local_edit",
            "focus_files": _dedupe_strings([file_path, *changed_files]),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "broad_python_rewrite",
                "delete_local_setup_assignment",
            ],
            "repair_target": {
                "kind": "removed_local_assignment_with_later_use",
                "path": file_path,
                "function": str(parsed.get("function") or "").strip(),
                "name": str(parsed.get("name") or "").strip(),
                "detail": detail,
            },
            "acceptance_invariants": [
                "preserve required local setup assignments when later code still uses them",
                "edit the smallest downstream branch or return logic instead",
            ],
            "must_do_first": [
                "reread_exact_python_symbol_body",
                "preserve_local_setup_assignments",
            ],
            "must_not_do": [
                "broad_python_rewrite",
                "delete_local_setup_assignment",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        }
    if error.startswith("rewrote_local_assignment_cluster:"):
        detail = error.split(":", 1)[1].strip()
        parsed = _parse_key_value_detail(detail)
        file_path = str(parsed.get("file") or "").strip()
        return {
            "retry_mode": "python_boundary_safe_local_edit",
            "focus_files": _dedupe_strings([file_path, *changed_files]),
            "preferred_tools": [
                "read_file",
                "replace_range",
            ],
            "disallowed_actions": [
                "broad_python_rewrite",
                "replace_local_setup_cluster",
            ],
            "repair_target": {
                "kind": "rewrote_local_assignment_cluster",
                "path": file_path,
                "function": str(parsed.get("function") or "").strip(),
                "detail": detail,
            },
            "acceptance_invariants": [
                "keep local setup-assignment clusters in place when later logic depends on them",
                "narrow the change to the smallest downstream branch or return logic",
            ],
            "must_do_first": [
                "reread_exact_python_symbol_body",
                "preserve_local_setup_cluster",
            ],
            "must_not_do": [
                "broad_python_rewrite",
                "replace_local_setup_cluster",
            ],
            "only_after_diff_exists": [
                "run_verification",
                "emit_final_summary",
            ],
        }
    return None


def _build_retry_reason_for_attempts(attempts: list[AttemptOutcome]) -> str:
    latest = attempts[-1]
    if _is_model_transport_only_failure(latest):
        carried = _select_retry_feedback_outcome(attempts)
        summary = _summarize_model_transport_error(latest.process.stdout, latest.process.stderr)
        if carried is not latest:
            return (
                "Previous attempt failed before producing new model/tool evidence due to"
                f" a model transport error ({summary}); reset the workspace and reran while"
                f" preserving retry context from attempt {carried.attempt}."
            )
        return (
            "Previous attempt failed before producing model/tool evidence due to"
            f" a model transport error ({summary}); reset the workspace and retried"
            " without treating it as a semantic patch failure."
        )
    carried = _select_retry_feedback_outcome(attempts)
    if carried is not latest:
        return (
            "Previous attempt produced no new patch acceptance evidence; reset the"
            f" workspace and reran while preserving wrapper rejection context from"
            f" attempt {carried.attempt}."
        )
    return _build_retry_reason(
        stdout=latest.process.stdout,
        stderr=latest.process.stderr,
        session_summary=latest.session_summary,
        patch_text=latest.patch_text,
        patch_acceptance_errors=latest.patch_acceptance_errors,
        agent_diagnostics=latest.agent_diagnostics,
    )


def _format_model_transport_retry_feedback(
    *,
    latest: AttemptOutcome,
    carried: AttemptOutcome | None,
) -> list[str]:
    summary = _summarize_model_transport_error(latest.process.stdout, latest.process.stderr)
    lines = [
        "The previous attempt failed before producing a new usable patch because the model request hit a transport error.",
        f"Model transport error: {summary}.",
        (
            "Treat this as infrastructure noise, not as evidence that the semantic patch plan "
            "or required-file invariant changed."
        ),
    ]
    if carried is not None:
        lines.append(
            f"Continue from the latest useful attempt context (attempt {carried.attempt}); do not discard its diagnostics."
        )
    lines.extend(_format_retry_read_context_for_attempt(
        latest,
        intro="Materialized repository context already read before the model transport failure:",
    ))
    lines.append(
        "Next attempt invariant: retry the work without restarting broad exploration; preserve any prior "
        "batch/patch diagnostics and proceed toward non-empty diffs in the required files."
    )
    return lines


def _format_retry_read_context_for_attempts(
    *,
    attempts: list[AttemptOutcome],
    latest: AttemptOutcome,
    feedback_outcome: AttemptOutcome,
) -> list[str]:
    if _is_model_transport_failure(latest):
        primary = feedback_outcome if feedback_outcome is not latest else latest
        return _format_retry_read_context_for_attempt(
            primary,
            intro="Materialized repository context already read before the model transport failure:",
        )

    latest_useful = _find_latest_useful_attempt(attempts)
    if latest_useful is None:
        return []

    intro = (
        "Materialized repository context already read before the previous attempt ended:"
        if latest_useful is latest
        else (
            "Materialized repository context already read before the latest useful "
            f"attempt (attempt {latest_useful.attempt}) ended:"
        )
    )
    return _format_retry_read_context_for_attempt(
        latest_useful,
        intro=intro,
    )


def _format_retry_read_context_for_attempt(
    outcome: AttemptOutcome,
    *,
    intro: str,
    max_entries: int = 3,
    max_body_chars: int = 1600,
) -> list[str]:
    raw_events = outcome.session_summary.raw_events or []
    if not raw_events:
        return []
    read_entries = _iter_pre_edit_read_entries(raw_events)
    if not read_entries:
        return []

    lines = [intro]
    for entry in _select_retry_read_context_entries(
        read_entries,
        max_entries=max_entries,
    ):
        target = str(entry.get("target") or "").strip()
        body = _truncate_retry_read_context_body(
            str(entry.get("body") or ""),
            max_chars=max_body_chars,
        )
        if not target or not body:
            continue
        lines.append(f"read_file {target}:")
        lines.append(_indent_retry_read_context(body))
    if len(lines) == 1:
        return []
    lines.append(
        "Use the materialized read context above before repeating broad exploration; "
        "if it is sufficient, continue directly toward the smallest auditable edit."
    )
    return lines


def _select_retry_read_context_entries(
    read_entries: list[dict[str, Any]],
    *,
    max_entries: int,
) -> list[dict[str, Any]]:
    if max_entries <= 0:
        return []

    symbol_entries = [
        entry for entry in read_entries
        if str(entry.get("symbol") or "").strip()
    ]
    non_symbol_entries = [
        entry for entry in read_entries
        if not str(entry.get("symbol") or "").strip()
    ]
    selected: list[dict[str, Any]] = []
    seen_targets: set[str] = set()

    def add_latest_unique(entries: list[dict[str, Any]]) -> None:
        for entry in reversed(entries):
            if len(selected) >= max_entries:
                return
            target = str(entry.get("target") or "").strip()
            if not target or target in seen_targets:
                continue
            selected.append(entry)
            seen_targets.add(target)

    add_latest_unique(symbol_entries)
    add_latest_unique(non_symbol_entries)
    return selected


def _truncate_retry_read_context_body(body: str, *, max_chars: int) -> str:
    text = body.strip()
    if len(text) <= max_chars:
        return text
    half = max(1, (max_chars - len("\n...\n")) // 2)
    return text[:half].rstrip() + "\n...\n" + text[-half:].lstrip()


def _indent_retry_read_context(text: str) -> str:
    return "\n".join(f"    {line}" if line else "" for line in text.splitlines())


def _summarize_model_transport_error(stdout: str, stderr: str) -> str:
    for line in _iter_model_transport_error_candidate_lines(stdout=stdout, stderr=stderr):
        match = _MODEL_TRANSPORT_ERROR_PATTERN.search(line)
        if match:
            start = max(0, match.start() - 80)
            end = min(len(line), match.end() + 180)
            excerpt = line[start:end].strip()
            excerpt = _strip_balanced_json_prefix(excerpt)
            excerpt = _redact_json_content_fields(excerpt)
            return _compact_excerpt(excerpt, max_chars=260)
    return "model transport request failed"


def _strip_balanced_json_prefix(text: str) -> str:
    stripped = text.lstrip()
    if not stripped.startswith("{"):
        return text
    end = _find_balanced_json_object_end(stripped, 0)
    if end is None:
        return text
    return stripped[end:].lstrip()


def _select_final_attempt(
    attempts: list[AttemptOutcome],
) -> tuple[AttemptOutcome, str | None]:
    if not attempts:
        raise ValueError("Expected at least one attempt outcome.")

    latest = attempts[-1]
    if _is_usable_patch(latest):
        return latest, None

    for candidate in reversed(attempts[:-1]):
        if not _is_usable_patch(candidate):
            continue
        if latest.patch_error:
            return candidate, (
                f"Retry attempt {latest.attempt} failed to export a repository diff"
                f" after attempt {candidate.attempt} had already produced one;"
                " preserved the latest earlier patch-producing attempt instead of"
                " downgrading to no submission."
            )
        if latest.patch_acceptance_errors:
            return candidate, (
                f"Retry attempt {latest.attempt} produced a repository diff that"
                " failed wrapper patch-acceptance checks after attempt"
                f" {candidate.attempt} had already produced a usable one;"
                " preserved the latest earlier usable patch-producing attempt instead"
                " of downgrading to an invalid submission."
            )
        return candidate, (
            f"Retry attempt {latest.attempt} finished without a repository diff"
            f" after attempt {candidate.attempt} had already produced one;"
            " preserved the latest earlier patch-producing attempt instead of"
                " downgrading to no submission."
            )

    if not latest.patch_text.strip():
        for candidate in reversed(attempts[:-1]):
            if not _is_patch_producing_attempt(candidate):
                continue
            return candidate, (
                f"Retry attempt {latest.attempt} finished without a repository diff"
                f" after attempt {candidate.attempt} had produced a patch that still"
                " failed wrapper acceptance; preserved the earlier patch-producing"
                " attempt as wrapper rejection evidence instead of reporting a plain"
                " missing prediction."
            )

    return latest, None


def _is_patch_producing_attempt(outcome: AttemptOutcome) -> bool:
    return bool(outcome.patch_text.strip()) and outcome.patch_error is None


def _materialize_session_summary(
    session_summary: SessionSummary,
    *,
    output_dir: Path,
    attempt_label: str,
) -> SessionSummary:
    source_path = session_summary.session_path
    if source_path is None or not source_path.exists():
        return session_summary

    preserved_path = output_dir / f"{attempt_label}-session.json"
    preserved_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source_path, preserved_path)
    return replace(session_summary, session_path=preserved_path)


def _collect_semantic_inspection_observability(
    session_summary: SessionSummary,
    *,
    spec: InstanceSpec | None = None,
) -> dict[str, Any]:
    raw_events = getattr(session_summary, "raw_events", None) or []
    pre_edit_read_entries = _iter_pre_edit_read_entries(raw_events)
    read_file_paths: list[str] = []
    python_symbol_reads: list[dict[str, str]] = []
    distinct_read_targets: list[str] = []

    for entry in pre_edit_read_entries:
        path = str(entry.get("path") or "").strip()
        if not path:
            continue
        read_file_paths.append(path)
        symbol = str(entry.get("symbol") or "").strip()
        target = str(entry.get("target") or "").strip()
        if target:
            distinct_read_targets.append(target)
        if symbol:
            python_symbol_reads.append({
                "path": path,
                "symbol": symbol,
            })

    deduped_paths = _dedupe_strings(read_file_paths)
    deduped_symbol_reads = _dedupe_symbol_read_entries(python_symbol_reads)
    deduped_read_targets = _dedupe_strings(distinct_read_targets)
    multi_entry_form_targets = [
        {
            "target": str(entry.get("target") or "").strip(),
            "target_form_tags": _extract_multi_entry_form_tags(
                str(entry.get("target") or "")
            ),
            "content_form_tags": _coerce_string_list(
                entry.get("content_form_tags")
            ),
        }
        for entry in pre_edit_read_entries
        if _extract_multi_entry_form_tags(str(entry.get("target") or ""))
        or _coerce_string_list(entry.get("content_form_tags"))
    ]
    multi_entry_form_tags = _dedupe_strings([
        tag
        for entry in multi_entry_form_targets
        for tag in _coerce_string_list(entry.get("content_form_tags"))
    ])
    test_related_read_files = [
        path for path in deduped_paths if _is_test_related_path(path)
    ]
    test_related_read_targets = [
        target for target in deduped_read_targets if _is_test_related_target(target)
    ]
    layout_entrypoint_targets = _collect_layout_entrypoint_targets(
        pre_edit_read_entries,
    )
    layout_downstream_targets = _collect_layout_downstream_targets(
        pre_edit_read_entries,
        entrypoint_targets=layout_entrypoint_targets,
    )
    expected_multi_entry_form_tags = _collect_expected_multi_entry_form_tags(spec)
    matched_multi_entry_form_targets = _collect_matched_multi_entry_form_targets(
        multi_entry_form_targets,
        expected_tags=expected_multi_entry_form_tags,
    )
    matched_multi_entry_form_tags = _dedupe_strings([
        tag
        for entry in matched_multi_entry_form_targets
        for tag in _coerce_string_list(entry.get("form_tags"))
    ])
    cross_target_read_observed = bool(
        layout_entrypoint_targets and layout_downstream_targets
    ) if _is_layout_task_spec(spec) else False
    multi_form_read_observed = (
        len(matched_multi_entry_form_tags) >= 2
        and (
            len(matched_multi_entry_form_targets) >= 2
            or any(
                len(_coerce_string_list(entry.get("form_tags"))) >= 2
                for entry in matched_multi_entry_form_targets
            )
        )
    ) if _is_multi_entry_task_spec(spec) else False

    return {
        "read_file_paths": deduped_paths,
        "python_symbol_reads": deduped_symbol_reads,
        "distinct_read_targets": deduped_read_targets,
        "multi_entry_form_targets": multi_entry_form_targets,
        "multi_entry_form_tags": multi_entry_form_tags,
        "layout_entrypoint_targets": layout_entrypoint_targets,
        "layout_downstream_targets": layout_downstream_targets,
        "expected_multi_entry_form_tags": expected_multi_entry_form_tags,
        "matched_multi_entry_form_targets": matched_multi_entry_form_targets,
        "matched_multi_entry_form_tags": matched_multi_entry_form_tags,
        "test_related_read_files": test_related_read_files,
        "test_related_read_targets": test_related_read_targets,
        "test_related_read_observed": bool(test_related_read_files),
        "cross_target_read_observed": cross_target_read_observed,
        "multi_form_read_observed": multi_form_read_observed,
    }


def _collect_structured_retry_target_gate_observability(
    session_summary: SessionSummary,
) -> dict[str, int]:
    raw_task_run = session_summary.raw_task_run or {}
    if not isinstance(raw_task_run, dict):
        return dict(_EMPTY_STRUCTURED_RETRY_TARGET_GATE_OBSERVABILITY)
    tool_observability = raw_task_run.get("toolObservability")
    if not isinstance(tool_observability, dict):
        return dict(_EMPTY_STRUCTURED_RETRY_TARGET_GATE_OBSERVABILITY)
    counts = tool_observability.get("structuredRetryTargetGateCounts")
    if not isinstance(counts, dict):
        return dict(_EMPTY_STRUCTURED_RETRY_TARGET_GATE_OBSERVABILITY)

    return {
        "read_only_loop_before_diff": _coerce_non_negative_int(
            counts.get("read_only_loop_before_diff")
        ),
        "verification_before_diff": _coerce_non_negative_int(
            counts.get("verification_before_diff")
        ),
        "verification_before_diff_inspection": _coerce_non_negative_int(
            counts.get("verification_before_diff_inspection")
        ),
        "final_before_diff": _coerce_non_negative_int(
            counts.get("final_before_diff")
        ),
        "final_before_diff_inspection": _coerce_non_negative_int(
            counts.get("final_before_diff_inspection")
        ),
    }


def _count_diagnostic_shell_before_diff(session_summary: SessionSummary) -> int:
    count = 0
    for event in session_summary.raw_events or []:
        if not isinstance(event, dict):
            continue
        if _starts_workspace_edit_phase(event):
            break
        if str(event.get("role") or "").strip() != "tool":
            continue
        tool_call = event.get("toolCall")
        if not isinstance(tool_call, dict):
            continue
        if str(tool_call.get("toolName") or "").strip() != "shell":
            continue
        args = tool_call.get("args")
        if not isinstance(args, dict):
            continue
        command = str(args.get("command") or "").strip()
        if _is_narrow_diagnostic_shell_command_before_diff(command):
            count += 1
    return count


def _is_narrow_diagnostic_shell_command_before_diff(command: str) -> bool:
    normalized = command.strip()
    if not normalized:
        return False
    if any(marker in normalized for marker in (";", "|", "&", "$(", "`", "\n")):
        return False
    try:
        tokens = shlex.split(normalized)
    except ValueError:
        return False
    if len(tokens) < 2 or tokens[0].lower() != "pytest":
        return False

    selector = tokens[1]
    file_path = selector.split("::", 1)[0].replace("\\", "/")
    if not file_path or file_path.startswith("-") or not file_path.lower().endswith(".py"):
        return False

    if "::" in selector:
        node_parts = selector.split("::")[1:]
        return len(tokens) == 2 and bool(node_parts) and all(
            part.strip() for part in node_parts
        )

    return (
        len(tokens) == 4
        and tokens[2] == "-k"
        and bool(tokens[3])
        and not tokens[3].startswith("-")
    )


def _starts_workspace_edit_phase(event: dict[str, Any]) -> bool:
    if str(event.get("role") or "").strip() != "tool":
        return False

    tool_call = event.get("toolCall")
    if isinstance(tool_call, dict):
        tool_name = str(tool_call.get("toolName") or "").strip()
        if tool_name in {"apply_patch", "replace_range", "write_file"}:
            return True
        if tool_name == "shell" and _event_has_shell_write_intent(event):
            return True

    change_ledger_entry = event.get("changeLedgerEntry")
    if isinstance(change_ledger_entry, dict):
        kind = str(change_ledger_entry.get("kind") or "").strip()
        if kind in {"apply_patch", "replace_range", "write_file"}:
            return True
        if kind == "shell":
            if _coerce_string_list(change_ledger_entry.get("workspaceMutationPaths")):
                return True
            if _coerce_dict_list(change_ledger_entry.get("fileChanges")):
                return True

    return False


def _event_has_shell_write_intent(event: dict[str, Any]) -> bool:
    diagnostics = event.get("diagnostics")
    if isinstance(diagnostics, list):
        for diagnostic in diagnostics:
            if not isinstance(diagnostic, dict):
                continue
            if str(diagnostic.get("kind") or "").strip() == "shell_write_intent_without_effect":
                return True

    content = str(event.get("content") or "")
    if re.search(r"^(?:PATCHED|WROTE)\s+", content, re.MULTILINE):
        return True
    if "shell_write_intent_without_effect" in content:
        return True
    return False


def _dedupe_symbol_read_entries(
    entries: list[dict[str, str]],
) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for entry in entries:
        path = str(entry.get("path") or "").strip()
        symbol = str(entry.get("symbol") or "").strip()
        key = (path, symbol)
        if not path or not symbol or key in seen:
            continue
        seen.add(key)
        result.append({
            "path": path,
            "symbol": symbol,
        })
    return result


def _iter_pre_edit_read_target_pairs(
    raw_events: list[dict[str, Any]],
) -> list[tuple[dict[str, Any], str]]:
    return [
        (
            entry["event"],
            str(entry.get("target") or "").strip(),
        )
        for entry in _iter_pre_edit_read_entries(raw_events)
        if str(entry.get("target") or "").strip()
    ]


def _iter_pre_edit_read_entries(
    raw_events: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for event in raw_events:
        if not isinstance(event, dict):
            continue
        if _starts_workspace_edit_phase(event):
            break
        if str(event.get("role") or "").strip() != "tool":
            continue
        tool_call = event.get("toolCall")
        if not isinstance(tool_call, dict):
            continue
        if str(tool_call.get("toolName") or "").strip() != "read_file":
            continue
        if not _event_has_successful_read_file_result(event):
            continue
        args = tool_call.get("args")
        if not isinstance(args, dict):
            continue
        path = str(args.get("path") or "").strip().replace("\\", "/")
        if not path:
            continue
        symbol = str(args.get("symbol") or "").strip()
        target = _summarize_read_file_target(path=path, args=args)
        body = _extract_tool_result_body_text(str(event.get("content") or ""))
        entries.append({
            "event": event,
            "path": path,
            "symbol": symbol,
            "target": target,
            "body": body,
            "content_form_tags": _dedupe_strings(_extract_multi_entry_form_tags(body)),
        })
    return entries


def _event_has_successful_read_file_result(event: dict[str, Any]) -> bool:
    tool_result_ok = event.get("toolResultOk")
    if isinstance(tool_result_ok, bool):
        return tool_result_ok

    change_ledger_entry = event.get("changeLedgerEntry")
    if isinstance(change_ledger_entry, dict):
        execution_status = str(change_ledger_entry.get("executionStatus") or "").strip()
        if execution_status:
            return execution_status == "succeeded"

    content = str(event.get("content") or "")
    return "\nERROR:\n" not in content and not content.startswith("ERROR:\n")


def _extract_read_file_content_form_tags(event: dict[str, Any]) -> list[str]:
    content = str(event.get("content") or "")
    body = _extract_tool_result_body_text(content)
    return _dedupe_strings(_extract_multi_entry_form_tags(body))


def _extract_tool_result_body_text(content: str) -> str:
    marker = "\nResult:\n"
    if marker in content:
        return content.split(marker, 1)[1]
    marker = "Result:\n"
    if marker in content:
        return content.split(marker, 1)[1]
    return content


def _summarize_read_file_target(*, path: str, args: dict[str, Any]) -> str:
    symbol = str(args.get("symbol") or "").strip()
    if symbol:
        return f"{path}::{symbol}"
    start_line = args.get("startLine")
    end_line = args.get("endLine")
    if start_line is not None or end_line is not None:
        start_text = "" if start_line is None else str(start_line)
        end_text = "" if end_line is None else str(end_line)
        return f"{path}:{start_text}-{end_text}"
    return f"{path}::full"


def _is_test_related_target(target: str) -> bool:
    path = target
    for separator in ("::", ":"):
        if separator in target:
            path = target.split(separator, 1)[0]
            break
    return _is_test_related_path(path)


def _read_target_path(target: str) -> str:
    path = target
    for separator in ("::", ":"):
        if separator in target:
            path = target.split(separator, 1)[0]
            break
    return path.replace("\\", "/")


def _normalize_semantic_observability_text(*parts: str) -> str:
    expanded_parts = [_expand_semantic_observability_text(part) for part in parts if part]
    normalized = re.sub(
        r"[^a-z0-9]+",
        " ",
        " ".join(expanded_parts).lower(),
    ).strip()
    return re.sub(r"\s+", " ", normalized)


def _expand_semantic_observability_text(text: str) -> str:
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", text)


def _contains_observability_term(
    normalized_text: str,
    terms: tuple[str, ...],
) -> bool:
    if not normalized_text:
        return False
    token_set = set(normalized_text.split())
    padded_text = f" {normalized_text} "
    for term in terms:
        normalized_term = _normalize_semantic_observability_text(term)
        if not normalized_term:
            continue
        if " " in normalized_term:
            if f" {normalized_term} " in padded_text:
                return True
            continue
        if normalized_term in token_set:
            return True
    return False


def _contains_layout_option_cues(normalized_text: str) -> bool:
    return _contains_observability_term(
        normalized_text,
        (
            "layout",
            "row",
            "rows",
            "column",
            "columns",
            "offset",
            "offsets",
            "header",
            "headers",
            "ordering",
            "table",
            "option",
            "options",
            "kwarg",
            "kwargs",
            "parameter",
            "parameters",
            "keyword argument",
            "delimiter",
            "bookend",
            "start line",
            "position line",
        ),
    )


def _read_target_focus_text(target: str) -> str:
    if "::" in target:
        return target.split("::", 1)[1]
    return ""


def _looks_like_layout_entrypoint_read(*, target: str, body: str) -> bool:
    lowered_target = target.lower()
    lowered_body = body.lower()
    normalized = _normalize_semantic_observability_text(
        _read_target_focus_text(target),
        body,
    )
    has_layout_option_cues = _contains_layout_option_cues(normalized)
    if (
        ("__init__" in lowered_target or "__init__" in lowered_body or "super().__init__" in lowered_body)
        and has_layout_option_cues
    ):
        return True

    return has_layout_option_cues and _contains_observability_term(
        normalized,
        (
            "writer",
            "write",
            "serialize",
            "formatter",
            "format",
            "builder",
            "build",
            "option",
            "options",
            "kwarg",
            "kwargs",
            "parameter",
            "parameters",
            "keyword argument",
        ),
    )


def _looks_like_layout_downstream_read(*, target: str, body: str) -> bool:
    normalized = _normalize_semantic_observability_text(
        _read_target_focus_text(target),
        body,
    )
    return _contains_layout_option_cues(normalized) and _contains_observability_term(
        normalized,
        (
            "reader",
            "parser",
            "parse",
            "row",
            "rows",
            "column",
            "columns",
            "offset",
            "offsets",
            "header",
            "headers",
            "table",
        ),
    )


def _looks_like_layout_downstream_target(target: str) -> bool:
    return _looks_like_layout_downstream_read(
        target=target,
        body="",
    )


def _looks_like_layout_entrypoint_target(target: str) -> bool:
    return _looks_like_layout_entrypoint_read(
        target=target,
        body="",
    )


def _extract_multi_entry_form_tags(text: str) -> list[str]:
    normalized = re.sub(r"[^a-z0-9]+", " ", text.lower())
    tokens = set(part for part in normalized.split() if part)
    tags: list[str] = []
    if {"scalar", "single"} & tokens:
        tags.append("scalar")
    if {"singular"} & tokens:
        tags.append("singular")
    if {"plural", "plurals"} & tokens:
        tags.append("plural")
    if {"list", "lists"} & tokens:
        tags.append("list")
    if {"array", "arrays", "ndarray", "ndarrays", "numpy"} & tokens:
        tags.append("array")
    if {"tuple", "tuples"} & tokens:
        tags.append("tuple")
    if {"iterable", "iterables", "sequence", "sequences", "vector", "vectors"} & tokens:
        tags.append("sequence")
    return tags


def _collect_layout_entrypoint_targets(
    read_entries: list[dict[str, Any]],
) -> list[str]:
    return [
        target
        for entry in read_entries
        for target in [str(entry.get("target") or "").strip()]
        if (
            target
            and not _is_test_related_target(target)
            and _looks_like_layout_entrypoint_read(
                target=target,
                body=str(entry.get("body") or ""),
            )
        )
    ]


def _collect_layout_downstream_targets(
    read_entries: list[dict[str, Any]],
    *,
    entrypoint_targets: list[str],
) -> list[str]:
    entrypoint_paths = {_read_target_path(target) for target in entrypoint_targets}
    return [
        target
        for entry in read_entries
        for target in [str(entry.get("target") or "").strip()]
        if (
            target
            and (
                _is_test_related_target(target)
                or _read_target_path(target) not in entrypoint_paths
            )
            and _looks_like_layout_downstream_read(
                target=target,
                body=str(entry.get("body") or ""),
            )
        )
    ]


def _is_layout_task_spec(spec: InstanceSpec | None) -> bool:
    if spec is None:
        return False
    return looks_like_layout_affecting_option_task(
        problem_statement=spec.problem_statement,
        hints_text=spec.hints_text,
        verified_findings=spec.verified_findings or [],
    )


def _is_multi_entry_task_spec(spec: InstanceSpec | None) -> bool:
    if spec is None:
        return False
    return looks_like_multi_entry_api_matrix_task(
        problem_statement=spec.problem_statement,
        hints_text=spec.hints_text,
        verified_findings=spec.verified_findings or [],
    )


def _collect_expected_multi_entry_form_tags(
    spec: InstanceSpec | None,
) -> list[str]:
    if not _is_multi_entry_task_spec(spec) or spec is None:
        return []
    return _dedupe_strings(_extract_multi_entry_form_tags(" ".join([
        spec.problem_statement,
        *(spec.verified_findings or []),
    ])))


def _collect_matched_multi_entry_form_targets(
    targets: list[dict[str, Any]],
    *,
    expected_tags: list[str],
) -> list[dict[str, Any]]:
    expected = set(expected_tags)
    result: list[dict[str, Any]] = []
    for target in targets:
        matched_tags = [
            tag
            for tag in _coerce_string_list(target.get("content_form_tags"))
            if not expected or tag in expected
        ]
        if not matched_tags:
            continue
        result.append({
            "target": str(target.get("target") or "").strip(),
            "form_tags": _dedupe_strings(matched_tags),
        })
    return result


def _classify_layout_closure_observability_status(
    *,
    spec: InstanceSpec,
    observability: dict[str, Any],
) -> str:
    if not _is_layout_task_spec(spec):
        return "not_applicable"

    distinct_read_targets = _coerce_string_list(
        observability.get("distinct_read_targets")
    )
    entrypoint_targets = _coerce_string_list(
        observability.get("layout_entrypoint_targets")
    )
    downstream_targets = _coerce_string_list(
        observability.get("layout_downstream_targets")
    )
    if entrypoint_targets and downstream_targets:
        return "cross_target_read_observed"
    if entrypoint_targets or distinct_read_targets:
        return "single_read_target_only"
    return "no_layout_read_evidence"


def _build_layout_closure_gap_diagnostic(
    *,
    status: str,
    observability: dict[str, Any],
) -> dict[str, Any] | None:
    if status not in {"single_read_target_only", "no_layout_read_evidence"}:
        return None
    return {
        "kind": "layout_semantic_closure_gap",
        "observed_status": status,
        "read_file_paths": _coerce_string_list(observability.get("read_file_paths")),
        "distinct_read_targets": _coerce_string_list(
            observability.get("distinct_read_targets")
        ),
        "python_symbol_reads": _coerce_dict_list(observability.get("python_symbol_reads")),
        "test_related_read_files": _coerce_string_list(
            observability.get("test_related_read_files")
        ),
        "cross_target_read_observed": bool(
            observability.get("cross_target_read_observed")
        ),
        "message": (
            "Layout-affecting option task did not yet show cross-target read evidence across "
            "the option entry point and a downstream reader/consumer/test."
        ),
    }


def _classify_round_trip_contract_observability_status(
    *,
    structured_retry_target: dict[str, Any] | None,
    observability: dict[str, Any],
) -> str:
    repair_target = _extract_retry_repair_target(structured_retry_target)
    if not repair_target or not isinstance(repair_target.get("round_trip_contract"), dict):
        return "not_applicable"

    expected_reads = [
        entry
        for entry in _coerce_dict_list(repair_target.get("implementation_context_reads"))
        if str(entry.get("path") or "").strip() and str(entry.get("symbol") or "").strip()
    ]
    if len(expected_reads) < 2:
        return "not_applicable"

    observed_reads = {
        (
            str(entry.get("path") or "").strip().replace("\\", "/"),
            str(entry.get("symbol") or "").strip(),
        )
        for entry in _coerce_dict_list(observability.get("python_symbol_reads"))
        if str(entry.get("path") or "").strip() and str(entry.get("symbol") or "").strip()
    }
    expected_pairs = [
        (
            str(entry.get("path") or "").strip().replace("\\", "/"),
            str(entry.get("symbol") or "").strip(),
        )
        for entry in expected_reads
    ]
    observed_count = sum(1 for pair in expected_pairs if pair in observed_reads)
    if observed_count >= 2:
        return "both_paths_observed"
    if observed_count == 1:
        return "single_path_only"
    return "no_symbol_read_evidence"


def _build_round_trip_contract_observability_diagnostic(
    *,
    status: str,
    structured_retry_target: dict[str, Any] | None,
    observability: dict[str, Any],
) -> dict[str, Any] | None:
    if status not in {"single_path_only", "no_symbol_read_evidence"}:
        return None
    repair_target = _extract_retry_repair_target(structured_retry_target)
    if not repair_target:
        return None
    round_trip_contract = repair_target.get("round_trip_contract")
    if not isinstance(round_trip_contract, dict):
        return None
    expected_symbols = [
        str(entry.get("symbol") or "").strip()
        for entry in _coerce_dict_list(repair_target.get("implementation_context_reads"))
        if str(entry.get("symbol") or "").strip()
    ]
    observed_symbols = [
        str(entry.get("symbol") or "").strip()
        for entry in _coerce_dict_list(observability.get("python_symbol_reads"))
        if str(entry.get("symbol") or "").strip()
    ]
    return {
        "kind": "round_trip_contract_observability_gap",
        "observed_status": status,
        "format": str(round_trip_contract.get("format") or "").strip(),
        "option_name": str(round_trip_contract.get("option_name") or "").strip(),
        "option_values": _coerce_string_list(round_trip_contract.get("option_values")),
        "expected_symbols": _dedupe_strings(expected_symbols),
        "observed_symbols": _dedupe_strings(observed_symbols),
        "message": (
            "Round-trip option contract did not yet show both parse-side and emit-side "
            "live symbol read evidence during this attempt."
        ),
    }


def _classify_api_matrix_observability_status(
    *,
    spec: InstanceSpec,
    observability: dict[str, Any],
) -> str:
    if not _is_multi_entry_task_spec(spec):
        return "not_applicable"

    distinct_read_targets = _coerce_string_list(
        observability.get("distinct_read_targets")
    )
    matched_form_targets = _coerce_dict_list(
        observability.get("matched_multi_entry_form_targets")
    )
    matched_form_tags = _coerce_string_list(
        observability.get("matched_multi_entry_form_tags")
    )
    distinct_effective_tags = set(
        tag
        for tag in matched_form_tags
    )
    tagged_target_count = len(matched_form_targets)
    if (
        len(distinct_effective_tags) >= 2
        and (
            tagged_target_count >= 2
            or any(
                len(_coerce_string_list(target.get("form_tags"))) >= 2
                for target in matched_form_targets
            )
        )
    ):
        return "multi_form_read_observed"
    if distinct_read_targets:
        return "single_form_only"
    return "no_multi_form_read_evidence"


def _build_multi_entry_api_closure_gap_diagnostic(
    *,
    status: str,
    observability: dict[str, Any],
) -> dict[str, Any] | None:
    if status not in {"single_form_only", "no_multi_form_read_evidence"}:
        return None
    return {
        "kind": "multi_entry_api_closure_gap",
        "observed_status": status,
        "distinct_read_targets": _coerce_string_list(
            observability.get("distinct_read_targets")
        ),
        "multi_entry_form_tags": _coerce_string_list(
            observability.get("multi_entry_form_tags")
        ),
        "test_related_read_targets": _coerce_string_list(
            observability.get("test_related_read_targets")
        ),
        "multi_form_read_observed": bool(observability.get("multi_form_read_observed")),
        "message": (
            "Multi-entry API task did not yet show sibling-form read evidence across "
            "multiple relevant entry forms."
        ),
    }


def _build_layout_closure_gap_error(
    *,
    status: str,
    observability: dict[str, Any],
) -> str | None:
    if status not in {"single_read_target_only", "no_layout_read_evidence"}:
        return None
    distinct_read_targets = _coerce_string_list(
        observability.get("distinct_read_targets")
    )
    detail = ", ".join(distinct_read_targets[:8]) if distinct_read_targets else "none"
    return f"layout_semantic_closure_gap: {status} | read_targets={detail}"


def _build_multi_entry_api_closure_gap_error(
    *,
    status: str,
    observability: dict[str, Any],
) -> str | None:
    if status not in {"single_form_only", "no_multi_form_read_evidence"}:
        return None
    distinct_read_targets = _coerce_string_list(
        observability.get("distinct_read_targets")
    )
    form_tags = _coerce_string_list(observability.get("multi_entry_form_tags"))
    detail = ", ".join(distinct_read_targets[:8]) if distinct_read_targets else "none"
    tags = ", ".join(form_tags[:8]) if form_tags else "none"
    return f"multi_entry_api_closure_gap: {status} | read_targets={detail} | form_tags={tags}"


def _ensure_required_env(required_env: list[str]) -> None:
    missing = [name for name in required_env if not os.environ.get(name)]
    if missing:
        joined = ", ".join(sorted(missing))
        raise RuntimeError(f"Missing required environment variables: {joined}")


def _classify_result(
    task_status: str | None,
    final_verdict_status: str | None,
    patch_text: str,
    patch_error: str | None,
    patch_usable: bool,
) -> str:
    if patch_error:
        return "wrapper_error"
    if patch_text.strip() and not patch_usable:
        return "rejected_patch"
    if patch_text.strip():
        return "resolved"
    if task_status == "blocked" or final_verdict_status == "blocked":
        return "agent_blocked"
    if task_status == "failed" or final_verdict_status == "failed":
        return "agent_failed"
    if task_status == "completed":
        return "agent_completed_no_diff"
    return "no_patch"


def _classify_wrapper_outcome(
    *,
    status: str,
    patch_accepted: bool,
    prediction_emitted: bool,
) -> str:
    if prediction_emitted:
        return "prediction_emitted"
    if patch_accepted:
        return "patch_accepted_no_prediction"
    if status == "rejected_patch":
        return "patch_rejected"
    if status == "wrapper_error":
        return "wrapper_error"
    return "missing_prediction"


def _should_retry_no_patch(
    stdout: str,
    stderr: str,
    session_summary: Any,
    agent_diagnostics: list[dict[str, Any]] | None = None,
) -> bool:
    combined = f"{stdout}\n{stderr}"
    if _has_final_before_tool_results_protocol_error(agent_diagnostics or []):
        return True
    if _has_step_budget_batch_truncation(agent_diagnostics or []):
        return True
    if _has_windows_heredoc_failure(agent_diagnostics or []):
        return True
    if _has_shell_write_intent_without_effect(agent_diagnostics or []):
        return True
    if _has_edit_apply_without_effect(agent_diagnostics or []):
        return True
    if _has_verification_environment_failure(agent_diagnostics or []):
        return True
    if _PROTOCOL_ERROR_PATTERN.search(combined):
        return True
    if _STEP_LIMIT_PATTERN.search(combined):
        return True
    if _has_network_error(stdout, stderr):
        return True
    if _looks_like_no_write_evidence_summary(str(session_summary.final_summary or "")):
        return True
    if session_summary.task_status == "completed" and session_summary.final_summary:
        return True
    return False


def _should_retry_step_limited_patch(
    *,
    stdout: str,
    stderr: str,
    session_summary: Any,
    patch_text: str,
    agent_diagnostics: list[dict[str, Any]] | None = None,
) -> bool:
    if not patch_text.strip():
        return False

    combined = f"{stdout}\n{stderr}"
    if not _STEP_LIMIT_PATTERN.search(combined) and not _has_step_budget_batch_truncation(agent_diagnostics or []):
        return False

    if session_summary.final_summary:
        return False

    return session_summary.task_status in {"failed", "blocked"}


def _build_retry_reason(
    *,
    stdout: str,
    stderr: str,
    session_summary: Any,
    patch_text: str,
    patch_acceptance_errors: list[str],
    agent_diagnostics: list[dict[str, Any]] | None = None,
) -> str:
    if _has_final_before_tool_results_protocol_error(agent_diagnostics or []):
        return (
            "Previous attempt emitted tool action payloads and a final/summary in the"
            " same assistant response before tool results were available; reset the"
            " workspace and reran once with explicit protocol feedback to wait for tool"
            " results and create an auditable source diff before finalizing."
        )

    if _has_step_budget_batch_truncation(agent_diagnostics or []):
        return (
            "Previous attempt emitted a serial tool batch that was truncated by the"
            " productive step budget; reset the workspace and reran once with explicit"
            " feedback to reduce exploration and complete required edits earlier."
        )

    if _has_item_limit_batch_truncation(agent_diagnostics or []):
        return (
            "Previous attempt emitted more serial tool calls than the per-turn batch"
            " item cap allows; reset the workspace and reran once with explicit"
            " feedback to split tool batches into at most three calls."
        )

    if _has_windows_heredoc_failure(agent_diagnostics or []):
        return (
            "Previous attempt used Unix heredoc syntax in a Windows/PowerShell shell"
            " and the command failed; reset the workspace and reran once with explicit"
            " feedback to use repository edit tools or Windows-safe commands."
        )

    if _has_shell_write_intent_without_effect(agent_diagnostics or []):
        return (
            "Previous attempt ran a shell command that appeared to edit repository files,"
            " but AutoCode observed no content changes; reset the workspace and reran once"
            " with explicit feedback to use auditable repository edit tools and verify a"
            " non-empty diff."
        )

    if _has_edit_apply_without_effect(agent_diagnostics or []):
        return (
            "Previous attempt reached an edit/apply mismatch and produced no source diff;"
            " reset the workspace and reran once with explicit feedback to use line-range"
            " repository edits and confirm a non-empty diff before verification."
        )

    if _has_verification_environment_failure(agent_diagnostics or []):
        return (
            "Previous attempt's local verification failed during import/collection because"
            " the checkout environment was incomplete; reset the workspace and reran once"
            " with explicit feedback to stop repeating the unavailable verification command,"
            " create required source diffs first, and use only available follow-up checks."
        )

    if _has_tool_output_truncation(agent_diagnostics or []):
        return (
            "Previous attempt consumed prompt/context budget on oversized tool output;"
            " reset the workspace and reran once with explicit feedback to treat the"
            " truncated output as a partial tool result, switch to targeted reads/searches,"
            " and satisfy required-file diffs before more exploration."
        )

    if _has_model_transport_error(stdout, stderr):
        return (
            "Previous attempt failed before producing a complete model/tool trajectory due to"
            f" a model transport error ({_summarize_model_transport_error(stdout, stderr)});"
            " reset the workspace and retried without treating it as a semantic patch failure."
        )

    if _has_no_credible_source_diff_error(patch_acceptance_errors):
        return (
            "Previous attempt produced a repository diff that only touched non-credible or"
            " generated-noise files; reset the workspace and reran once with explicit"
            " feedback to reread the exact target file/range, make a live source edit, and"
            " confirm `git diff --name-only` shows that file before verification."
        )

    if _has_patch_without_write_tool_provenance_error(patch_acceptance_errors):
        return (
            "Previous attempt exported a repository diff that did not match any"
            " same-session write-tool evidence; reset the workspace and reran once"
            " with explicit feedback to create the source diff through auditable"
            " repository edit tools before verification or finalization."
        )

    if _has_layout_semantic_closure_gap_error(patch_acceptance_errors):
        return (
            "Previous attempt produced a repository diff but did not show enough layout-closure"
            " inspection evidence across the entry point and downstream reader/consumer/test;"
            " reset the workspace and reran once with explicit feedback to inspect both sides"
            " before finalizing."
        )

    if _has_multi_entry_api_closure_gap_error(patch_acceptance_errors):
        return (
            "Previous attempt produced a repository diff but did not show enough multi-entry"
            " sibling-form inspection evidence; reset the workspace and reran once with explicit"
            " feedback to inspect the fixed form plus additional entry forms before finalizing."
        )

    if patch_acceptance_errors and not patch_text.strip():
        return (
            "Previous attempt produced no repository diff and failed wrapper"
            " patch-acceptance checks; reset the workspace and reran once with"
            " explicit edit-first retry feedback and a higher step budget."
        )

    if _should_retry_patch_acceptance_failure(
        patch_acceptance_errors=patch_acceptance_errors,
    ):
        return (
            "Previous attempt produced a repository diff that failed wrapper patch-acceptance"
            " checks; reset the workspace and reran once with explicit retry feedback"
            " and a higher step budget."
        )

    if _should_retry_step_limited_patch(
        stdout=stdout,
        stderr=stderr,
        session_summary=session_summary,
        patch_text=patch_text,
        agent_diagnostics=agent_diagnostics,
    ):
        return (
            "Previous attempt ended at the step limit after producing a repository diff"
            " but before a clean final result; reset the workspace and reran once"
            " with retry instructions and a higher step budget."
        )

    if _should_retry_missing_verification_patch(
        session_summary=session_summary,
        patch_text=patch_text,
    ):
        return (
            "Previous attempt produced a repository diff but finished blocked because"
            " the required verification command was not executed; reset the"
            " workspace and reran once with retry instructions and a higher"
            " step budget."
        )

    return (
        "Previous attempt produced no repository diff even though the agent session"
        " looked recoverable; reran once with edit-first retry instructions and a higher"
        " step budget."
    )


def _should_retry_missing_verification_patch(
    *,
    session_summary: Any,
    patch_text: str,
) -> bool:
    if not patch_text.strip():
        return False

    final_summary = str(session_summary.final_summary or "")
    if not final_summary:
        return False

    if session_summary.task_status != "blocked" and session_summary.final_verdict_status != "blocked":
        return False

    return bool(_VERIFICATION_MISSING_PATTERN.search(final_summary))


def _should_retry_patch_acceptance_failure(*, patch_acceptance_errors: list[str]) -> bool:
    return bool(patch_acceptance_errors)


def _should_grant_concrete_fail_to_pass_semantic_extra_retry(
    outcome: AttemptOutcome,
    *,
    semantic_attempt_count: int,
    max_attempts: int,
) -> bool:
    if semantic_attempt_count != max_attempts:
        return False
    if not outcome.patch_text.strip():
        return False
    if not any(
        error.startswith("pre_submit_fail_to_pass_failed:")
        for error in outcome.patch_acceptance_errors
    ):
        return False
    return _has_concrete_pre_submit_semantic_failure_evidence(outcome)


def _should_grant_verification_environment_no_patch_semantic_extra_retry(
    outcome: AttemptOutcome,
    *,
    semantic_attempt_count: int,
    max_attempts: int,
) -> bool:
    if semantic_attempt_count != max_attempts:
        return False
    return _has_no_patch_verification_environment_guard_target(outcome)


def _has_no_patch_verification_environment_guard_target(
    outcome: AttemptOutcome,
) -> bool:
    if outcome.patch_text.strip() or outcome.patch_error is not None:
        return False

    target = _build_structured_retry_target(outcome)
    if not target:
        return False

    return _has_structured_retry_target_mode(
        target,
        "verification_environment_guard",
    )


def _has_structured_retry_target_mode(target: dict[str, Any], retry_mode: str) -> bool:
    retry_modes = _coerce_string_list(target.get("all_retry_modes"))
    if retry_mode in retry_modes:
        return True

    primary = target.get("primary_repair_target")
    return (
        isinstance(primary, dict)
        and primary.get("retry_mode") == retry_mode
    )


def _has_concrete_pre_submit_semantic_failure_evidence(
    outcome: AttemptOutcome,
) -> bool:
    target = _build_semantic_verification_failure_constraint(outcome)
    if not target:
        return False
    repair_target = target.get("repair_target")
    if not isinstance(repair_target, dict):
        return False
    return bool(
        _coerce_string_list(repair_target.get("failed_tests"))
        and (
            str(repair_target.get("assertion_excerpt") or "").strip()
            or repair_target.get("failure_line_references")
            or str(repair_target.get("verifier_test_patch_context") or "").strip()
        )
    )


def _reset_repo_workspace(repo_path: Path) -> None:
    subprocess.run(
        ["git", "-C", str(repo_path), "reset", "--hard", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    subprocess.run(
        ["git", "-C", str(repo_path), "clean", "-fdxq"],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def _collect_attempt_flags(
    *,
    stdout: str,
    stderr: str,
    session_summary: Any,
    patch_acceptance_errors: list[str],
    pre_submit_verification_results: list[dict[str, Any]],
    agent_diagnostics: list[dict[str, Any]] | None = None,
) -> list[str]:
    combined = f"{stdout}\n{stderr}"
    flags: list[str] = []
    if _PROTOCOL_ERROR_PATTERN.search(combined):
        flags.append("protocol_error")
    if _STEP_LIMIT_PATTERN.search(combined):
        flags.append("step_limit")
    if _has_network_error(stdout, stderr):
        flags.append("network_error")
    if _session_has_model_transport_error(session_summary) or _has_model_transport_error(stdout, stderr):
        flags.append("model_transport_error")
    flags.extend(_collect_provider_transport_flags(stdout, stderr))
    if session_summary.task_status == "blocked":
        flags.append("agent_blocked")
    if session_summary.task_status == "completed" and session_summary.final_summary:
        flags.append("completed_with_summary")
    if session_summary.task_status == "failed" and session_summary.final_summary:
        flags.append("failed_with_summary")
    for error in patch_acceptance_errors:
        if error.startswith("no_credible_source_diff:"):
            flags.append("patch_no_credible_source_diff")
        elif error.startswith("patch_without_write_tool_provenance:"):
            flags.append("patch_without_write_tool_provenance")
        elif error.startswith("missing_required_changed_files:"):
            flags.append("patch_missing_required_files")
        elif error.startswith("layout_semantic_closure_gap:"):
            flags.append("patch_layout_semantic_closure_gap")
        elif error.startswith("multi_entry_api_closure_gap:"):
            flags.append("patch_multi_entry_api_closure_gap")
        elif error.startswith("python_syntax_error:"):
            flags.append("patch_syntax_error")
        elif error.startswith("pre_submit_verification_failed:"):
            flags.append("pre_submit_verification_failed")
        elif error.startswith("oracle_rule_verification_failed:"):
            flags.append("oracle_rule_verification_failed")
        elif error.startswith("pre_submit_fail_to_pass_failed:"):
            flags.append("pre_submit_fail_to_pass_failed")
        elif error.startswith("pre_submit_pass_to_pass_regressed:"):
            flags.append("pre_submit_pass_to_pass_regressed")
        elif error.startswith("pre_submit_modified_patch:"):
            flags.append("pre_submit_modified_patch")
        elif error.startswith("removed_python_definitions:"):
            flags.append("patch_removed_python_definitions")
        elif error.startswith("moved_python_definitions:"):
            flags.append("patch_moved_python_definitions")
        elif error.startswith("missing_python_definitions:"):
            flags.append("patch_missing_python_definitions")
        elif error.startswith("removed_local_assignment_with_later_use:"):
            flags.append("patch_removed_local_assignment_with_later_use")
        elif error.startswith("rewrote_local_assignment_cluster:"):
            flags.append("patch_rewrote_local_assignment_cluster")
        elif error.startswith("non_live_implementation_change:"):
            flags.append("patch_non_live_implementation_change")
        elif error.startswith("stale_assignment_override:"):
            flags.append("patch_stale_assignment_override")
        elif error.startswith("removed_python_decorator:"):
            flags.append("patch_removed_python_decorator")
        elif error.startswith("missing_internal_import_symbol:"):
            flags.append("patch_missing_internal_import_symbol")
        elif error.startswith("missing_diff_content_inspection_after_edit_recovery:"):
            flags.append("patch_missing_diff_content_inspection_after_edit_recovery")
        elif error.startswith("constructor_signature_missing_claimed_kwargs:"):
            flags.append("patch_constructor_signature_missing_claimed_kwargs")
        elif error.startswith("unsafe_implementation_boundary_hunk:"):
            flags.append("patch_unsafe_implementation_boundary_hunk")
    for result in pre_submit_verification_results:
        if result.get("failure_kind") == "environment":
            flags.append("pre_submit_verification_environment_failed")
    for diagnostic in agent_diagnostics or []:
        kind = diagnostic.get("kind")
        if kind == "final_before_tool_results_protocol_error":
            flags.append("final_before_tool_results_protocol_error")
            flags.append("protocol_error")
        elif kind == "windows_shell_heredoc_unsupported":
            flags.append("windows_shell_heredoc_unsupported")
        elif kind == "shell_write_intent_without_effect":
            flags.append("shell_write_intent_without_effect")
        elif kind == "edit_apply_without_effect":
            flags.append("edit_apply_without_effect")
        elif kind == "verification_environment_failure":
            flags.append("verification_environment_failed")
        elif kind == "serial_tool_batch_truncated":
            flags.append("serial_tool_batch_truncated")
            reason = str(diagnostic.get("reason") or "").lower()
            if "productive step budget" in reason:
                flags.append("serial_tool_batch_truncated_by_step_budget")
            elif "item limit" in reason:
                flags.append("serial_tool_batch_truncated_by_item_limit")
        elif kind == "tool_output_truncated":
            flags.append("tool_output_truncated")
            tool_name = str(diagnostic.get("tool_name") or "").strip().lower()
            if tool_name:
                flags.append(f"{tool_name}_output_truncated")
        elif kind == "layout_semantic_closure_gap":
            flags.append("layout_semantic_closure_gap")
        elif kind == "multi_entry_api_closure_gap":
            flags.append("multi_entry_api_closure_gap")
        elif kind == "round_trip_contract_observability_gap":
            flags.append("round_trip_contract_observability_gap")
        elif kind == "recovery_request_transport_failure":
            flags.append("recovery_request_transport_error")
        elif kind == "evidence_shape_matrix_gate":
            flags.append("evidence_shape_matrix_gate")
            if _coerce_string_list(diagnostic.get("missingLocalSiblingSymbols")):
                flags.append("shape_matrix_local_sibling_incomplete")
    if patch_acceptance_errors:
        flags.append("patch_rejected")
    return _dedupe_strings(flags)


def _collect_agent_diagnostics(
    *,
    stdout: str,
    stderr: str,
    session_summary: Any,
) -> list[dict[str, Any]]:
    diagnostics: list[dict[str, Any]] = []
    raw_events = getattr(session_summary, "raw_events", None) or []
    for event in raw_events:
        if not isinstance(event, dict):
            continue
        event_diagnostics = event.get("diagnostics")
        if isinstance(event_diagnostics, list):
            for diagnostic in event_diagnostics:
                if isinstance(diagnostic, dict):
                    diagnostics.append(_normalize_agent_diagnostic(diagnostic))
        content = event.get("content")
        if isinstance(content, str):
            diagnostics.extend(_extract_agent_diagnostics_from_text(content))

    diagnostics.extend(_extract_agent_diagnostics_from_text(f"{stdout}\n{stderr}"))
    return _dedupe_agent_diagnostics(diagnostics)


def _extract_agent_diagnostics_from_text(text: str) -> list[dict[str, Any]]:
    diagnostics: list[dict[str, Any]] = []
    for line in text.splitlines():
        marker = "DIAGNOSTIC_JSON:"
        if marker not in line:
            continue
        payload = line.split(marker, 1)[1].strip()
        if not payload:
            continue
        try:
            diagnostic = json.loads(payload)
        except json.JSONDecodeError:
            continue
        if isinstance(diagnostic, dict):
            diagnostics.append(_normalize_agent_diagnostic(diagnostic))

    heuristic_text = _strip_wrapper_retry_feedback_noise(text)
    diagnostics.extend(_extract_legacy_batch_truncation_diagnostics(heuristic_text))
    heredoc_diagnostic = _extract_windows_heredoc_diagnostic(heuristic_text)
    if heredoc_diagnostic:
        diagnostics.append(heredoc_diagnostic)
    edit_diagnostic = _extract_edit_apply_without_effect_diagnostic(heuristic_text)
    if edit_diagnostic:
        diagnostics.append(edit_diagnostic)
    environment_diagnostic = _extract_verification_environment_failure_diagnostic(heuristic_text)
    if environment_diagnostic:
        diagnostics.append(environment_diagnostic)
    final_before_tools_diagnostic = _extract_final_before_tool_results_protocol_diagnostic(heuristic_text)
    if final_before_tools_diagnostic:
        diagnostics.append(final_before_tools_diagnostic)
    return diagnostics


def _strip_wrapper_retry_feedback_noise(text: str) -> str:
    kept: list[str] = []
    for line in text.splitlines():
        if _is_wrapper_retry_feedback_noise_line(line):
            continue
        kept.append(line)
    return "\n".join(kept)


def _is_wrapper_retry_feedback_noise_line(line: str) -> bool:
    return bool(_WRAPPER_RETRY_FEEDBACK_NOISE_LINE_PATTERN.search(line))


def _extract_legacy_batch_truncation_diagnostics(text: str) -> list[dict[str, Any]]:
    diagnostics: list[dict[str, Any]] = []
    pattern = re.compile(
        r"Executed\s+(\d+)\s+of\s+(\d+)\s+requested tool calls\.\s*"
        r"Reason:\s*([^.]+)\.",
        re.IGNORECASE | re.MULTILINE,
    )
    for match in pattern.finditer(text):
        diagnostics.append(_normalize_agent_diagnostic({
            "kind": "serial_tool_batch_truncated",
            "executed_count": int(match.group(1)),
            "total_count": int(match.group(2)),
            "reason": match.group(3).strip(),
        }))
    return diagnostics


def _extract_windows_heredoc_diagnostic(text: str) -> dict[str, Any] | None:
    if not _WINDOWS_HEREDOC_ERROR_PATTERN.search(text):
        return None
    command = _extract_heredoc_command_excerpt(text)
    return {
        "kind": "windows_shell_heredoc_unsupported",
        "message": "<< was unexpected at this time.",
        "command_excerpt": command,
        "invariant": (
            "Do not use Unix heredoc syntax in Windows/PowerShell shells; use "
            "repository edit tools or a Windows-safe command."
        ),
    }


def _extract_heredoc_command_excerpt(text: str) -> str:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if "<<" not in line:
            continue
        start = max(0, index - 1)
        end = min(len(lines), index + 3)
        excerpt = " ".join(part.strip() for part in lines[start:end] if part.strip())
        return _compact_excerpt(excerpt, max_chars=300)
    return ""


def _extract_edit_apply_without_effect_diagnostic(text: str) -> dict[str, Any] | None:
    if not _EDIT_APPLY_WITHOUT_EFFECT_PATTERN.search(text):
        return None
    excerpt = _extract_edit_apply_excerpt(text)
    return {
        "kind": "edit_apply_without_effect",
        "message": "Repository edit/apply operation did not create the intended file change.",
        "command_excerpt": excerpt,
        "invariant": (
            "Do not stop after an edit/apply mismatch. Read the exact small line range, "
            "use a line-range repository edit such as replace_range, and confirm git diff "
            "shows the intended source file before verification."
        ),
    }


def _extract_verification_environment_failure_diagnostic(text: str) -> dict[str, Any] | None:
    if not _PRE_SUBMIT_ENVIRONMENT_FAILURE_PATTERN.search(text):
        return None
    excerpt = _extract_environment_failure_excerpt(text)
    environment_failure_kind = _classify_environment_failure_kind(text)
    return _normalize_agent_diagnostic({
        "kind": "verification_environment_failure",
        "message": "Local verification failed before running tests because the environment is incomplete.",
        "failure_excerpt": excerpt,
        "environment_failure_kind": environment_failure_kind,
        "missing_module": _extract_missing_module_name(text),
        "command_excerpt": _extract_command_excerpt_before_failure(text),
        "invariant": (
            "Do not repeatedly rerun an unavailable verification command before editing. "
            "First create the required source diff, then run only checks that can execute "
            "in the current checkout or report the dependency blocker."
        ),
    })


def _extract_final_before_tool_results_protocol_diagnostic(text: str) -> dict[str, Any] | None:
    has_structured_diagnostic = _has_structured_final_before_tool_results_protocol_diagnostic(text)
    has_salvaged_same_turn_final = bool(_AUTOCODE_SALVAGED_TOOL_FINAL_EVENT_PATTERN.search(text))
    candidates = _iter_json_object_candidates(text)
    for index, (start, _end, payload, _raw) in enumerate(candidates):
        if not _is_tool_payload(payload):
            continue
        for next_start, next_end, next_payload, next_raw in candidates[index + 1:]:
            if next_start - start > 2000:
                break
            between = text[_end:next_start]
            if _PROTOCOL_TURN_BOUNDARY_PATTERN.search(between):
                break
            if _is_final_like_payload(next_payload):
                if (
                    has_salvaged_same_turn_final
                    and not has_structured_diagnostic
                ):
                    continue
                excerpt = _compact_excerpt(
                    text[start:next_end] or f"{_raw} {next_raw}",
                    max_chars=500,
                )
                return _build_final_before_tool_results_protocol_diagnostic(
                    text,
                    raw_excerpt=excerpt,
                )
    return None


def _has_structured_final_before_tool_results_protocol_diagnostic(text: str) -> bool:
    for line in text.splitlines():
        marker = "DIAGNOSTIC_JSON:"
        if marker not in line:
            continue
        payload = line.split(marker, 1)[1].strip()
        if not payload:
            continue
        try:
            diagnostic = json.loads(payload)
        except json.JSONDecodeError:
            continue
        if (
            isinstance(diagnostic, dict)
            and diagnostic.get("kind") == "final_before_tool_results_protocol_error"
        ):
            return True
    return False


def _build_final_before_tool_results_protocol_diagnostic(
    text: str,
    *,
    raw_excerpt: str | None = None,
) -> dict[str, Any]:
    excerpt = raw_excerpt or _extract_final_before_tool_results_protocol_excerpt(text)
    return _normalize_agent_diagnostic({
        "kind": "final_before_tool_results_protocol_error",
        "message": (
            "The assistant emitted a final/summary payload in the same response as "
            "tool action payloads, before tool results were available."
        ),
        "raw_excerpt": excerpt,
        "invariant": (
            "Do not emit final/summary content in the same response as tool calls. "
            "Request the tool call(s), wait for their results, then continue with edits "
            "or final only after the results are observed."
        ),
    })


def _iter_json_object_candidates(text: str) -> list[tuple[int, int, dict[str, Any], str]]:
    candidates: list[tuple[int, int, dict[str, Any], str]] = []
    index = 0
    while index < len(text):
        if text[index] != "{":
            index += 1
            continue
        end = _find_balanced_json_object_end(text, index)
        if end is None:
            index += 1
            continue
        raw = text[index:end]
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            index += 1
            continue
        if isinstance(payload, dict):
            candidates.append((index, end, payload, raw))
        index = end
    return candidates


def _find_balanced_json_object_end(text: str, start: int) -> int | None:
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
                continue
            if char == "\\":
                escaped = True
                continue
            if char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
            continue
        if char == "{":
            depth += 1
            continue
        if char == "}":
            depth -= 1
            if depth == 0:
                return index + 1
    return None


def _is_tool_payload(payload: dict[str, Any]) -> bool:
    payload_type = str(payload.get("type") or "").strip().lower()
    return payload_type == "tool"


def _is_final_like_payload(payload: dict[str, Any]) -> bool:
    payload_type = str(payload.get("type") or "").strip().lower()
    if payload_type == "final":
        return True
    if payload_type == "tool":
        return False
    return isinstance(payload.get("summary"), str)


def _extract_final_before_tool_results_protocol_excerpt(text: str) -> str:
    match = _FINAL_BEFORE_TOOL_RESULTS_PROTOCOL_PATTERN.search(text)
    if match:
        return _compact_excerpt(match.group(0), max_chars=500)
    return _compact_excerpt(text, max_chars=500)


def _extract_environment_failure_excerpt(text: str) -> str:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if not _PRE_SUBMIT_ENVIRONMENT_FAILURE_PATTERN.search(line):
            continue
        start = max(0, index - 2)
        end = min(len(lines), index + 3)
        excerpt = " ".join(part.strip() for part in lines[start:end] if part.strip())
        return _compact_excerpt(excerpt, max_chars=240)
    return ""


def _extract_missing_module_name(text: str) -> str:
    match = _MISSING_MODULE_PATTERN.search(text)
    if not match:
        return ""
    return match.group(1).strip()


def _extract_command_excerpt_before_failure(text: str) -> str:
    failure_match = _PRE_SUBMIT_ENVIRONMENT_FAILURE_PATTERN.search(text)
    search_text = text[:failure_match.start()] if failure_match else text
    matches = list(_COMMAND_BLOCK_PATTERN.finditer(search_text))
    if not matches:
        return ""
    return _compact_excerpt(matches[-1].group("command").strip(), max_chars=180)


def _extract_failed_summary_patch_acceptance_errors(summary: str | None) -> list[str]:
    if not summary:
        return []

    errors: list[str] = []
    syntax_pattern = re.compile(
        r"Python syntax validation failed for:\s*(?P<detail>.*?)(?="
        r"\.\s+(?:Before producing|Pay particular|For implementation-file|Use a surgical retry|Keep the next diff|Do not move code|Produce a new patch)|"
        r"\n|$)",
        re.IGNORECASE | re.DOTALL,
    )
    for match in syntax_pattern.finditer(summary):
        detail = re.sub(r"\s+", " ", match.group("detail")).strip().rstrip(".")
        if detail:
            errors.append(f"python_syntax_error: {detail}")

    return _dedupe_strings(errors)


def _extract_edit_apply_excerpt(text: str) -> str:
    lines = text.splitlines()
    interesting = (
        "SUGGESTED_REPLACE_RANGE_CANDIDATE",
        "Exact-string patching is brittle",
        "patch did not apply",
        "apply_patch misses",
        "replace_range",
    )
    excerpts: list[str] = []
    for index, line in enumerate(lines):
        if not any(token.lower() in line.lower() for token in interesting):
            continue
        if _is_wrapper_retry_feedback_noise_line(line):
            continue
        start = max(0, index - 2)
        end = min(len(lines), index + 5)
        for item in lines[start:end]:
            text_item = item.strip()
            if text_item and not _is_wrapper_retry_feedback_noise_line(text_item):
                excerpts.append(text_item)
        break
    return _compact_excerpt(" ".join(excerpts), max_chars=360)


def _normalize_agent_diagnostic(diagnostic: dict[str, Any]) -> dict[str, Any]:
    kind = str(diagnostic.get("kind") or "").strip()
    if kind == "serial_tool_batch_truncated":
        return {
            "kind": kind,
            "executed_count": _coerce_int(diagnostic.get("executed_count")),
            "total_count": _coerce_int(diagnostic.get("total_count")),
            "reason": str(diagnostic.get("reason") or "").strip(),
            "executed_tools": _coerce_string_list(diagnostic.get("executed_tools")),
            "remaining_tools": _coerce_string_list(diagnostic.get("remaining_tools")),
        }
    if kind == "windows_shell_heredoc_unsupported":
        return {
            "kind": kind,
            "message": str(diagnostic.get("message") or "<< was unexpected at this time.").strip(),
            "command_excerpt": str(diagnostic.get("command_excerpt") or "").strip(),
            "invariant": str(diagnostic.get("invariant") or "").strip(),
        }
    if kind == "shell_write_intent_without_effect":
        return {
            "kind": kind,
            "message": str(diagnostic.get("message") or "").strip(),
            "command_excerpt": str(diagnostic.get("command_excerpt") or "").strip(),
            "write_intent_signals": _coerce_string_list(diagnostic.get("write_intent_signals")),
            "observed_paths": _coerce_string_list(diagnostic.get("observed_paths")),
            "invariant": str(diagnostic.get("invariant") or "").strip(),
        }
    if kind == "tool_output_truncated":
        return {
            "kind": kind,
            "tool_name": str(diagnostic.get("tool_name") or "").strip(),
            "output_name": str(diagnostic.get("output_name") or "").strip(),
            "path": str(diagnostic.get("path") or "").strip(),
            "command_excerpt": str(diagnostic.get("command_excerpt") or "").strip(),
            "requested_range": str(diagnostic.get("requested_range") or "").strip(),
            "original_chars": _coerce_int(diagnostic.get("original_chars")),
            "returned_chars": _coerce_int(diagnostic.get("returned_chars")),
            "original_lines": _coerce_int(diagnostic.get("original_lines")),
            "returned_lines": _coerce_int(diagnostic.get("returned_lines")),
            "limit_chars": _coerce_int(diagnostic.get("limit_chars")),
            "limit_lines": _coerce_int(diagnostic.get("limit_lines")),
            "message": str(diagnostic.get("message") or "").strip(),
            "invariant": str(diagnostic.get("invariant") or "").strip(),
        }
    if kind == "edit_apply_without_effect":
        return {
            "kind": kind,
            "message": str(diagnostic.get("message") or "").strip(),
            "command_excerpt": str(diagnostic.get("command_excerpt") or "").strip(),
            "invariant": str(diagnostic.get("invariant") or "").strip(),
        }
    if kind == "verification_environment_failure":
        return {
            "kind": kind,
            "message": str(diagnostic.get("message") or "").strip(),
            "failure_excerpt": str(diagnostic.get("failure_excerpt") or "").strip(),
            "environment_failure_kind": str(
                diagnostic.get("environment_failure_kind") or ""
            ).strip(),
            "missing_module": str(diagnostic.get("missing_module") or "").strip(),
            "command_excerpt": str(diagnostic.get("command_excerpt") or "").strip(),
            "invariant": str(diagnostic.get("invariant") or "").strip(),
        }
    if kind == "final_before_tool_results_protocol_error":
        return {
            "kind": kind,
            "message": str(diagnostic.get("message") or "").strip(),
            "raw_excerpt": str(diagnostic.get("raw_excerpt") or "").strip(),
            "invariant": str(diagnostic.get("invariant") or "").strip(),
        }
    if kind == "recovery_request_transport_failure":
        return {
            "kind": kind,
            "source": str(diagnostic.get("source") or "").strip(),
            "gate": str(diagnostic.get("gate") or "").strip(),
            "diagnosticKind": str(diagnostic.get("diagnosticKind") or "").strip(),
            "action": str(diagnostic.get("action") or "").strip(),
            "trigger": str(diagnostic.get("trigger") or "").strip(),
            "blockedTool": str(diagnostic.get("blockedTool") or "").strip(),
        }
    return diagnostic


def _coerce_int(value: Any) -> int | None:
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _coerce_non_negative_int(value: Any) -> int:
    coerced = _coerce_int(value)
    if coerced is None or coerced < 0:
        return 0
    return coerced


def _dedupe_agent_diagnostics(diagnostics: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for diagnostic in diagnostics:
        merged = False
        for index, existing in enumerate(result):
            if (
                _same_batch_truncation_diagnostic(existing, diagnostic)
                or _same_compressible_agent_diagnostic(existing, diagnostic)
            ):
                result[index] = _prefer_more_complete_diagnostic(existing, diagnostic)
                merged = True
                break
        if merged:
            continue
        key = json.dumps(diagnostic, sort_keys=True, ensure_ascii=False)
        if key in seen:
            continue
        seen.add(key)
        result.append(diagnostic)
    return result


def _same_batch_truncation_diagnostic(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return (
        left.get("kind") == "serial_tool_batch_truncated"
        and right.get("kind") == "serial_tool_batch_truncated"
        and left.get("executed_count") == right.get("executed_count")
        and left.get("total_count") == right.get("total_count")
        and str(left.get("reason") or "").strip().lower()
        == str(right.get("reason") or "").strip().lower()
    )


def _same_compressible_agent_diagnostic(left: dict[str, Any], right: dict[str, Any]) -> bool:
    kind = left.get("kind")
    if kind != right.get("kind") or kind not in _COMPRESSIBLE_AGENT_DIAGNOSTIC_KINDS:
        return False
    if kind == "verification_environment_failure":
        left_environment_kind = str(left.get("environment_failure_kind") or "").strip().lower()
        right_environment_kind = str(right.get("environment_failure_kind") or "").strip().lower()
        if (
            left_environment_kind
            and right_environment_kind
            and left_environment_kind != right_environment_kind
        ):
            return False
        left_module = str(left.get("missing_module") or "").strip().lower()
        right_module = str(right.get("missing_module") or "").strip().lower()
        if left_module and right_module and left_module != right_module:
            return False
    return True


def _prefer_more_complete_diagnostic(
    left: dict[str, Any],
    right: dict[str, Any],
) -> dict[str, Any]:
    if (
        left.get("kind") == "verification_environment_failure"
        and right.get("kind") == "verification_environment_failure"
    ):
        return _merge_nonempty_diagnostic_fields(left, right)
    return right if _diagnostic_completeness_score(right) > _diagnostic_completeness_score(left) else left


def _merge_nonempty_diagnostic_fields(
    left: dict[str, Any],
    right: dict[str, Any],
) -> dict[str, Any]:
    preferred, fallback = (
        (right, left)
        if _diagnostic_completeness_score(right) > _diagnostic_completeness_score(left)
        else (left, right)
    )
    merged = dict(preferred)
    for key, value in fallback.items():
        if _diagnostic_value_is_present(merged.get(key)):
            continue
        if _diagnostic_value_is_present(value):
            merged[key] = value
    return merged


def _diagnostic_value_is_present(value: Any) -> bool:
    return value is not None and value != "" and value != [] and value != {}


def _diagnostic_completeness_score(diagnostic: dict[str, Any]) -> int:
    score = 0
    for key, value in diagnostic.items():
        if not _diagnostic_value_is_present(value):
            continue
        score += 1
        if isinstance(value, list):
            score += len(value)
    return score


def _format_agent_diagnostic_retry_feedback(diagnostics: list[dict[str, Any]]) -> list[str]:
    lines: list[str] = []
    for diagnostic in diagnostics:
        kind = diagnostic.get("kind")
        if kind == "windows_shell_heredoc_unsupported":
            command_excerpt = str(diagnostic.get("command_excerpt") or "").strip()
            lines.append(
                "The previous attempt used Unix heredoc syntax in a Windows/PowerShell shell "
                "and failed with `<< was unexpected at this time.`"
            )
            if command_excerpt:
                lines.append(f"Failed command excerpt: {command_excerpt}")
            lines.append(
                "Next attempt invariant: do not use `python - <<'PY'`, `cat <<EOF`, or other "
                "Unix heredocs in this Windows shell. Use repository edit tools such as "
                "`replace_range`, `write_file`, or `apply_patch`, or use a Windows-safe command."
            )
            lines.append(
                "Next attempt order: do not spend more steps on shell-based file reads or shell-embedded "
                "Python snippets. Use one narrow `read_file` range or targeted `grep` to get exact lines, "
                "then edit with `replace_range`/`write_file`/`apply_patch` and confirm `git diff --name-only`."
            )
        elif kind == "shell_write_intent_without_effect":
            command_excerpt = str(diagnostic.get("command_excerpt") or "").strip()
            signals = _coerce_string_list(diagnostic.get("write_intent_signals"))
            observed_paths = _coerce_string_list(diagnostic.get("observed_paths"))
            lines.append(
                "The previous attempt ran a shell command that looked like it intended to modify "
                "workspace files, but AutoCode observed no content changes and the wrapper exported "
                "no repository diff."
            )
            if command_excerpt:
                lines.append(f"Write-intent shell command excerpt: {command_excerpt}")
            if signals:
                lines.append("Write-intent signals: " + ", ".join(signals[:8]) + ".")
            if observed_paths:
                lines.append("Observed mutation paths without content diff: " + ", ".join(observed_paths[:8]) + ".")
            lines.append(
                "Next attempt invariant: do not use shell commands to modify files after "
                "a no-diff shell-write run. Use repository edit tools such as `replace_range`, "
                "`write_file`, or `apply_patch` for every required file, then inspect "
                "`git diff --name-only` before verification and final."
            )
        elif kind == "serial_tool_batch_truncated":
            executed_count = diagnostic.get("executed_count")
            total_count = diagnostic.get("total_count")
            reason = str(diagnostic.get("reason") or "unknown").strip()
            executed_tools = _coerce_string_list(diagnostic.get("executed_tools"))
            remaining_tools = _coerce_string_list(diagnostic.get("remaining_tools"))
            count_text = (
                f"{executed_count}/{total_count}"
                if executed_count is not None and total_count is not None
                else "a prefix of the requested"
            )
            lines.append(
                "The previous attempt emitted a serial tool batch that was truncated before "
                f"all requested tools ran: executed {count_text}; reason: {reason}."
            )
            if remaining_tools:
                lines.append("Unexecuted tool kinds included: " + ", ".join(remaining_tools[:8]) + ".")
            if _is_read_or_output_heavy_tool_prefix(executed_tools):
                lines.append(
                    "The executed prefix was dominated by read/search/output tools "
                    f"({', '.join(executed_tools[:8])}); treat this as a context/budget issue, "
                    "switch to targeted reads, and edit the required files before more exploration."
                )
            if "productive step budget" in reason.lower():
                lines.append(
                    "Next attempt invariant: complete the required-file edits earlier and keep each "
                    "tool batch small enough for the remaining step budget; do not defer required "
                    "file edits until after broad exploration."
                )
            else:
                lines.append(
                    "Next attempt invariant: split large tool batches into at most three serial "
                    "tool calls and wait for their results before emitting more tools."
                )
        elif kind == "tool_output_truncated":
            tool_name = str(diagnostic.get("tool_name") or "tool").strip() or "tool"
            output_name = str(diagnostic.get("output_name") or "output").strip() or "output"
            original_lines = diagnostic.get("original_lines")
            returned_lines = diagnostic.get("returned_lines")
            original_chars = diagnostic.get("original_chars")
            returned_chars = diagnostic.get("returned_chars")
            path = str(diagnostic.get("path") or "").strip()
            requested_range = str(diagnostic.get("requested_range") or "").strip()
            command_excerpt = str(diagnostic.get("command_excerpt") or "").strip()
            lines.append(
                f"The previous attempt received truncated {tool_name} {output_name}; this means "
                "the tool returned a partial result, not that the result was missing."
            )
            if original_lines is not None and returned_lines is not None:
                lines.append(
                    f"Output budget: returned {returned_lines}/{original_lines} lines."
                )
            elif original_chars is not None and returned_chars is not None:
                lines.append(
                    f"Output budget: returned {returned_chars}/{original_chars} characters."
                )
            if path:
                detail = f"Path: {path}"
                if requested_range:
                    detail += f" ({requested_range})"
                lines.append(detail + ".")
            elif command_excerpt:
                lines.append(f"Command excerpt: {command_excerpt}.")
            lines.append(
                "Next attempt invariant: do not abandon editing because the transcript was "
                "truncated. Use smaller read_file ranges, narrower grep patterns/globs, or concise "
                "shell commands, then produce required-file diffs before further broad reads."
            )
            if tool_name.lower() in {"read_file", "shell"}:
                lines.append(
                    "Next attempt order: use `grep` to locate the exact symbol or failing helper "
                    "first, reread only the enclosing function/helper or test block, and do not "
                    "repeat another full-file dump before editing."
                )
        elif kind == "edit_apply_without_effect":
            command_excerpt = str(diagnostic.get("command_excerpt") or "").strip()
            lines.append(
                "The previous attempt reached an edit/apply mismatch: the intended source change "
                "did not become a repository diff."
            )
            if command_excerpt:
                lines.append(f"Edit/apply diagnostic excerpt: {command_excerpt}")
            lines.append(
                "Next attempt invariant: do not stop after an exact-string or line-ending mismatch. "
                "Do not retry the same exact-string patch. The next tool turn should be a "
                "repository edit, preferably a line-range edit such as `replace_range` using "
                "the displayed candidate range and exact indentation. Do not include a final/"
                "summary payload in the same response as that edit; wait for the edit result, "
                "then confirm `git diff --name-only` includes the intended source file before "
                "running verification or finalizing."
            )
        elif kind == "verification_environment_failure":
            failure_excerpt = str(diagnostic.get("failure_excerpt") or "").strip()
            environment_failure_kind = str(
                diagnostic.get("environment_failure_kind") or ""
            ).strip()
            missing_module = str(diagnostic.get("missing_module") or "").strip()
            command_excerpt = str(diagnostic.get("command_excerpt") or "").strip()
            lines.append(
                "The previous attempt's local verification failed during import/collection because "
                "the checkout environment was incomplete, not because the source patch was proven wrong."
            )
            if environment_failure_kind == "docker_image_missing":
                lines.append(
                    "The configured SWE-bench Docker image is unavailable in this environment."
                )
            elif environment_failure_kind == "docker_daemon_unavailable":
                lines.append(
                    "The configured pre-submit Docker daemon is unavailable in this environment."
                )
            elif environment_failure_kind == "docker_cli_missing":
                lines.append(
                    "The configured pre-submit Docker CLI is unavailable in this environment."
                )
            if missing_module:
                lines.append(f"Missing dependency/module: {missing_module}.")
            if failure_excerpt:
                lines.append(f"Environment failure excerpt: {failure_excerpt}")
            if command_excerpt:
                lines.append(f"Unavailable verification command: {command_excerpt}")
            lines.append(
                "Next attempt invariant: do not rerun the same unavailable verification command before "
                "editing. First produce a non-empty source diff with repository edit tools, inspect "
                "`git diff --name-only`, then run only an available narrow check or report the dependency "
                "blocker after the source diff exists."
            )
        elif kind == "final_before_tool_results_protocol_error":
            raw_excerpt = str(diagnostic.get("raw_excerpt") or "").strip()
            lines.append(
                "The previous attempt mixed tool action payloads with a final/summary payload in the "
                "same assistant response, before the requested tool results were available."
            )
            if raw_excerpt:
                lines.append(
                    "Protocol diagnostic summary: "
                    + _summarize_protocol_diagnostic_excerpt(raw_excerpt)
                )
            lines.append(
                "Next attempt invariant: do not emit final/summary content in the same response "
                "as tool calls. Request at most three tool calls, wait for their results, then "
                "use repository edit tools to create a non-empty diff and inspect "
                "`git diff --name-only` before verification or final."
            )
        elif kind == "layout_semantic_closure_gap":
            observed_status = str(diagnostic.get("observed_status") or "").strip()
            read_file_paths = _coerce_string_list(diagnostic.get("read_file_paths"))
            python_symbol_reads = _coerce_dict_list(diagnostic.get("python_symbol_reads"))
            lines.append(
                "The previous attempt treated this like a layout-affecting option task, but "
                "the observed repository reads still did not show closure beyond the option "
                "entry point."
            )
            if observed_status == "single_read_target_only":
                lines.append("Observed status: only observed one read target before editing.")
            elif observed_status == "no_layout_read_evidence":
                lines.append("Observed status: no qualifying read_file evidence was captured before editing.")
            if read_file_paths:
                lines.append("Observed read targets: " + ", ".join(read_file_paths[:8]) + ".")
            if python_symbol_reads:
                symbol_summaries = [
                    f"{entry.get('path')}::{entry.get('symbol')}"
                    for entry in python_symbol_reads[:6]
                    if entry.get("path") and entry.get("symbol")
                ]
                if symbol_summaries:
                    lines.append("Observed Python symbol reads: " + ", ".join(symbol_summaries) + ".")
            lines.append(
                "Next attempt invariant: before editing, inspect both the option entry point "
                "and at least one downstream reader, consumer, or test that depends on the "
                "affected row/column offsets, ordering, or emitted shape."
            )
        elif kind == "multi_entry_api_closure_gap":
            observed_status = str(diagnostic.get("observed_status") or "").strip()
            distinct_read_targets = _coerce_string_list(diagnostic.get("distinct_read_targets"))
            test_related_read_targets = _coerce_string_list(
                diagnostic.get("test_related_read_targets")
            )
            lines.append(
                "The previous attempt treated this like a multi-entry API or behavior-matrix "
                "task, but the observed repository reads still did not show sibling-form closure."
            )
            if observed_status == "single_form_only":
                lines.append("Observed status: single observed form before editing.")
            elif observed_status == "no_multi_form_read_evidence":
                lines.append("Observed status: no qualifying multi-form read evidence was captured before editing.")
            if distinct_read_targets:
                lines.append(
                    "Observed read targets: " + ", ".join(distinct_read_targets[:8]) + "."
                )
            if test_related_read_targets:
                lines.append(
                    "Observed test-related targets: " + ", ".join(test_related_read_targets[:8]) + "."
                )
            lines.append(
                "Next attempt invariant: inspect the fixed form plus sibling entry forms that "
                "should honor the same semantic contract, such as list/array/scalar or "
                "singular/plural variants, before editing."
            )
        elif kind == "round_trip_contract_observability_gap":
            observed_status = str(diagnostic.get("observed_status") or "").strip()
            format_name = str(diagnostic.get("format") or "").strip()
            option_name = str(diagnostic.get("option_name") or "").strip()
            option_values = _coerce_string_list(diagnostic.get("option_values"))
            expected_symbols = _coerce_string_list(diagnostic.get("expected_symbols"))
            observed_symbols = _coerce_string_list(diagnostic.get("observed_symbols"))
            option_text = (
                f"{option_name}=[{', '.join(option_values)}]"
                if option_name and option_values
                else option_name or "the same option"
            )
            lines.append(
                f"The previous attempt carried a round-trip contract for `{format_name}` with `{option_text}`, but did not yet show both parse-side and emit-side live symbol reads."
            )
            if observed_status == "single_path_only":
                lines.append("Observed status: only one of the expected parse/emit live paths was read.")
            elif observed_status == "no_symbol_read_evidence":
                lines.append("Observed status: no expected parse/emit live symbol read evidence was captured.")
            if expected_symbols:
                lines.append("Expected live symbols: " + ", ".join(expected_symbols[:6]) + ".")
            if observed_symbols:
                lines.append("Observed live symbols: " + ", ".join(observed_symbols[:6]) + ".")
            lines.append(
                "Next attempt invariant: reread both the parse-side and emit-side live symbol bodies for the same option before or during the edit, but do not block progress solely on this observability gap."
            )
    return lines


def _is_read_or_output_heavy_tool_prefix(tools: list[str]) -> bool:
    if len(tools) < 2:
        return False
    low_context_tools = {
        "read_file",
        "grep",
        "list_files",
        "repo_overview",
        "repo_projects",
        "repo_neighbors",
        "repo_dependency_path",
        "repo_impact",
        "repo_external_dependency",
        "repo_symbols",
        "repo_symbol_graph",
        "repo_symbol_references",
        "shell",
    }
    return all(tool in low_context_tools for tool in tools)


def _summarize_protocol_diagnostic_excerpt(raw_excerpt: str) -> str:
    payloads = _iter_json_object_candidates(raw_excerpt)
    if payloads:
        sequence: list[str] = []
        for _start, _end, payload, _raw in payloads[:4]:
            payload_type = str(payload.get("type") or "").strip().lower()
            if payload_type == "tool":
                tool = str(payload.get("tool") or "tool").strip() or "tool"
                args = payload.get("args")
                path = ""
                if isinstance(args, dict):
                    path = str(args.get("path") or "").strip()
                item = f"tool:{tool}"
                if path:
                    item += f"({path})"
                sequence.append(item)
            elif _is_final_like_payload(payload):
                sequence.append("final/summary")
            elif payload_type:
                sequence.append(payload_type)
            else:
                sequence.append("json-payload")
        if len(payloads) > len(sequence):
            sequence.append("...")
        return "mixed payload sequence " + " -> ".join(sequence)

    redacted = _redact_json_content_fields(raw_excerpt)
    redacted = redacted.replace("\\n", " ")
    return _compact_excerpt(redacted, max_chars=220)


def _redact_json_content_fields(text: str) -> str:
    return _JSON_CONTENT_FIELD_PATTERN.sub('"content":"..."', text)


def _has_step_budget_batch_truncation(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "serial_tool_batch_truncated"
        and "productive step budget" in str(diagnostic.get("reason") or "").lower()
        for diagnostic in diagnostics
    )


def _has_item_limit_batch_truncation(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "serial_tool_batch_truncated"
        and "item limit" in str(diagnostic.get("reason") or "").lower()
        for diagnostic in diagnostics
    )


def _has_windows_heredoc_failure(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "windows_shell_heredoc_unsupported"
        for diagnostic in diagnostics
    )


def _has_shell_write_intent_without_effect(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "shell_write_intent_without_effect"
        for diagnostic in diagnostics
    )


def _has_edit_apply_without_effect(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "edit_apply_without_effect"
        for diagnostic in diagnostics
    )


def _has_verification_environment_failure(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "verification_environment_failure"
        for diagnostic in diagnostics
    )


def _has_tool_output_truncation(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "tool_output_truncated"
        for diagnostic in diagnostics
    )


def _has_final_before_tool_results_protocol_error(diagnostics: list[dict[str, Any]]) -> bool:
    return any(
        diagnostic.get("kind") == "final_before_tool_results_protocol_error"
        for diagnostic in diagnostics
    )


def _append_retry_feedback(
    task: str,
    feedback: str,
    *,
    structured_retry_target: dict[str, Any] | None = None,
) -> str:
    if not feedback and structured_retry_target is None:
        return task
    sections: list[str] = [task.rstrip()]
    if structured_retry_target is not None:
        sections.append("Wrapper structured retry target:")
        sections.append(
            "WRAPPER_STRUCTURED_RETRY_TARGET_JSON: "
            + json.dumps(structured_retry_target, ensure_ascii=False, separators=(",", ":"))
        )
    if feedback:
        sections.append("Wrapper retry feedback:")
        sections.append(feedback.strip())
    return "\n\n".join(section for section in sections if section.strip()) + "\n"


def _build_retry_feedback(outcome: AttemptOutcome) -> str:
    lines: list[str] = []
    agent_diagnostic_lines = _format_agent_diagnostic_retry_feedback(
        _select_agent_diagnostics_for_retry(
            outcome.agent_diagnostics,
            patch_acceptance_errors=outcome.patch_acceptance_errors,
        )
    )
    if outcome.patch_acceptance_errors:
        if outcome.patch_text.strip():
            lines.append(
                "The previous attempt produced a patch that failed wrapper patch-acceptance checks."
            )
        else:
            lines.append(
                "The previous attempt did not produce any repository diff, so wrapper "
                "patch-acceptance checks still failed."
            )
        has_syntax_error = False
        has_boundary_error = False
        has_local_assignment_guard_error = False
        missing_required_files: list[str] = []
        removed_definitions: list[str] = []
        duplicated_live_block_details: list[str] = []
        test_syntax_error_files: list[str] = []
        test_literal_boundary_syntax_error_files: list[str] = []
        implementation_syntax_error_files: list[str] = []
        control_flow_boundary_syntax_error_files: list[str] = []
        docstring_live_code_boundary_details = _collect_docstring_live_code_boundary_details(
            outcome.patch_acceptance_errors,
        )
        changed_implementation_files = _changed_python_implementation_files(
            outcome.patch_changed_files
        )
        large_implementation_hunk_files = _large_python_implementation_hunk_files(
            outcome.patch_text,
            changed_files=outcome.patch_changed_files,
        )
        docstring_boundary_hunk_files = _docstring_boundary_hunk_files(
            outcome.patch_text,
            changed_files=outcome.patch_changed_files,
        )
        function_boundary_hunk_files = _function_boundary_hunk_files(
            outcome.patch_text,
            changed_files=outcome.patch_changed_files,
        )
        for error in outcome.patch_acceptance_errors:
            if error.startswith("no_credible_source_diff:"):
                rejected = error.split(":", 1)[1].strip()
                lines.append(f"Patch produced no credible source diff: {rejected}.")
                lines.append(
                    "The exported diff only touched generated/cache/archive noise or otherwise "
                    "failed to create an auditable live-file change, so the wrapper rejected it."
                )
                lines.append(
                    "Next attempt order: reread the exact target file or symbol, use a line-range "
                    "repository edit such as `replace_range` in a live source/test file, and "
                    "confirm `git diff --name-only` shows that file before verification."
                )
            elif error.startswith("patch_without_write_tool_provenance:"):
                detail = error.split(":", 1)[1].strip()
                changed_text, evidence_text = _split_patch_provenance_error_detail(detail)
                lines.append(
                    "Patch provenance check failed: exported diff changed "
                    f"{changed_text}, but same-session write-tool evidence was "
                    f"{evidence_text or '<none>'}."
                )
                lines.append(
                    "The wrapper reset the workspace before retry. Next attempt must "
                    "create the source diff with an auditable repository edit tool "
                    "such as `replace_range`, `apply_patch`, or `write_file`; inspect "
                    "`git diff --name-only` only after that write succeeds."
                )
            elif error.startswith("missing_required_changed_files:"):
                missing = error.split(":", 1)[1].strip()
                missing_required_files.extend(_split_error_values(missing))
                lines.append(f"Missing required changed files: {missing}.")
                lines.append(
                    "Treat the required changed files as a hard invariant: every listed file "
                    "must have a non-empty diff before the semantic fix can be accepted."
                )
                lines.append(
                    "Next attempt order: first produce a minimal non-empty diff in every required "
                    "file, then refine the semantic fix and run the smallest relevant verification."
                )
            elif error.startswith("layout_semantic_closure_gap:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The patch did not satisfy the layout-affecting option closure gate: "
                    f"{detail}."
                )
                lines.append(
                    "Before the next patch is acceptable, inspect both the option entry point "
                    "and at least one downstream reader, consumer, or test that depends on the "
                    "affected row/column offsets, ordering, or emitted shape."
                )
            elif error.startswith("multi_entry_api_closure_gap:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The patch did not satisfy the multi-entry API closure gate: "
                    f"{detail}."
                )
                lines.append(
                    "Before the next patch is acceptable, inspect the fixed form plus sibling "
                    "entry forms that should honor the same semantic contract, such as "
                    "list/array/scalar or singular/plural variants."
                )
            elif error.startswith("removed_python_definitions:"):
                removed = error.split(":", 1)[1].strip()
                removed_definitions.extend(_split_error_values(removed))
                lines.append(
                    "The patch removed existing Python class/function definitions without "
                    f"adding same-named replacements: {removed}."
                )
            elif error.startswith("moved_python_definitions:"):
                has_boundary_error = True
                moved = error.split(":", 1)[1].strip()
                lines.append(
                    "The patch moved existing Python definitions across their original "
                    f"qualified AST boundary: {moved}."
                )
            elif error.startswith("missing_python_definitions:"):
                has_boundary_error = True
                missing_definitions = error.split(":", 1)[1].strip()
                removed_definitions.extend(_split_error_values(missing_definitions))
                lines.append(
                    "The patch no longer contains existing Python definitions at their original "
                    f"qualified AST path: {missing_definitions}."
                )
            elif error.startswith("removed_local_assignment_with_later_use:"):
                has_local_assignment_guard_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff removed or moved a simple local assignment that "
                    f"later code in the same function still relies on: {detail}."
                )
            elif error.startswith("rewrote_local_assignment_cluster:"):
                has_local_assignment_guard_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff rewrote a local setup-assignment cluster that "
                    f"later code in the same function still depends on: {detail}."
                )
                lines.append(
                    "Keep local setup assignments in place when they feed later parsing or "
                    "classification logic. Do not replace a whole regex/setup block just to "
                    "change one downstream branch."
                )
            elif error.startswith("non_live_implementation_change:"):
                has_boundary_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff only changed non-live Python text and did not "
                    f"modify executable code: {detail}."
                )
                lines.append(
                    "If the task requires behavioral changes, edit the live implementation "
                    "body after the existing docstring/comment block instead of rewriting "
                    "example text, comments, or other non-executable text."
                )
            elif error.startswith("duplicated_live_implementation_block:"):
                has_boundary_error = True
                detail = error.split(":", 1)[1].strip()
                duplicated_live_block_details.append(detail)
                lines.append(
                    "The implementation diff inserted a new live assignment block but left "
                    f"the stale live block immediately after it unchanged: {detail}."
                )
                lines.append(
                    "Treat this as an edit/apply mismatch rather than a completed fix. "
                    "Replace the stale block instead of stacking a second assignment block "
                    "in front of it."
                )
            elif error.startswith("stale_assignment_override:"):
                has_local_assignment_guard_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff added a replacement assignment but left a later "
                    f"stale assignment to the same target live: {detail}."
                )
                lines.append(
                    "Next attempt order: inspect `git diff --function-context` for that "
                    "scope and replace or remove the stale downstream assignment instead of "
                    "stacking a new assignment above it."
                )
            elif error.startswith("removed_python_decorator:"):
                has_boundary_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff removed an existing decorator from an unchanged "
                    f"Python definition: {detail}."
                )
                lines.append(
                    "Next attempt invariant: preserve decorators and definition headers unless "
                    "the task explicitly requires changing that decorator contract."
                )
            elif error.startswith("missing_internal_import_symbol:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff added an import from a repository module, but the "
                    f"imported symbol is not exported there: {detail}."
                )
                lines.append(
                    "Next attempt order: read the target module or search for the real helper "
                    "before adding imports; do not import plausible names from memory."
                )
            elif error.startswith("missing_diff_content_inspection_after_edit_recovery:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The previous attempt recovered from an edit/apply mismatch but only "
                    f"showed changed-file presence, not the actual content diff: {detail}."
                )
                lines.append(
                    "Next attempt invariant: after the line-range edit succeeds, inspect "
                    "`git diff --function-context -- <changed file>` or an equivalent "
                    "content diff before verification or final."
                )
            elif error.startswith("constructor_signature_missing_claimed_kwargs:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The patch claimed new constructor keyword support in text, but the live "
                    f"`__init__` signature still does not accept those kwargs: {detail}."
                )
                lines.append(
                    "If you are adding constructor/API support, modify the real `__init__` "
                    "definition/body and rerun the smallest direct call or targeted test before "
                    "finalizing."
                )
            elif error.startswith("python_syntax_error:"):
                has_syntax_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(f"Python syntax validation failed for: {detail}.")
                syntax_file = _extract_python_syntax_error_file(error)
                if _is_python_test_file(syntax_file):
                    test_syntax_error_files.append(syntax_file)
                    if _syntax_error_likely_test_literal_boundary(error):
                        test_literal_boundary_syntax_error_files.append(syntax_file)
                elif _is_python_implementation_file(syntax_file):
                    implementation_syntax_error_files.append(syntax_file)
                    if _syntax_error_likely_control_flow_boundary(error):
                        control_flow_boundary_syntax_error_files.append(syntax_file)
            elif error.startswith("pre_submit_verification_failed:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "Wrapper pre-submit verification failed: "
                    f"{_format_pre_submit_retry_failure(detail)}."
                )
            elif error.startswith("oracle_rule_verification_failed:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "Wrapper oracle-rule verification failed: "
                    f"{_format_pre_submit_retry_failure(detail)}."
                )
                lines.append(
                    "Next attempt invariant: satisfy the structured oracle constraint with a smaller "
                    "implementation-only change before broadening verification or editing nearby tests."
                )
            elif error.startswith("pre_submit_fail_to_pass_failed:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "Focused pre-submit FAIL_TO_PASS verification still failed: "
                    f"{_format_pre_submit_retry_failure(detail)}."
                )
                lines.extend(_format_fail_to_pass_semantic_correction_feedback(outcome))
                lines.append(
                    "Next attempt invariant: treat this as semantic evidence that the behavioral "
                    "fix is incomplete. Do not spend the retry only on formatting, broad rewrites, "
                    "or unrelated tests; inspect the failing assertion/exception and adjust the "
                    "implementation path that should make the target fail-to-pass test pass."
                )
            elif error.startswith("pre_submit_pass_to_pass_regressed:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "Focused pre-submit PASS_TO_PASS regression failed: "
                    f"{_format_pre_submit_retry_failure(detail)}."
                )
                lines.append(
                    "Next attempt invariant: preserve existing passing behavior while keeping the "
                    "target fix. Revert or narrow the hunk that changed unrelated behavior, then "
                    "rerun the smallest regression selector before finalizing."
                )
            elif error.startswith("pre_submit_environment_failed:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "Wrapper pre-submit verification environment failed: "
                    f"{_format_pre_submit_retry_failure(detail)}."
                )
            elif error.startswith("pre_submit_modified_patch:"):
                detail = error.split(":", 1)[1].strip()
                lines.append(f"Wrapper pre-submit verification changed the patch: {detail}.")
            elif error.startswith("unsafe_implementation_boundary_hunk:"):
                has_boundary_error = True
                detail = error.split(":", 1)[1].strip()
                lines.append(
                    "The implementation diff used an unsafe broad hunk across structural "
                    f"Python boundaries: {detail}."
                )
            else:
                lines.append(error)
        for detail in docstring_live_code_boundary_details:
            file_path = str(detail.get("file") or "").strip()
            class_scope = str(detail.get("class_scope") or "").strip()
            kwargs = _coerce_string_list(detail.get("kwargs"))
            kwargs_text = ", ".join(kwargs) if kwargs else "the claimed constructor kwargs"
            scope_text = class_scope or "the target class"
            lines.append(
                f"Do not insert live implementation statements such as `def __init__` into the {scope_text} docstring or `Example::` block in {file_path}."
            )
            lines.append(
                f"Reread the live class body for {scope_text}, keep the existing docstring/example text unchanged, and place the real constructor/body edit after the closing docstring delimiter so `__init__` actually accepts {kwargs_text}."
            )
        if missing_required_files and not outcome.patch_text.strip():
            lines.append(
                "On the next attempt, do not spend more turns on broad exploration or unavailable "
                "verification commands before editing. First create a minimal coherent diff across "
                "the required file set that touches every missing required file, then run only "
                "the smallest available local check."
            )
        elif missing_required_files and "step_limit" in outcome.diagnostic_flags:
            lines.append(
                "Because the previous attempt hit the step budget before satisfying the required-file "
                "invariant, prioritize the complete required file set before additional investigation."
            )
        elif missing_required_files:
            lines.append(
                "Do not spend the next retry perfecting already-touched files while required files "
                "still have no diff; satisfy the full required-file diff invariant first."
            )
        if has_syntax_error:
            lines.append(
                "Before producing the next patch, inspect the exact reported file and line, "
                "repair the syntax without changing the intended behavior, and run "
                "python -m py_compile on the changed Python file(s)."
            )
            lines.append(
                "Pay particular attention to balanced string delimiters, docstrings, "
                "indentation, and code accidentally inserted inside comments or strings."
            )
        if (
            implementation_syntax_error_files
            or (removed_definitions and changed_implementation_files)
            or large_implementation_hunk_files
            or docstring_boundary_hunk_files
            or function_boundary_hunk_files
        ):
            lines.extend(
                _build_implementation_boundary_retry_guidance(
                    syntax_error_files=implementation_syntax_error_files,
                    large_hunk_files=large_implementation_hunk_files,
                    docstring_boundary_files=docstring_boundary_hunk_files,
                    function_boundary_files=function_boundary_hunk_files,
                    changed_implementation_files=changed_implementation_files,
                    removed_definitions=removed_definitions,
                )
            )
        if duplicated_live_block_details:
            lines.extend(
                _build_duplicated_live_block_retry_guidance(
                    details=duplicated_live_block_details,
                )
            )
        if has_local_assignment_guard_error:
            lines.append(
                "Preserve simple local assignment/context lines near the edited hunk when later "
                "code in the same function still references those names."
            )
            lines.append(
                "If a local variable is still used later, do not delete it or move its assignment "
                "past that use unless you also update every later use and rerun the target check."
            )
            lines.append(
                "When using line-range edits, reread the nearby `name = ...` setup lines and keep "
                "the surrounding control-flow context intact before narrowing the behavioral fix."
            )
        if control_flow_boundary_syntax_error_files:
            files = ", ".join(_dedupe_strings(control_flow_boundary_syntax_error_files))
            lines.append(
                "The previous implementation edit also broke a local control-flow header/body "
                f"boundary in: {files}."
            )
            lines.append(
                "Keep `if`/`elif`/`else`/`try`/`except`/`finally` header lines and the first "
                "statement inside each branch aligned together; do not delete a branch setup line "
                "unless you also repair every later use that depended on it."
            )
        if test_syntax_error_files:
            files = ", ".join(_dedupe_strings(test_syntax_error_files))
            lines.append(
                "For test-file syntax errors, preserve test module syntax before changing "
                f"semantics: {files}."
            )
            if test_literal_boundary_syntax_error_files:
                literal_files = ", ".join(
                    _dedupe_strings(test_literal_boundary_syntax_error_files)
                )
                lines.append(
                    "The reported test syntax line sits inside or immediately after quoted "
                    f"expected-output / fixture-data literal content in: {literal_files}."
                )
                lines.append(
                    "Restore the surrounding literal exactly first, then place any new "
                    "`def test_*` only after that literal and its enclosing function/data "
                    "block have fully ended."
                )
            lines.append(
                "Do not insert a new `def test_*` inside a string, list/table literal, "
                "fixture data block, docstring, or another function. Read 20-40 lines around "
                "the reported line, find the enclosing module/class boundary, and append or "
                "replace tests only at a top-level function or class-method boundary."
            )
            lines.append(
                "Before finishing the retry, run `python -m py_compile` or an `ast.parse` "
                "check on each changed test file, then inspect the diff shape."
            )
        if has_boundary_error:
            lines.append(
                "Before producing the next patch, compare the original and new qualified "
                "def/class tree for each changed Python file; existing methods and nested "
                "helpers must stay under the same parent class/function."
            )
        lines.extend(
            _build_surgical_retry_guidance(
                changed_files=outcome.patch_changed_files,
                removed_definitions=removed_definitions,
                has_syntax_error=(
                    has_syntax_error
                    or has_boundary_error
                    or has_local_assignment_guard_error
                ),
            )
        )
        lines.extend(agent_diagnostic_lines)
        lines.append("Produce a new patch that satisfies these acceptance checks.")
    elif "step_limit" in outcome.diagnostic_flags:
        lines.append("The previous attempt hit the step limit before producing a usable final result.")
        lines.extend(agent_diagnostic_lines)
        lines.extend(_build_edit_first_retry_feedback_lines())
    elif not outcome.patch_text.strip():
        lines.append("The previous attempt produced no usable repository diff.")
        lines.extend(agent_diagnostic_lines)
        lines.extend(_build_edit_first_retry_feedback_lines())
    elif agent_diagnostic_lines:
        lines.extend(agent_diagnostic_lines)
    return "\n".join(lines)


def _format_fail_to_pass_semantic_correction_feedback(
    outcome: AttemptOutcome,
) -> list[str]:
    target = _build_semantic_verification_failure_constraint(outcome)
    if not target:
        return []
    repair_target = target.get("repair_target")
    if not isinstance(repair_target, dict):
        return []

    lines = [
        (
            "The previous patch already produced a diff but did not satisfy the "
            "fail-to-pass assertion."
        ),
        (
            "Next attempt must make a semantic correction to the implementation "
            "behavior. Do not reuse the same patch shape or re-export an "
            "equivalent hunk."
        ),
    ]
    failed_tests = _coerce_string_list(repair_target.get("failed_tests"))
    if failed_tests:
        lines.append("Failing fail-to-pass test id(s): " + ", ".join(failed_tests) + ".")
    assertion_excerpt = str(repair_target.get("assertion_excerpt") or "").strip()
    if assertion_excerpt:
        lines.append("Assertion excerpt: " + assertion_excerpt)
    semantic_contract_hints = _coerce_string_list(
        repair_target.get("semantic_contract_hints")
    )
    if semantic_contract_hints:
        lines.append(
            "Semantic contract hint(s): " + " ".join(semantic_contract_hints)
        )
    line_references = repair_target.get("failure_line_references")
    if isinstance(line_references, list) and line_references:
        formatted_refs: list[str] = []
        for reference in line_references[:4]:
            if not isinstance(reference, dict):
                continue
            path = str(reference.get("path") or "").strip()
            line = _coerce_int(reference.get("line"))
            text = str(reference.get("text") or "").strip()
            if not path or line is None:
                continue
            formatted_refs.append(f"{path}:{line}: {text}".rstrip())
        if formatted_refs:
            lines.append("Failure line reference(s): " + " | ".join(formatted_refs))
    verifier_test_patch_context = str(
        repair_target.get("verifier_test_patch_context") or ""
    ).strip()
    if verifier_test_patch_context:
        lines.append("Verifier-added fail-to-pass test patch hunk:")
        lines.append(verifier_test_patch_context)
    previous_patch_hunks = repair_target.get("previous_patch_hunks")
    if isinstance(previous_patch_hunks, list) and previous_patch_hunks:
        lines.append("Previous patch hunk shape that must not be reused:")
        for hunk in previous_patch_hunks[:3]:
            if not isinstance(hunk, dict):
                continue
            file = str(hunk.get("file") or "").strip()
            excerpt = str(hunk.get("excerpt") or "").strip()
            if not excerpt:
                continue
            if file:
                lines.append(f"{file}:")
            lines.append(excerpt)
    return lines


def _select_agent_diagnostics_for_retry(
    diagnostics: list[dict[str, Any]],
    *,
    patch_acceptance_errors: list[str],
) -> list[dict[str, Any]]:
    if not diagnostics:
        return []

    priority = [
        "final_before_tool_results_protocol_error",
        "edit_apply_without_effect",
        "verification_environment_failure",
        "windows_shell_heredoc_unsupported",
        "shell_write_intent_without_effect",
        "serial_tool_batch_truncated",
        "tool_output_truncated",
        "round_trip_contract_observability_gap",
        "layout_semantic_closure_gap",
        "multi_entry_api_closure_gap",
    ]
    if _has_patch_syntax_acceptance_error(patch_acceptance_errors):
        priority = [
            "final_before_tool_results_protocol_error",
            "edit_apply_without_effect",
        ]
    elif _has_patch_boundary_acceptance_error(patch_acceptance_errors):
        priority = [
            "final_before_tool_results_protocol_error",
            "edit_apply_without_effect",
            "verification_environment_failure",
        ]

    first_by_kind: dict[str, dict[str, Any]] = {}
    for diagnostic in diagnostics:
        kind = str(diagnostic.get("kind") or "").strip()
        if kind not in priority or kind in first_by_kind:
            continue
        first_by_kind[kind] = diagnostic

    return [first_by_kind[kind] for kind in priority if kind in first_by_kind]


def _has_patch_boundary_acceptance_error(errors: list[str]) -> bool:
    return any(
        error.startswith((
            "python_syntax_error:",
            "removed_python_definitions:",
            "moved_python_definitions:",
            "missing_python_definitions:",
            "non_live_implementation_change:",
            "duplicated_live_implementation_block:",
            "constructor_signature_missing_claimed_kwargs:",
            "unsafe_implementation_boundary_hunk:",
        ))
        for error in errors
    )


def _has_patch_syntax_acceptance_error(errors: list[str]) -> bool:
    return any(error.startswith("python_syntax_error:") for error in errors)


def _build_edit_first_retry_feedback_lines() -> list[str]:
    return [
        "Next attempt order: first create a minimal non-empty repository diff in the "
        "most likely required source file(s) using repository edit tools.",
        "Inspect `git diff --name-only` immediately after editing; only then run the "
        "smallest available verification command or report an environment blocker.",
        "Do not spend the retry on repeated broad reads, repeated unavailable verification, "
        "or a final summary before an auditable source diff exists.",
    ]


def _split_error_values(value: str) -> list[str]:
    return [part.strip() for part in value.split(",") if part.strip()]


def _split_patch_provenance_error_detail(detail: str) -> tuple[str, str]:
    changed_text = detail
    evidence_text = ""
    for segment in [part.strip() for part in detail.split("|") if part.strip()]:
        if segment.startswith("write_evidence_files:"):
            evidence_text = segment.split(":", 1)[1].strip()
        elif not segment.startswith("write_evidence_files:"):
            changed_text = segment
    return changed_text, evidence_text


def _parse_semantic_closure_gap_detail(detail: str) -> dict[str, Any]:
    segments = [part.strip() for part in detail.split("|") if part.strip()]
    result: dict[str, Any] = {}
    if segments:
        result["observed_status"] = segments[0]
    for segment in segments[1:]:
        if "=" not in segment:
            continue
        key, value = [part.strip() for part in segment.split("=", 1)]
        if key == "read_targets":
            result["distinct_read_targets"] = _split_error_values(value)
        elif key == "form_tags":
            result["multi_entry_form_tags"] = _split_error_values(value)
    return result


def _parse_shape_matrix_local_sibling_detail(detail: str) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for segment in [part.strip() for part in detail.split(";") if part.strip()]:
        key, separator, value = segment.partition("=")
        if not separator:
            continue
        if key.strip() == "changed":
            result["changed_local_sibling_symbols"] = _split_error_values(value)
        elif key.strip() == "missing":
            result["missing_local_sibling_symbols"] = _split_error_values(value)
    return result


def _parse_duplicated_live_block_detail(detail: str) -> dict[str, Any]:
    segments = [part.strip() for part in detail.split("|") if part.strip()]
    result: dict[str, Any] = {}
    if segments:
        result["file"] = segments[0]
    for segment in segments[1:]:
        key, separator, value = segment.partition("=")
        if not separator:
            continue
        normalized_key = key.strip()
        normalized_value = value.strip()
        if normalized_key == "targets_json":
            try:
                parsed_targets = json.loads(normalized_value)
            except json.JSONDecodeError:
                parsed_targets = []
            result["targets"] = _coerce_string_list(parsed_targets)
        elif normalized_key == "targets":
            result["targets"] = _split_targets_with_embedded_commas(normalized_value)
        elif normalized_key in {"function", "name"}:
            result[normalized_key] = normalized_value
        elif normalized_key == "block_length":
            result[normalized_key] = _coerce_int(normalized_value)
        elif normalized_key.endswith("_start"):
            result[normalized_key] = _coerce_int(normalized_value)
    return result


def _parse_key_value_detail(detail: str) -> dict[str, Any]:
    segments = [part.strip() for part in detail.split("|") if part.strip()]
    result: dict[str, Any] = {}
    if segments:
        result["file"] = segments[0]
    for segment in segments[1:]:
        key, separator, value = segment.partition("=")
        if not separator:
            continue
        normalized_key = key.strip()
        normalized_value = value.strip()
        result[normalized_key] = normalized_value
    return result


def _parse_non_live_implementation_change_detail(detail: str) -> dict[str, Any]:
    parsed = _parse_key_value_detail(detail)
    return {
        "file": str(parsed.get("file") or "").strip(),
        "categories": _split_error_values(str(parsed.get("categories") or "").strip()),
        "changed_lines": _coerce_int(parsed.get("changed_lines")),
    }


def _parse_constructor_signature_missing_detail(detail: str) -> dict[str, Any]:
    parsed = _parse_key_value_detail(detail)
    return {
        "file": str(parsed.get("file") or "").strip(),
        "class_scope": str(parsed.get("class_scope") or "").strip(),
        "kwargs": _split_error_values(str(parsed.get("kwargs") or "").strip()),
    }


def _extract_retry_repair_target(value: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    primary = value.get("primary_repair_target")
    if isinstance(primary, dict) and isinstance(primary.get("repair_target"), dict):
        return dict(primary["repair_target"])
    repair_target = value.get("repair_target")
    if isinstance(repair_target, dict):
        return dict(repair_target)
    return None


def _collect_docstring_live_code_boundary_details(
    errors: list[str],
) -> list[dict[str, Any]]:
    docstring_by_file: dict[str, dict[str, Any]] = {}
    constructor_by_file: dict[str, dict[str, Any]] = {}

    for error in errors:
        if error.startswith("non_live_implementation_change:"):
            detail = error.split(":", 1)[1].strip()
            parsed = _parse_non_live_implementation_change_detail(detail)
            file_path = str(parsed.get("file") or "").strip()
            categories = set(_coerce_string_list(parsed.get("categories")))
            if file_path and "docstring" in categories:
                docstring_by_file[file_path] = {
                    "file": file_path,
                    "categories": sorted(categories),
                    "changed_lines": parsed.get("changed_lines"),
                }
        elif error.startswith("constructor_signature_missing_claimed_kwargs:"):
            detail = error.split(":", 1)[1].strip()
            parsed = _parse_constructor_signature_missing_detail(detail)
            file_path = str(parsed.get("file") or "").strip()
            if file_path:
                constructor_by_file[file_path] = {
                    "file": file_path,
                    "class_scope": str(parsed.get("class_scope") or "").strip(),
                    "kwargs": _coerce_string_list(parsed.get("kwargs")),
                }

    details: list[dict[str, Any]] = []
    for file_path, docstring_detail in docstring_by_file.items():
        constructor_detail = constructor_by_file.get(file_path, {})
        details.append({
            "file": file_path,
            "categories": _coerce_string_list(docstring_detail.get("categories")),
            "changed_lines": docstring_detail.get("changed_lines"),
            "class_scope": str(constructor_detail.get("class_scope") or "").strip(),
            "kwargs": _coerce_string_list(constructor_detail.get("kwargs")),
        })
    return details


def _looks_like_no_write_evidence_summary(summary: str) -> bool:
    return bool(re.search(
        r"no write-tool evidence was produced|missing write-tool evidence",
        str(summary or ""),
        re.IGNORECASE,
    ))


def _split_targets_with_embedded_commas(value: str) -> list[str]:
    parts: list[str] = []
    current: list[str] = []
    bracket_depth = 0
    paren_depth = 0
    brace_depth = 0
    for character in value:
        if character == "," and bracket_depth == 0 and paren_depth == 0 and brace_depth == 0:
            part = "".join(current).strip()
            if part:
                parts.append(part)
            current = []
            continue
        current.append(character)
        if character == "[":
            bracket_depth += 1
        elif character == "]":
            bracket_depth = max(0, bracket_depth - 1)
        elif character == "(":
            paren_depth += 1
        elif character == ")":
            paren_depth = max(0, paren_depth - 1)
        elif character == "{":
            brace_depth += 1
        elif character == "}":
            brace_depth = max(0, brace_depth - 1)
    tail = "".join(current).strip()
    if tail:
        parts.append(tail)
    return parts


def _has_no_credible_source_diff_error(errors: list[str]) -> bool:
    return any(error.startswith("no_credible_source_diff:") for error in errors)


def _has_patch_without_write_tool_provenance_error(errors: list[str]) -> bool:
    return any(
        error.startswith("patch_without_write_tool_provenance:")
        for error in errors
    )


def _has_layout_semantic_closure_gap_error(errors: list[str]) -> bool:
    return any(error.startswith("layout_semantic_closure_gap:") for error in errors)


def _has_multi_entry_api_closure_gap_error(errors: list[str]) -> bool:
    return any(error.startswith("multi_entry_api_closure_gap:") for error in errors)


def _extract_python_syntax_error_file(error: str) -> str:
    if not error.startswith("python_syntax_error:"):
        return ""
    detail = error.split(":", 1)[1].strip()
    main_detail = detail.partition(" | context: ")[0]
    match = re.match(r"(.+?):\d+:", main_detail)
    if not match:
        return ""
    return match.group(1).strip()


def _is_python_test_file(path: str) -> bool:
    if not path:
        return False
    normalized = path.replace("\\", "/").lower()
    basename = normalized.rsplit("/", 1)[-1]
    return (
        "/tests/" in f"/{normalized}"
        or basename == "tests.py"
        or basename.startswith("test_")
        or basename.endswith("_test.py")
    )


def _is_python_implementation_file(path: str) -> bool:
    normalized = path.replace("\\", "/").lower().strip()
    return normalized.endswith(".py") and not _is_python_test_file(normalized)


def _is_test_patch_file(path: str) -> bool:
    normalized = _normalize_repo_relative_path(path).lower()
    basename = normalized.rsplit("/", 1)[-1]
    return (
        _is_python_test_file(normalized)
        or _is_test_related_path(normalized)
        or basename in {"conftest.py", "pytest.ini"}
    )


def _build_patch_change_observability(changed_files: list[str]) -> dict[str, Any]:
    normalized_files = _dedupe_strings(
        normalized
        for normalized in (
            _normalize_repo_relative_path(path)
            for path in changed_files
        )
        if normalized
    )
    test_files = [
        path
        for path in normalized_files
        if _is_test_patch_file(path)
    ]
    implementation_files = [
        path
        for path in normalized_files
        if not _is_test_patch_file(path) and _is_credible_patch_changed_file(path)
    ]
    return {
        "test_only_patch": bool(normalized_files) and len(test_files) == len(normalized_files),
        "implementation_changed": bool(implementation_files),
        "test_files_changed": test_files,
        "implementation_files_changed": implementation_files,
    }


def _changed_python_implementation_files(changed_files: list[str]) -> list[str]:
    return [
        path
        for path in changed_files
        if _is_python_implementation_file(path)
    ]


def _large_python_implementation_hunk_files(
    patch_text: str,
    *,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    flagged: set[str] = set()
    current_file = ""
    hunk_changed_lines = 0
    hunk_declared_span = 0
    hunk_touches_docstring = False

    def flush_hunk() -> None:
        nonlocal hunk_changed_lines, hunk_declared_span, hunk_touches_docstring
        if current_file in implementation_files and (
            hunk_changed_lines >= 50
            or hunk_declared_span >= 80
            or (hunk_touches_docstring and hunk_changed_lines >= 20)
        ):
            flagged.add(current_file)
        hunk_changed_lines = 0
        hunk_declared_span = 0
        hunk_touches_docstring = False

    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            flush_hunk()
            paths = _parse_diff_git_paths(line)
            current_file = paths[1] if paths else ""
            continue
        if line.startswith("@@"):
            flush_hunk()
            hunk_declared_span = _parse_patch_hunk_declared_span(line)
            continue
        if current_file not in implementation_files:
            continue
        if line.startswith(("---", "+++")):
            continue
        if line.startswith(("+", "-")):
            hunk_changed_lines += 1
            if '"""' in line or "'''" in line:
                hunk_touches_docstring = True
    flush_hunk()
    return sorted(flagged)


def _docstring_boundary_hunk_files(
    patch_text: str,
    *,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    flagged: set[str] = set()
    current_file = ""
    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            paths = _parse_diff_git_paths(line)
            current_file = paths[1] if paths else ""
            continue
        if current_file not in implementation_files:
            continue
        if line.startswith(("---", "+++", "@@")):
            continue
        if line.startswith(("+", "-")) and ('"""' in line or "'''" in line):
            flagged.add(current_file)
    return sorted(flagged)


def _function_boundary_hunk_files(
    patch_text: str,
    *,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    flagged: set[str] = set()
    current_file = ""
    hunk_changed_lines = 0
    hunk_touches_definition = False

    def flush_hunk() -> None:
        nonlocal hunk_changed_lines, hunk_touches_definition
        if current_file in implementation_files and hunk_changed_lines and hunk_touches_definition:
            flagged.add(current_file)
        hunk_changed_lines = 0
        hunk_touches_definition = False

    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            flush_hunk()
            paths = _parse_diff_git_paths(line)
            current_file = paths[1] if paths else ""
            continue
        if line.startswith("@@"):
            flush_hunk()
            continue
        if current_file not in implementation_files:
            continue
        if line.startswith(("---", "+++")):
            continue
        if line.startswith(("+", "-")):
            hunk_changed_lines += 1
        if line[:1] in {" ", "+", "-"} and _looks_like_python_definition_line(line[1:]):
            hunk_touches_definition = True
    flush_hunk()
    return sorted(flagged)


def _unsafe_implementation_boundary_hunk_errors(
    patch_text: str,
    *,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    errors: list[str] = []
    current_file = ""
    old_start = 0
    new_start = 0
    hunk_changed_lines = 0
    hunk_declared_span = 0
    touches_definition = False
    touches_docstring = False

    def flush_hunk() -> None:
        nonlocal hunk_changed_lines, hunk_declared_span, touches_definition, touches_docstring
        if current_file not in implementation_files or not hunk_changed_lines:
            hunk_changed_lines = 0
            hunk_declared_span = 0
            touches_definition = False
            touches_docstring = False
            return
        if not _is_unsafe_implementation_hunk(
            hunk_changed_lines=hunk_changed_lines,
            hunk_declared_span=hunk_declared_span,
            touches_definition=touches_definition,
            touches_docstring=touches_docstring,
        ):
            hunk_changed_lines = 0
            hunk_declared_span = 0
            touches_definition = False
            touches_docstring = False
            return
        signals: list[str] = []
        if hunk_declared_span:
            signals.append(f"span={hunk_declared_span}")
        signals.append(f"changed_lines={hunk_changed_lines}")
        if touches_definition:
            signals.append("touches_def_class")
        if touches_docstring:
            signals.append("touches_docstring")
        location = f"old_start={old_start},new_start={new_start}" if old_start or new_start else "unknown hunk"
        errors.append(
            "unsafe_implementation_boundary_hunk: "
            + current_file
            + " | "
            + location
            + " | "
            + ", ".join(signals)
        )
        hunk_changed_lines = 0
        hunk_declared_span = 0
        touches_definition = False
        touches_docstring = False

    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            flush_hunk()
            paths = _parse_diff_git_paths(line)
            current_file = paths[1] if paths else ""
            continue
        if line.startswith("@@"):
            flush_hunk()
            old_start, _old_count, new_start, _new_count = _parse_patch_hunk_ranges(line)
            hunk_declared_span = _parse_patch_hunk_declared_span(line)
            continue
        if current_file not in implementation_files:
            continue
        if line.startswith(("---", "+++")):
            continue
        if line.startswith(("+", "-")):
            hunk_changed_lines += 1
            body = line[1:]
            if _looks_like_python_definition_line(body):
                touches_definition = True
            if '"""' in body or "'''" in body:
                touches_docstring = True
        elif line.startswith(" ") and _looks_like_python_definition_line(line[1:]):
            touches_definition = True
    flush_hunk()
    return errors


def _is_unsafe_implementation_hunk(
    *,
    hunk_changed_lines: int,
    hunk_declared_span: int,
    touches_definition: bool,
    touches_docstring: bool,
) -> bool:
    if hunk_changed_lines >= 80 or hunk_declared_span >= 140:
        return True
    if touches_definition and (hunk_changed_lines >= 12 or hunk_declared_span >= 40):
        return True
    if touches_docstring and (hunk_changed_lines >= 12 or hunk_declared_span >= 40):
        return True
    return False


def _looks_like_python_definition_line(line: str) -> bool:
    return bool(re.match(r"\s*(?:async\s+def|def|class)\s+[A-Za-z_]\w*", line))


def _parse_patch_hunk_declared_span(header: str) -> int:
    match = _PATCH_HUNK_HEADER_PATTERN.match(header)
    if not match:
        return 0
    old_count = int(match.group("old_count") or "1")
    new_count = int(match.group("new_count") or "1")
    return max(old_count, new_count)


def _parse_patch_hunk_ranges(header: str) -> tuple[int, int, int, int]:
    match = _PATCH_HUNK_HEADER_PATTERN.match(header)
    if not match:
        return 0, 0, 0, 0
    old_start = int(match.group("old_start") or "0")
    old_count = int(match.group("old_count") or "1")
    new_start = int(match.group("new_start") or "0")
    new_count = int(match.group("new_count") or "1")
    return old_start, old_count, new_start, new_count


def _parse_patch_hunks(
    patch_text: str,
    *,
    changed_files: list[str] | None = None,
) -> list[_PatchHunk]:
    allowed_files = set(changed_files or [])
    hunks: list[_PatchHunk] = []
    current_file = ""
    current_lines: list[_PatchHunkLine] = []
    current_old_start = 0
    current_new_start = 0
    old_lineno = 0
    new_lineno = 0
    inside_hunk = False

    def flush_hunk() -> None:
        nonlocal current_lines, current_old_start, current_new_start, inside_hunk
        if (
            inside_hunk
            and current_file
            and current_lines
            and (not allowed_files or current_file in allowed_files)
        ):
            hunks.append(_PatchHunk(
                file=current_file,
                old_start=current_old_start,
                new_start=current_new_start,
                lines=current_lines,
            ))
        current_lines = []
        current_old_start = 0
        current_new_start = 0
        inside_hunk = False

    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            flush_hunk()
            paths = _parse_diff_git_paths(line)
            current_file = paths[1] if paths else ""
            continue
        if line.startswith("@@"):
            flush_hunk()
            current_old_start, _old_count, current_new_start, _new_count = _parse_patch_hunk_ranges(line)
            old_lineno = current_old_start
            new_lineno = current_new_start
            inside_hunk = True
            continue
        if not inside_hunk or not current_file:
            continue
        if line == r"\ No newline at end of file":
            continue
        prefix = line[:1]
        if prefix not in {" ", "+", "-"}:
            continue
        current_lines.append(_PatchHunkLine(
            kind=prefix,
            text=line[1:],
            old_lineno=old_lineno if prefix in {" ", "-"} else None,
            new_lineno=new_lineno if prefix in {" ", "+"} else None,
        ))
        if prefix in {" ", "-"}:
            old_lineno += 1
        if prefix in {" ", "+"}:
            new_lineno += 1
    flush_hunk()
    return hunks


def _extract_simple_local_assignment_name(line: str) -> str:
    match = _SIMPLE_LOCAL_ASSIGNMENT_PATTERN.match(line)
    if not match:
        return ""
    return match.group("name").strip()


def _line_mentions_name_as_load(line: str, name: str) -> bool:
    if not name or not re.search(rf"\b{re.escape(name)}\b", line):
        return False
    if _extract_simple_local_assignment_name(line) == name:
        return False
    if re.match(rf"\s*for\s+{re.escape(name)}\b", line):
        return False
    if re.match(rf"\s*with\b.*\bas\s+{re.escape(name)}\b", line):
        return False
    if re.match(rf"\s*except\b.*\bas\s+{re.escape(name)}\b", line):
        return False
    return True


def _line_is_python_control_flow_header(line: str) -> bool:
    return bool(_PYTHON_CONTROL_FLOW_HEADER_PATTERN.match(line))


def _build_implementation_boundary_retry_guidance(
    *,
    syntax_error_files: list[str],
    large_hunk_files: list[str],
    docstring_boundary_files: list[str],
    function_boundary_files: list[str],
    changed_implementation_files: list[str],
    removed_definitions: list[str],
) -> list[str]:
    files = _dedupe_strings([
        *syntax_error_files,
        *large_hunk_files,
        *docstring_boundary_files,
        *function_boundary_files,
        *changed_implementation_files,
    ])
    lines = [
        "For implementation-file syntax or AST boundary failures, treat broad "
        "`replace_range` edits as unsafe until the exact enclosing function/class "
        "has been reread."
    ]
    if files:
        lines.append("Implementation files needing boundary-safe repair: " + ", ".join(files) + ".")
        lines.append(
            "If the enclosing function contains nested helper `def`s or sibling "
            "`if`/`elif`/`else` branches, keep those existing helper headers and branch "
            "scaffolding in place; edit only inside one existing block and do not paste "
            "later branch/helper lines after an earlier `return`."
        )
    if large_hunk_files:
        lines.append(
            "The previous patch changed a large implementation hunk; do not replace a "
            "whole module, class, or function from memory on the retry."
        )
    if docstring_boundary_files:
        lines.append(
            "The previous implementation diff touched docstring delimiter lines; if the "
            "behavior fix does not require documentation edits, restore the original "
            "docstring text/delimiters first and keep the next `replace_range` start/end "
            "outside docstring blocks."
        )
        lines.append(
            "For syntax errors reported at or after a triple-quoted string, inspect the "
            "changed hunks containing `'''` or `\"\"\"` as well as the reported line; "
            "Python often reports the closing delimiter rather than the edit that opened "
            "the string."
        )
        lines.append(
            "If the broad hunk pulled docstring/comment text or a neighboring helper block "
            "into executable code, restore that surrounding region from `HEAD` first, then "
            "reapply only the minimal statement-level fix inside the intended function body."
        )
    if function_boundary_files:
        lines.append(
            "The previous implementation hunk touched a `def`/`class` boundary. On retry, "
            "do not paste a complete function or class unless the original range begins at "
            "that same header; choose `replace_range` start/end lines wholly inside one "
            "existing function body, after its docstring and before the next `def`/`class`."
        )
    if removed_definitions:
        lines.append(
            "Keep removed/missing definitions in place and edit only inside their existing "
            "bodies unless the task explicitly requires a rename or deletion."
        )
    lines.append(
        "Next retry order: read the reported line plus the full enclosing def/class, "
        "preserve decorators, the `def`/`class` header, docstring delimiters, and adjacent "
        "helper definitions, then replace only the smallest statement block needed."
    )
    lines.append(
        "Before finishing, run `python -m py_compile` on changed implementation files and "
        "inspect `git diff --function-context` or an equivalent function-context diff."
    )
    return lines


def _build_surgical_retry_guidance(
    *,
    changed_files: list[str],
    removed_definitions: list[str],
    has_syntax_error: bool,
) -> list[str]:
    if not removed_definitions and not has_syntax_error:
        return []

    lines = [
        (
            "Use a surgical retry: preserve the existing module and function boundary "
            "structure, and change only the minimal local hunk needed for the failing behavior."
        )
    ]
    if changed_files:
        lines.append(
            "Keep the next diff focused on the already intended changed file(s) unless the task "
            f"explicitly requires otherwise: {', '.join(changed_files)}."
        )
    if removed_definitions:
        deduped_definitions = _dedupe_strings(removed_definitions)
        lines.append(
            "Preserve these existing definitions as definitions; do not delete, rename, inline, "
            f"or replace them unless the task explicitly requires it: {', '.join(deduped_definitions)}."
        )
    lines.append(
        "Do not move code across function or class boundaries, and do not leave statements from "
        "a later function, sibling branch, or nested helper attached to an earlier block after "
        "a return statement."
    )
    lines.append(
        "Before finishing the retry, inspect the diff shape: no unrelated def/class lines should "
        "be removed, helper functions should remain intact, and the patch should be a small local change."
    )
    return lines


def _build_duplicated_live_block_retry_guidance(
    *,
    details: list[str],
) -> list[str]:
    lines = [
        "For duplicated live-block patch rejections, restore the stale live block from `HEAD` first "
        "and then replace the original stale block in place instead of stacking a second block above it.",
        "Next retry order: reread only the exact stale/new line range inside the current function body, "
        "use `replace_range` on that local block, and confirm the old stale lines are gone in `git diff --function-context`.",
        "do not broaden to a full-function or neighboring-definition rewrite after this kind of patch rejection.",
    ]
    parsed_details = [
        _parse_duplicated_live_block_detail(detail)
        for detail in details
    ]
    exact_ranges = []
    for parsed in parsed_details:
        file_path = str(parsed.get("file") or "").strip()
        function_name = str(parsed.get("function") or "").strip()
        added_start = parsed.get("added_new_start")
        stale_start = parsed.get("stale_context_start")
        target_name = str(parsed.get("name") or "").strip()
        if file_path and added_start and stale_start:
            range_text = f"{file_path} lines {added_start}-{stale_start}"
            if function_name:
                range_text += f" in {function_name}"
            if target_name:
                range_text += f" for {target_name}"
            exact_ranges.append(range_text)
    if exact_ranges:
        lines.append(
            "Exact stale/new line range to inspect first: " + "; ".join(exact_ranges[:4]) + "."
        )
    return lines


def _format_pre_submit_retry_failure(detail: str) -> str:
    parts = [part.strip() for part in detail.split(" | ") if part.strip()]
    output_parts = [
        part
        for part in parts[1:]
        if part.startswith((
            "returncode:",
            "error_codes:",
            "exception_types:",
            "failed_tests:",
            "assertion_excerpt:",
            "stdout_tail:",
            "stderr_tail:",
            "error:",
        ))
    ]
    if output_parts:
        return " | ".join(output_parts)
    text = re.sub(r"\s+", " ", detail).strip()
    if len(text) > 1200:
        return text[:1200].rstrip() + "..."
    return text


def _build_patch_acceptance_diagnostics(errors: list[str]) -> list[dict[str, Any]]:
    diagnostics: list[dict[str, Any]] = []
    for error in errors:
        if error.startswith("no_credible_source_diff:"):
            changed = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "no_credible_source_diff",
                "changed_files": _split_error_values(changed),
                "message": error,
                "invariant": (
                    "Wrapper acceptance requires at least one non-noise repository diff in a "
                    "live source, test, or other credible repo file before verification."
                ),
            })
        elif error.startswith("patch_without_write_tool_provenance:"):
            detail = error.split(":", 1)[1].strip()
            changed_text, evidence_text = _split_patch_provenance_error_detail(detail)
            diagnostics.append({
                "kind": "patch_without_write_tool_provenance",
                "changed_files": _split_error_values(changed_text),
                "write_evidence_files": (
                    []
                    if evidence_text == "<none>"
                    else _split_error_values(evidence_text)
                ),
                "message": error,
                "invariant": (
                    "Wrapper acceptance requires exported source diffs to match "
                    "write-tool evidence from the same AutoCode session."
                ),
            })
        elif error.startswith("missing_required_changed_files:"):
            missing = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "missing_required_changed_files",
                "missing_files": _split_error_values(missing),
                "message": error,
                "invariant": (
                    "First produce minimal non-empty diffs in every required file, "
                    "then refine semantics and verify."
                ),
            })
        elif error.startswith("layout_semantic_closure_gap:"):
            detail = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "layout_semantic_closure_gap",
                "message": error,
                "detail": detail,
                **_parse_semantic_closure_gap_detail(detail),
                "invariant": (
                    "Layout-affecting option fixes must inspect both the option entry point and "
                    "at least one downstream reader, consumer, or test before the patch is accepted."
                ),
            })
        elif error.startswith("multi_entry_api_closure_gap:"):
            detail = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "multi_entry_api_closure_gap",
                "message": error,
                "detail": detail,
                **_parse_semantic_closure_gap_detail(detail),
                "invariant": (
                    "Multi-entry API fixes must inspect the fixed form plus sibling entry forms "
                    "that should honor the same semantic contract before the patch is accepted."
                ),
            })
        elif error.startswith("shape_matrix_local_sibling_incomplete:"):
            detail = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "shape_matrix_local_sibling_incomplete",
                "message": error,
                "detail": detail,
                **_parse_shape_matrix_local_sibling_detail(detail),
                "invariant": (
                    "When evidence shape matrix identifies local sibling shape forms, "
                    "the patch must update the changed form and all missing local sibling "
                    "forms before it can be emitted as a prediction."
                ),
            })
        elif error.startswith("removed_python_definitions:"):
            removed = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "removed_python_definitions",
                "definitions": _split_error_values(removed),
                "message": error,
            })
        elif error.startswith("moved_python_definitions:"):
            moved = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "moved_python_definitions",
                "moves": [part.strip() for part in moved.split(";") if part.strip()],
                "message": error,
            })
        elif error.startswith("missing_python_definitions:"):
            missing = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "missing_python_definitions",
                "definitions": _split_error_values(missing),
                "message": error,
            })
        elif error.startswith("removed_local_assignment_with_later_use:"):
            detail = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "removed_local_assignment_with_later_use",
                "message": error,
                "detail": detail,
                "invariant": (
                    "Do not delete or move a local assignment past later uses in the same "
                    "function unless every downstream use is updated and reverified."
                ),
            })
        elif error.startswith("rewrote_local_assignment_cluster:"):
            detail = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "rewrote_local_assignment_cluster",
                "message": error,
                "detail": detail,
                "invariant": (
                    "Do not rewrite a whole local setup-assignment cluster when later logic "
                    "still depends on those names; keep the setup block in place and edit the "
                    "smallest downstream branch or return logic instead."
                ),
            })
        elif error.startswith("non_live_implementation_change:"):
            detail = error.split(":", 1)[1].strip()
            file_part, *parts = [part.strip() for part in detail.split("|") if part.strip()]
            diagnostic: dict[str, Any] = {
                "kind": "non_live_implementation_change",
                "file": file_part,
                "message": error,
                "detail": detail,
                "invariant": (
                    "Implementation-file patches that intend behavioral change must modify "
                    "live code, not only docstrings, comments, or other non-executable text."
                ),
            }
            for part in parts:
                key, separator, value = part.partition("=")
                if not separator:
                    continue
                normalized_key = key.strip()
                normalized_value = value.strip()
                if normalized_key == "categories":
                    diagnostic["categories"] = _split_error_values(normalized_value)
                elif normalized_key == "changed_lines":
                    try:
                        diagnostic["changed_lines"] = int(normalized_value)
                    except ValueError:
                        diagnostic["changed_lines"] = normalized_value
            diagnostics.append(diagnostic)
        elif error.startswith("duplicated_live_implementation_block:"):
            detail = error.split(":", 1)[1].strip()
            file_part, *parts = [part.strip() for part in detail.split("|") if part.strip()]
            diagnostic = {
                "kind": "duplicated_live_implementation_block",
                "file": file_part,
                "message": error,
                "detail": detail,
                "invariant": (
                    "Do not insert a second live assignment block while leaving the stale "
                    "original block immediately after it in the same Python implementation path."
                ),
            }
            for part in parts:
                key, separator, value = part.partition("=")
                if not separator:
                    continue
                normalized_key = key.strip()
                normalized_value = value.strip()
                if normalized_key == "targets":
                    diagnostic["targets"] = _split_error_values(normalized_value)
                elif normalized_key in {"function", "name"}:
                    diagnostic[normalized_key] = normalized_value
                elif normalized_key.endswith("_start"):
                    diagnostic[normalized_key] = _coerce_int(normalized_value)
            diagnostics.append(diagnostic)
        elif error.startswith("stale_assignment_override:"):
            detail = error.split(":", 1)[1].strip()
            diagnostic = {
                "kind": "stale_assignment_override",
                "message": error,
                "detail": detail,
                **_parse_key_value_detail(detail),
                "invariant": (
                    "Do not add a replacement assignment while leaving a later stale "
                    "assignment to the same target live in the same class/function scope."
                ),
            }
            diagnostics.append(diagnostic)
        elif error.startswith("removed_python_decorator:"):
            detail = error.split(":", 1)[1].strip()
            diagnostic = {
                "kind": "removed_python_decorator",
                "message": error,
                "detail": detail,
                **_parse_key_value_detail(detail),
                "invariant": (
                    "Preserve existing decorators on unchanged Python classes/functions "
                    "unless the task explicitly requires removing the decorator contract."
                ),
            }
            diagnostics.append(diagnostic)
        elif error.startswith("missing_internal_import_symbol:"):
            detail = error.split(":", 1)[1].strip()
            diagnostic = {
                "kind": "missing_internal_import_symbol",
                "message": error,
                "detail": detail,
                **_parse_key_value_detail(detail),
                "invariant": (
                    "New imports from repository modules must name symbols that are "
                    "actually exported by the target module."
                ),
            }
            diagnostics.append(diagnostic)
        elif error.startswith("missing_diff_content_inspection_after_edit_recovery:"):
            changed = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "missing_diff_content_inspection_after_edit_recovery",
                "changed_files": _split_error_values(changed),
                "message": error,
                "invariant": (
                    "After an edit/apply mismatch recovery, inspect a content diff "
                    "for the changed file before verification or finalization."
                ),
            })
        elif error.startswith("constructor_signature_missing_claimed_kwargs:"):
            detail = error.split(":", 1)[1].strip()
            file_part, *parts = [part.strip() for part in detail.split("|") if part.strip()]
            diagnostic = {
                "kind": "constructor_signature_missing_claimed_kwargs",
                "file": file_part,
                "message": error,
                "detail": detail,
                "invariant": (
                    "If a patch claims new constructor kwargs, the live `__init__` signature "
                    "must actually accept them."
                ),
            }
            for part in parts:
                key, separator, value = part.partition("=")
                if not separator:
                    continue
                normalized_key = key.strip()
                normalized_value = value.strip()
                if normalized_key == "kwargs":
                    diagnostic["kwargs"] = _split_error_values(normalized_value)
                elif normalized_key == "class_scope":
                    diagnostic["class_scope"] = normalized_value
            diagnostics.append(diagnostic)
        elif error.startswith("python_syntax_error:"):
            diagnostics.append(_diagnostic_from_syntax_error(error))
        elif error.startswith("pre_submit_verification_failed:"):
            diagnostics.append(_diagnostic_from_pre_submit_error(
                error,
                kind="pre_submit_verification_failed",
            ))
        elif error.startswith("oracle_rule_verification_failed:"):
            diagnostics.append(_diagnostic_from_pre_submit_error(
                error,
                kind="oracle_rule_verification_failed",
            ))
        elif error.startswith("pre_submit_fail_to_pass_failed:"):
            diagnostics.append(_diagnostic_from_pre_submit_error(
                error,
                kind="pre_submit_fail_to_pass_failed",
            ))
        elif error.startswith("pre_submit_pass_to_pass_regressed:"):
            diagnostics.append(_diagnostic_from_pre_submit_error(
                error,
                kind="pre_submit_pass_to_pass_regressed",
            ))
        elif error.startswith("pre_submit_environment_failed:"):
            diagnostics.append(_diagnostic_from_pre_submit_error(
                error,
                kind="pre_submit_environment_failed",
            ))
        elif error.startswith("pre_submit_modified_patch:"):
            diagnostics.append({
                "kind": "pre_submit_modified_patch",
                "message": error,
            })
        elif error.startswith("unsafe_implementation_boundary_hunk:"):
            detail = error.split(":", 1)[1].strip()
            diagnostics.append({
                "kind": "unsafe_implementation_boundary_hunk",
                "message": error,
                "detail": detail,
                "invariant": (
                    "Do not use broad implementation replace_range hunks that cross "
                    "def/class or docstring boundaries; retry with a smaller edit wholly "
                    "inside the intended function body unless the task explicitly requires "
                    "changing that boundary."
                ),
            })
        else:
            diagnostics.append({"kind": "patch_acceptance_error", "message": error})
    return diagnostics


def _diagnostic_from_syntax_error(error: str) -> dict[str, Any]:
    detail = error.split(":", 1)[1].strip()
    main_detail, _, context = detail.partition(" | context: ")
    match = re.match(r"(.+?):(\d+):(.*)$", main_detail)
    diagnostic: dict[str, Any] = {
        "kind": "python_syntax_error",
        "message": error,
    }
    if match:
        diagnostic.update({
            "file": match.group(1),
            "line": int(match.group(2)),
            "syntax_message": match.group(3).strip(),
        })
    if context:
        diagnostic["context"] = context.strip()
    return diagnostic


def _diagnostic_from_pre_submit_error(error: str, *, kind: str) -> dict[str, Any]:
    detail = error.split(":", 1)[1].strip()
    parts = [part.strip() for part in detail.split(" | ") if part.strip()]
    parsed_parts = _parse_pre_submit_detail_parts(parts[1:])
    diagnostic: dict[str, Any] = {
        "kind": kind,
        "command": parts[0] if parts else "",
        "message": error,
    }
    diagnostic.update(parsed_parts)
    return diagnostic


def _parse_pre_submit_detail_parts(parts: list[str]) -> dict[str, Any]:
    parsed: dict[str, Any] = {}
    list_fields = {
        "error_codes": "error_codes",
        "exception_types": "exception_types",
        "failed_tests": "failed_tests",
    }
    text_fields = {
        "assertion_excerpt": "assertion_excerpt",
        "stdout_tail": "stdout_tail",
        "stderr_tail": "stderr_tail",
    }
    for part in parts:
        key, separator, value = part.partition(":")
        if not separator:
            continue
        normalized_key = key.strip()
        normalized_value = value.strip()
        if normalized_key == "returncode":
            try:
                parsed["returncode"] = int(normalized_value)
            except ValueError:
                parsed["returncode"] = normalized_value
        elif normalized_key in list_fields:
            parsed[list_fields[normalized_key]] = _split_error_values(normalized_value)
        elif normalized_key in text_fields:
            parsed[text_fields[normalized_key]] = normalized_value
    return parsed


def _extract_changed_files_from_patch(patch_text: str) -> list[str]:
    changed_files: list[str] = []
    for line in patch_text.splitlines():
        paths = _parse_diff_git_paths(line)
        if paths:
            changed_files.append(paths[1])
    return _dedupe_strings(changed_files)


def _patch_has_nonempty_file_diff(patch_text: str, required_file: str) -> bool:
    normalized_required = required_file.replace("\\", "/")
    current_file: str | None = None
    for line in patch_text.splitlines():
        paths = _parse_diff_git_paths(line)
        if paths:
            current_file = paths[1]
            continue
        if current_file != normalized_required:
            continue
        if line.startswith(("---", "+++")):
            continue
        if line.startswith(("+", "-")):
            return True
        if line.startswith("Binary files "):
            return True
        if line == "GIT binary patch":
            return True
    return False


def _collect_credible_patch_changed_files(
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    credible_changed_files: list[str] = []
    for changed_file in _collect_nonempty_patch_changed_files(patch_text, changed_files):
        if _is_credible_patch_changed_file(changed_file):
            credible_changed_files.append(changed_file)
    return _dedupe_strings(credible_changed_files)


def _collect_nonempty_patch_changed_files(
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    nonempty_changed_files: list[str] = []
    for changed_file in changed_files:
        normalized = changed_file.replace("\\", "/")
        if _patch_has_nonempty_file_diff(patch_text, normalized):
            nonempty_changed_files.append(normalized)
    return _dedupe_strings(nonempty_changed_files)


def _is_test_related_path(path: str) -> bool:
    normalized = path.replace("\\", "/").lower().strip()
    return any(part in {"tests", "test", "testing"} for part in normalized.split("/"))


def _is_documentation_path(path: str) -> bool:
    normalized = path.replace("\\", "/").lower().strip()
    parts = [part for part in normalized.split("/") if part]
    return bool(parts) and parts[0] in {"docs", "doc", "documentation"}


def _is_credible_patch_changed_file(path: str) -> bool:
    normalized = path.replace("\\", "/").strip()
    if normalized.startswith("./"):
        normalized = normalized[2:]
    if not normalized:
        return False

    parts = [part.lower() for part in normalized.split("/") if part]
    if not parts:
        return False

    if any(part in {".auto-code", ".git", ".pytest_cache", "__pycache__"} for part in parts):
        return False

    if any(part.endswith(".egg-info") for part in parts):
        return False

    lower = normalized.lower()
    if lower.endswith((
        ".zip",
        ".tar",
        ".tar.gz",
        ".tgz",
        ".tar.bz2",
        ".tar.xz",
        ".whl",
        ".pyc",
        ".pyo",
    )):
        return False

    if _is_documentation_path(normalized):
        return False

    basename = parts[-1]
    if _is_python_test_file(normalized) or _is_python_implementation_file(normalized):
        return True

    if _is_test_related_path(normalized):
        return True

    if lower.endswith((
        ".pyi",
        ".pyx",
        ".pxd",
        ".pxi",
        ".c",
        ".cc",
        ".cpp",
        ".cxx",
        ".h",
        ".hh",
        ".hpp",
        ".rs",
        ".go",
        ".java",
        ".kt",
        ".kts",
        ".scala",
        ".rb",
        ".php",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".ts",
        ".tsx",
        ".cs",
        ".swift",
    )):
        return True

    if basename in {
        "pyproject.toml",
        "setup.py",
        "setup.cfg",
        "tox.ini",
        "pytest.ini",
        "conftest.py",
        "noxfile.py",
        "meson.build",
        "meson_options.txt",
        "cmakelists.txt",
        "makefile",
        "manifest.in",
        "pipfile",
        "pipfile.lock",
        "poetry.lock",
        "environment.yml",
        "environment.yaml",
    }:
        return True

    if (
        basename.startswith(("requirements", "constraints"))
        and basename.endswith((".txt", ".in"))
    ):
        return True

    return False


def _parse_diff_git_paths(line: str) -> tuple[str, str] | None:
    if not line.startswith("diff --git "):
        return None
    try:
        parts = shlex.split(line)
    except ValueError:
        parts = line.split()
    if len(parts) < 4 or parts[0] != "diff" or parts[1] != "--git":
        return None
    return (
        _strip_git_diff_prefix(parts[2], "a/"),
        _strip_git_diff_prefix(parts[3], "b/"),
    )


def _strip_git_diff_prefix(path: str, prefix: str) -> str:
    normalized = path.replace("\\", "/")
    if normalized.startswith(prefix):
        return normalized[len(prefix):]
    return normalized


def _collect_workspace_dirty_paths(repo_path: Path) -> list[str]:
    if not (repo_path / ".git").exists():
        return []
    result = subprocess.run(
        ["git", "-C", str(repo_path), "status", "--porcelain", "--untracked-files=all"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode != 0:
        return []

    paths: list[str] = []
    for line in result.stdout.splitlines():
        if not line.strip():
            continue
        path_text = line[3:] if len(line) > 3 else line.strip()
        if " -> " in path_text:
            path_text = path_text.split(" -> ", 1)[1]
        normalized = _normalize_repo_relative_path(path_text)
        if normalized:
            paths.append(normalized)
    return _dedupe_strings(paths)


def _patch_write_provenance_errors(
    *,
    patch_text: str,
    changed_files: list[str],
    session_summary: SessionSummary | None,
) -> list[str]:
    if not patch_text.strip() or not changed_files or session_summary is None:
        return []

    raw_events = getattr(session_summary, "raw_events", None) or []
    if not raw_events:
        return []

    write_evidence_files = _collect_session_write_evidence_files(session_summary)
    evidence_set = {
        _normalize_repo_relative_path(path)
        for path in write_evidence_files
        if _normalize_repo_relative_path(path)
    }
    missing = [
        path
        for path in _dedupe_strings(_normalize_repo_relative_path(path) for path in changed_files)
        if path and path not in evidence_set
    ]
    if not missing:
        return []

    evidence_text = ", ".join(write_evidence_files) if write_evidence_files else "<none>"
    return [
        "patch_without_write_tool_provenance: "
        + ", ".join(missing)
        + f" | write_evidence_files: {evidence_text}"
    ]


def _collect_session_write_evidence_files(
    session_summary: SessionSummary,
) -> list[str]:
    raw_events = getattr(session_summary, "raw_events", None) or []
    paths: list[str] = []
    for event in raw_events:
        if not isinstance(event, dict):
            continue
        if str(event.get("role") or "").strip() != "tool":
            continue

        change_ledger_entry = event.get("changeLedgerEntry")
        if isinstance(change_ledger_entry, dict):
            execution_status = str(
                change_ledger_entry.get("executionStatus") or ""
            ).strip()
            if not execution_status or execution_status == "succeeded":
                paths.extend(_collect_change_ledger_paths(change_ledger_entry))

        if not _event_tool_result_succeeded(event):
            continue

        tool_call = event.get("toolCall")
        if not isinstance(tool_call, dict):
            continue
        tool_name = str(tool_call.get("toolName") or "").strip()
        args = tool_call.get("args")
        if not isinstance(args, dict):
            continue
        if tool_name in {"replace_range", "write_file"}:
            path = _normalize_repo_relative_path(str(args.get("path") or ""))
            if path:
                paths.append(path)
        elif tool_name == "apply_patch":
            patch_arg = str(
                args.get("patch")
                or args.get("diff")
                or args.get("content")
                or ""
            )
            paths.extend(_extract_changed_files_from_patch(patch_arg))

    return _dedupe_strings(
        path
        for path in (_normalize_repo_relative_path(path) for path in paths)
        if path
    )


def _collect_change_ledger_paths(entry: dict[str, Any]) -> list[str]:
    paths: list[str] = []
    paths.extend(_coerce_string_list(entry.get("affectedFiles")))
    paths.extend(_coerce_string_list(entry.get("workspaceMutationPaths")))
    for change in _coerce_dict_list(entry.get("fileChanges")):
        path = str(change.get("path") or "").strip()
        if path:
            paths.append(path)
    return paths


def _event_tool_result_succeeded(event: dict[str, Any]) -> bool:
    tool_result_ok = event.get("toolResultOk")
    if isinstance(tool_result_ok, bool):
        return tool_result_ok

    change_ledger_entry = event.get("changeLedgerEntry")
    if isinstance(change_ledger_entry, dict):
        execution_status = str(change_ledger_entry.get("executionStatus") or "").strip()
        if execution_status:
            return execution_status == "succeeded"

    content = str(event.get("content") or "")
    return "\nERROR:\n" not in content and not content.startswith("ERROR:\n")


def _normalize_repo_relative_path(path: str) -> str:
    normalized = str(path or "").strip().replace("\\", "/")
    if not normalized:
        return ""
    if normalized.startswith('"') and normalized.endswith('"') and len(normalized) >= 2:
        normalized = normalized[1:-1]
    for prefix in ("a/", "b/"):
        if normalized.startswith(prefix):
            normalized = normalized[len(prefix):]
    return normalized.strip("/")


def _evaluate_patch_acceptance(
    *,
    repo_path: Path,
    patch_text: str,
    changed_files: list[str],
    required_changed_files: list[str],
    pre_submit_verification_commands: list[str],
    oracle_rules: list[dict[str, Any]] | None = None,
    problem_statement: str = "",
    fail_to_pass: list[str] | None = None,
    pass_to_pass: list[str] | None = None,
    reject_removed_python_definitions: bool = False,
    reject_pre_submit_environment_failures: bool = False,
    python_executable: str = "python",
    output_dir: Path,
    attempt_label: str,
    environment_failure_cache: dict[str, dict[str, Any]] | None = None,
    instance_image_warmup_context: PreSubmitInstanceImageWarmupContext | None = None,
    session_summary: SessionSummary | None = None,
) -> tuple[list[str], list[dict[str, Any]]]:
    errors: list[str] = []
    verification_results: list[dict[str, Any]] = []

    nonempty_changed_files = _collect_nonempty_patch_changed_files(
        patch_text,
        changed_files,
    )
    credible_changed_files = _collect_credible_patch_changed_files(
        patch_text,
        changed_files,
    )
    if patch_text.strip() and changed_files and not nonempty_changed_files:
        errors.append("no_credible_source_diff: " + ", ".join(changed_files))
    elif nonempty_changed_files and not credible_changed_files:
        errors.append("no_credible_source_diff: " + ", ".join(nonempty_changed_files))
    errors.extend(
        _patch_write_provenance_errors(
            patch_text=patch_text,
            changed_files=credible_changed_files,
            session_summary=session_summary,
        )
    )

    if required_changed_files:
        missing = [
            path
            for path in required_changed_files
            if not _patch_has_nonempty_file_diff(patch_text, path)
        ]
        if missing:
            errors.append("missing_required_changed_files: " + ", ".join(missing))

    if reject_removed_python_definitions:
        removed_definitions = _removed_python_definitions_without_replacement(patch_text)
        if removed_definitions:
            errors.append("removed_python_definitions: " + ", ".join(removed_definitions))
        errors.extend(
            _non_live_implementation_change_errors(
                repo_path=repo_path,
                patch_text=patch_text,
                changed_files=changed_files,
            )
        )
        errors.extend(
            _unsafe_implementation_boundary_hunk_errors(
                patch_text,
                changed_files=changed_files,
            )
        )
        errors.extend(
            _removed_local_assignment_later_use_errors(
                repo_path=repo_path,
                patch_text=patch_text,
                changed_files=changed_files,
            )
        )
        errors.extend(
            _duplicated_live_implementation_block_errors(
                repo_path=repo_path,
                patch_text=patch_text,
                changed_files=changed_files,
            )
        )
        errors.extend(
            _stale_assignment_override_errors(
                repo_path=repo_path,
                patch_text=patch_text,
                changed_files=changed_files,
            )
        )
        errors.extend(
            _removed_python_decorator_errors(
                patch_text=patch_text,
                changed_files=changed_files,
            )
        )
        errors.extend(
            _missing_internal_import_symbol_errors(
                repo_path=repo_path,
                patch_text=patch_text,
                changed_files=changed_files,
            )
        )

    errors.extend(
        _diff_content_inspection_after_edit_recovery_errors(
            session_summary=session_summary,
            changed_files=credible_changed_files,
        )
    )

    for changed_file in changed_files:
        if not changed_file.endswith(".py"):
            continue
        source_path = repo_path / changed_file
        if not source_path.exists():
            continue
        try:
            with tokenize.open(str(source_path)) as handle:
                source = handle.read()
            compile(source, str(source_path), "exec")
        except SyntaxError as error:
            errors.append(_format_syntax_error(changed_file, source, error))
            continue
        if reject_removed_python_definitions:
            errors.extend(
                _python_definition_boundary_errors(
                    repo_path=repo_path,
                    changed_file=changed_file,
                    current_source=source,
                )
            )

    pre_submit_passed = False
    if not errors and pre_submit_verification_commands:
        pre_submit_results = _run_pre_submit_verification_commands(
            repo_path=repo_path,
            commands=pre_submit_verification_commands,
            output_dir=output_dir,
            attempt_label=attempt_label,
            environment_failure_cache=environment_failure_cache,
            instance_image_warmup_context=instance_image_warmup_context,
        )
        verification_results.extend(pre_submit_results)
        pre_submit_passed = bool(pre_submit_results) and all(
            result.get("returncode", 1) == 0
            for result in pre_submit_results
        )
        for result in pre_submit_results:
                if result.get("returncode", 1) != 0:
                    if result.get("failure_kind") == "environment":
                        if _should_promote_environment_failure_to_semantic_retry(
                            result,
                            fail_to_pass=fail_to_pass or [],
                            pass_to_pass=pass_to_pass or [],
                        ):
                            errors.append(
                                _format_classified_pre_submit_error(
                                    result,
                                    fail_to_pass=fail_to_pass or [],
                                    pass_to_pass=pass_to_pass or [],
                                )
                            )
                            continue
                        if not reject_pre_submit_environment_failures:
                            continue
                        errors.append(
                            "pre_submit_environment_failed: "
                            + _format_pre_submit_failure(result)
                        )
                        continue
                    errors.append(
                        _format_classified_pre_submit_error(
                            result,
                            fail_to_pass=fail_to_pass or [],
                            pass_to_pass=pass_to_pass or [],
                        )
                    )
        post_verification_patch_text = export_repo_patch(repo_path)
        if post_verification_patch_text != patch_text:
            errors.append(
                "pre_submit_modified_patch: repository diff changed while running"
                " pre-submit verification commands"
            )

    if not errors and pre_submit_passed and oracle_rules:
        oracle_rule_results = _run_oracle_rule_verification_commands(
            repo_path=repo_path,
            problem_statement=problem_statement,
            oracle_rules=oracle_rules or [],
            python_executable=python_executable,
            output_dir=output_dir,
            attempt_label=attempt_label,
        )
        verification_results.extend(oracle_rule_results)
        for result in oracle_rule_results:
            if result.get("returncode", 1) == 0:
                continue
            if result.get("failure_kind") == "environment":
                continue
            errors.append(
                "oracle_rule_verification_failed: "
                + _format_pre_submit_failure(result)
            )

    return errors, verification_results


def _run_pre_submit_verification_commands(
    *,
    repo_path: Path,
    commands: list[str],
    output_dir: Path,
    attempt_label: str,
    environment_failure_cache: dict[str, dict[str, Any]] | None = None,
    instance_image_warmup_context: PreSubmitInstanceImageWarmupContext | None = None,
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    for index, command in enumerate(commands, start=1):
        stdout_path = output_dir / f"{attempt_label}-pre-submit-{index}.stdout.txt"
        stderr_path = output_dir / f"{attempt_label}-pre-submit-{index}.stderr.txt"
        cached_failure = (
            environment_failure_cache.get(command)
            if environment_failure_cache is not None
            else None
        )
        if cached_failure:
            stdout_text = str(cached_failure.get("stdout") or "")
            stderr_text = str(cached_failure.get("stderr") or "")
            stdout_path.write_text(stdout_text, encoding="utf-8")
            stderr_path.write_text(stderr_text, encoding="utf-8")
            result = {
                "command": command,
                "returncode": _coerce_int(cached_failure.get("returncode")) or 1,
                "stdout_path": str(stdout_path),
                "stderr_path": str(stderr_path),
                "failure_kind": "environment",
                "reused_environment_failure": True,
            }
            failure_summary = cached_failure.get("failure_summary")
            if isinstance(failure_summary, dict):
                result["failure_summary"] = dict(failure_summary)
            environment_failure_kind = str(
                cached_failure.get("environment_failure_kind") or ""
            ).strip()
            if environment_failure_kind:
                result["environment_failure_kind"] = environment_failure_kind
            results.append(result)
            continue
        try:
            process = subprocess.run(
                command,
                cwd=repo_path,
                env=os.environ.copy(),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
                shell=True,
                timeout=180,
            )
            stdout_path.write_text(process.stdout, encoding="utf-8")
            stderr_path.write_text(process.stderr, encoding="utf-8")
            result = {
                "command": command,
                "returncode": process.returncode,
                "stdout_path": str(stdout_path),
                "stderr_path": str(stderr_path),
            }
            failure_kind = _classify_pre_submit_failure(
                stdout=process.stdout,
                stderr=process.stderr,
            )
            if failure_kind:
                result["failure_kind"] = failure_kind
            environment_failure_kind = (
                _classify_environment_failure_kind(f"{process.stdout}\n{process.stderr}")
                if failure_kind == "environment"
                else ""
            )
            warmup_result: dict[str, Any] | None = None
            if environment_failure_kind:
                result["environment_failure_kind"] = environment_failure_kind
            if (
                process.returncode != 0
                and failure_kind == "environment"
                and environment_failure_kind == "docker_image_missing"
                and instance_image_warmup_context is not None
                and instance_image_warmup_context.enabled
            ):
                warmup_result = _attempt_pre_submit_instance_image_warmup(
                    repo_path=repo_path,
                    output_dir=output_dir,
                    attempt_label=attempt_label,
                    command_index=index,
                    context=instance_image_warmup_context,
                )
                result["instance_image_warmup_attempted"] = True
                result["instance_image_warmup_succeeded"] = bool(
                    warmup_result.get("ok")
                )
                if warmup_result.get("stdout_path"):
                    result["instance_image_warmup_stdout_path"] = str(
                        warmup_result["stdout_path"]
                    )
                if warmup_result.get("stderr_path"):
                    result["instance_image_warmup_stderr_path"] = str(
                        warmup_result["stderr_path"]
                    )
                if warmup_result.get("log_path"):
                    result["instance_image_warmup_log_path"] = str(
                        warmup_result["log_path"]
                    )
                if warmup_result.get("ok"):
                    process = subprocess.run(
                        command,
                        cwd=repo_path,
                        env=os.environ.copy(),
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        check=False,
                        shell=True,
                        timeout=180,
                    )
                    stdout_path.write_text(process.stdout, encoding="utf-8")
                    stderr_path.write_text(process.stderr, encoding="utf-8")
                    result = {
                        "command": command,
                        "returncode": process.returncode,
                        "stdout_path": str(stdout_path),
                        "stderr_path": str(stderr_path),
                        "instance_image_warmup_attempted": True,
                        "instance_image_warmup_succeeded": True,
                    }
                    if warmup_result.get("stdout_path"):
                        result["instance_image_warmup_stdout_path"] = str(
                            warmup_result["stdout_path"]
                        )
                    if warmup_result.get("stderr_path"):
                        result["instance_image_warmup_stderr_path"] = str(
                            warmup_result["stderr_path"]
                        )
                    if warmup_result.get("log_path"):
                        result["instance_image_warmup_log_path"] = str(
                            warmup_result["log_path"]
                        )
                    failure_kind = _classify_pre_submit_failure(
                        stdout=process.stdout,
                        stderr=process.stderr,
                    )
                    if failure_kind:
                        result["failure_kind"] = failure_kind
                    environment_failure_kind = (
                        _classify_environment_failure_kind(f"{process.stdout}\n{process.stderr}")
                        if failure_kind == "environment"
                        else ""
                    )
                    if environment_failure_kind:
                        result["environment_failure_kind"] = environment_failure_kind
            if process.returncode != 0:
                result["failure_summary"] = _summarize_pre_submit_failure(
                    returncode=process.returncode,
                    stdout=process.stdout,
                    stderr=process.stderr,
                )
                if (
                    failure_kind == "environment"
                    and environment_failure_cache is not None
                    and _should_cache_pre_submit_environment_failure(
                        environment_failure_kind
                    )
                    and not (
                        environment_failure_kind == "docker_image_missing"
                        and instance_image_warmup_context is not None
                        and instance_image_warmup_context.enabled
                    )
                ):
                    environment_failure_cache[command] = {
                        "returncode": process.returncode,
                        "stdout": process.stdout,
                        "stderr": process.stderr,
                        "failure_summary": result["failure_summary"],
                        "environment_failure_kind": environment_failure_kind,
                    }
        except subprocess.TimeoutExpired as error:
            stdout_text = error.stdout or ""
            stderr_text = error.stderr or ""
            stdout_path.write_text(stdout_text, encoding="utf-8")
            stderr_path.write_text(stderr_text, encoding="utf-8")
            result = {
                "command": command,
                "returncode": -999,
                "stdout_path": str(stdout_path),
                "stderr_path": str(stderr_path),
                "error": "timeout",
            }
            result["failure_summary"] = _summarize_pre_submit_failure(
                returncode=-999,
                stdout=stdout_text,
                stderr=stderr_text,
            )
        results.append(result)
    return results


def _attempt_pre_submit_instance_image_warmup(
    *,
    repo_path: Path,
    output_dir: Path,
    attempt_label: str,
    command_index: int,
    context: PreSubmitInstanceImageWarmupContext,
) -> dict[str, Any]:
    eval_root = _infer_swebench_eval_root(repo_path)
    if eval_root is None:
        return {"ok": False, "reason": "eval_root_not_found"}

    repo_root = Path(__file__).resolve().parents[2]
    harness_patch_path = repo_root / "scripts" / "swebench_eval" / "harness_sitecustomize"
    harness_python = eval_root / "SWE-bench" / ".venv-wsl" / "bin" / "python"

    runner_path = _materialize_pre_submit_instance_image_warmup_runner(output_dir)
    shell_script_path = output_dir / f"{attempt_label}-pre-submit-{command_index}-warm-image.sh"
    shell_script_content = _build_pre_submit_instance_image_warmup_shell_script(
        eval_root=eval_root,
        harness_python=harness_python,
        harness_patch_path=harness_patch_path,
        runner_path=runner_path,
        context=context,
    )
    shell_script_path.write_text(shell_script_content, encoding="utf-8", newline="\n")
    stdout_path = output_dir / f"{attempt_label}-pre-submit-{command_index}-warm-image.stdout.txt"
    stderr_path = output_dir / f"{attempt_label}-pre-submit-{command_index}-warm-image.stderr.txt"
    linux_shell_script_path = _windows_path_to_wsl_path(shell_script_path)

    process = subprocess.run(
        [
            "wsl",
            "-d",
            context.wsl_distro,
            "sh",
            linux_shell_script_path,
        ],
        cwd=repo_path,
        env=os.environ.copy(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=1_800,
    )
    stdout_path.write_text(process.stdout, encoding="utf-8")
    stderr_path.write_text(process.stderr, encoding="utf-8")
    return {
        "ok": process.returncode == 0,
        "returncode": process.returncode,
        "stdout_path": stdout_path,
        "stderr_path": stderr_path,
        "log_path": shell_script_path,
    }


def _build_pre_submit_instance_image_warmup_shell_script(
    *,
    eval_root: Path,
    harness_python: Path,
    harness_patch_path: Path,
    runner_path: Path,
    context: PreSubmitInstanceImageWarmupContext,
) -> str:
    lines = [
        "#!/bin/sh",
        "set -eu",
        f"cd {shlex.quote(_windows_path_to_wsl_path(eval_root / 'SWE-bench'))}",
        f"test -x {shlex.quote(_windows_path_to_wsl_path(harness_python))}",
        "export AUTO_CODE_SWEBENCH_HARNESS_PATCHES=1",
        "export AUTO_CODE_SWEBENCH_CONDA_NETWORK_HARDENING=1",
        "export AUTO_CODE_CONDA_REMOTE_CONNECT_TIMEOUT_SECS=30",
        "export AUTO_CODE_CONDA_REMOTE_READ_TIMEOUT_SECS=120",
        "export AUTO_CODE_CONDA_REMOTE_MAX_RETRIES=5",
        "export AUTO_CODE_PIP_DEFAULT_TIMEOUT=120",
        "export AUTO_CODE_PIP_RETRIES=5",
    ]
    huggingface_exports = _build_pre_submit_huggingface_exports()
    lines.extend(huggingface_exports)
    proxy_exports = _build_pre_submit_proxy_exports()
    lines.extend(proxy_exports)
    linux_harness_patch_path = _windows_path_to_wsl_path(harness_patch_path)
    lines.append(
        "export PYTHONPATH=" +
        shlex.quote(linux_harness_patch_path) +
        '${PYTHONPATH:+:$PYTHONPATH}'
    )
    namespace_arg = context.image_namespace if context.image_namespace else "none"
    lines.append(
        "exec " +
        shlex.quote(_windows_path_to_wsl_path(harness_python)) +
        " " +
        shlex.quote(_windows_path_to_wsl_path(runner_path)) +
        " " +
        " ".join([
            shlex.quote(context.dataset_name),
            shlex.quote(context.dataset_split),
            shlex.quote(context.instance_id),
            shlex.quote(namespace_arg),
            shlex.quote(context.instance_image_tag),
            shlex.quote(context.env_image_tag),
        ])
    )
    return "\n".join(lines) + "\n"


def _build_pre_submit_huggingface_exports() -> list[str]:
    cache_root = _infer_huggingface_cache_root()
    if cache_root is None:
        return []
    linux_cache_root = _windows_path_to_wsl_path(cache_root)
    return [
        f"export HF_HOME={shlex.quote(linux_cache_root)}",
        "export HF_HUB_OFFLINE=1",
        "export HF_DATASETS_OFFLINE=1",
        f"export HF_DATASETS_CACHE={shlex.quote(linux_cache_root + '/datasets')}",
        f"export HUGGINGFACE_HUB_CACHE={shlex.quote(linux_cache_root + '/hub')}",
        "export TRANSFORMERS_OFFLINE=1",
    ]


def _build_pre_submit_proxy_exports() -> list[str]:
    values: dict[str, str] = {}
    for name in [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "SWE_BENCH_DOCKER_BUILD_HTTP_PROXY",
        "SWE_BENCH_DOCKER_BUILD_HTTPS_PROXY",
        "SWE_BENCH_DOCKER_BUILD_ALL_PROXY",
        "SWE_BENCH_DOCKER_BUILD_NO_PROXY",
    ]:
        value = os.environ.get(name)
        if value:
            values[name] = value

    default_build_proxy = _derive_default_docker_build_proxy(
        values.get("HTTP_PROXY") or values.get("http_proxy") or ""
    )
    if default_build_proxy:
        values.setdefault("SWE_BENCH_DOCKER_BUILD_HTTP_PROXY", default_build_proxy)
        values.setdefault("SWE_BENCH_DOCKER_BUILD_HTTPS_PROXY", default_build_proxy)
        values.setdefault("SWE_BENCH_DOCKER_BUILD_ALL_PROXY", default_build_proxy)
        values.setdefault(
            "SWE_BENCH_DOCKER_BUILD_NO_PROXY",
            "localhost,127.0.0.1,host.docker.internal",
        )

    lines: list[str] = []
    for name, value in values.items():
        lines.append(f"export {name}={shlex.quote(value)}")
    return lines


def _derive_default_docker_build_proxy(proxy_url: str) -> str:
    text = str(proxy_url or "").strip()
    if not text:
        return ""
    return re.sub(
        r"(://)(127\.0\.0\.1|localhost)(?=[:/]|$)",
        r"\1host.docker.internal",
        text,
        count=1,
        flags=re.IGNORECASE,
    )


def _materialize_pre_submit_instance_image_warmup_runner(output_dir: Path) -> Path:
    runner_path = output_dir / "warm_instance_image_runner.py"
    source_path = Path(__file__).resolve().parents[1] / "swebench_eval" / "warm_instance_image.py"
    runner_path.write_text(source_path.read_text(encoding="utf-8"), encoding="utf-8")
    return runner_path


def _infer_swebench_eval_root(repo_path: Path) -> Path | None:
    resolved = repo_path.resolve()
    for candidate in [resolved, *resolved.parents]:
        if (candidate / "SWE-bench").exists() and (candidate / "workspaces").exists():
            return candidate
        if candidate.name.lower() == "workspaces":
            parent = candidate.parent
            if (parent / "SWE-bench").exists():
                return parent
    return None


def _infer_huggingface_cache_root() -> Path | None:
    candidates = [os.environ.get("HF_HOME")]
    for candidate in candidates:
        if not candidate:
            continue
        path = Path(candidate)
        if path.exists():
            return path
    return None


def _run_oracle_rule_verification_commands(
    *,
    repo_path: Path,
    problem_statement: str,
    oracle_rules: list[dict[str, Any]],
    python_executable: str,
    output_dir: Path,
    attempt_label: str,
) -> list[dict[str, Any]]:
    commands = _build_oracle_rule_verification_commands(
        repo_path=repo_path,
        problem_statement=problem_statement,
        oracle_rules=oracle_rules,
        python_executable=python_executable,
        output_dir=output_dir,
        attempt_label=attempt_label,
    )
    if not commands:
        return []
    results = _run_pre_submit_verification_commands(
        repo_path=repo_path,
        commands=commands,
        output_dir=output_dir,
        attempt_label=f"{attempt_label}-oracle-rule",
    )
    for result in results:
        result["source"] = "oracle_rule"
    return results


def _build_oracle_rule_verification_commands(
    *,
    repo_path: Path,
    problem_statement: str,
    oracle_rules: list[dict[str, Any]],
    python_executable: str,
    output_dir: Path,
    attempt_label: str,
) -> list[str]:
    commands: list[str] = []
    callable_name = _extract_problem_statement_callable(problem_statement)
    if not callable_name:
        return []
    runner_path = _materialize_oracle_rule_runner(output_dir)

    for index, rule in enumerate(oracle_rules, start=1):
        kind = str(rule.get("kind") or "").strip()
        if kind != "datetime_two_digit_year_rollover":
            continue
        examples = rule.get("examples")
        if not isinstance(examples, list) or not examples:
            continue
        if not all(
            isinstance(example, dict)
            and isinstance(example.get("preserved_components"), dict)
            and isinstance(example.get("input_http_date"), str)
            and example.get("input_http_date").strip()
            for example in examples
        ):
            continue
        payload_path = output_dir / f"{attempt_label}-oracle-rule-{index}.json"
        payload = {
            "kind": kind,
            "examples": examples,
        }
        payload_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        command = (
            f"{_quote_command_token(python_executable)} "
            f"{_quote_command_token(str(runner_path))} "
            f"{_quote_command_token(str(payload_path))} "
            f"{_quote_command_token(callable_name)}"
        )
        commands.append(_with_checkout_pythonpath(command))
    return commands


def _materialize_oracle_rule_runner(output_dir: Path) -> Path:
    script_path = output_dir / "oracle_rule_runner.py"
    script_path.write_text(
        "\n".join([
            "import datetime as _dt",
            "import importlib",
            "import json",
            "import os",
            "import sys",
            "",
            "def main():",
            "    payload_path = sys.argv[1]",
            "    callable_name = sys.argv[2]",
            "    sys.path.insert(0, os.getcwd())",
            "    with open(payload_path, 'r', encoding='utf-8') as handle:",
            "        payload = json.load(handle)",
            "    module_name, attr_name = callable_name.rsplit('.', 1)",
            "    module = importlib.import_module(module_name)",
            "    func = getattr(module, attr_name)",
            "    failures = []",
            "    for example in payload.get('examples', []):",
            "        input_http_date = str(example.get('input_http_date', ''))",
            "        components = example.get('preserved_components') or {}",
            "        expected = _dt.datetime(",
            "            int(example['expected_full_year']),",
            "            int(components['month']),",
            "            int(components['day']),",
            "            int(components['hour']),",
            "            int(components['minute']),",
            "            int(components['second']),",
            "        )",
            "        parsed = func(input_http_date)",
            "        got = _dt.datetime.utcfromtimestamp(parsed)",
            "        if got != expected:",
            "            failures.append(f'{input_http_date} => {got!r} != {expected!r}')",
            "    if failures:",
            "        print('\\n'.join(failures))",
            "        raise SystemExit(1)",
            "    print('oracle rule passed')",
            "",
            "if __name__ == '__main__':",
            "    main()",
            "",
        ]),
        encoding="utf-8",
    )
    return script_path


def _extract_problem_statement_callable(problem_statement: str) -> str:
    lines = str(problem_statement or "").splitlines()
    if not lines:
        return ""
    first_line = lines[0].strip()
    match = re.match(
        r"(?P<callable>[A-Za-z_][A-Za-z0-9_\.]+)\s+two digit year check is incorrect$",
        first_line,
    )
    if not match:
        return ""
    return match.group("callable").strip()


def _format_pre_submit_failure(result: dict[str, Any]) -> str:
    command = str(result.get("command", "")).strip()
    parts = [command]
    returncode = result.get("returncode")
    if isinstance(returncode, int):
        parts.append(f"returncode: {returncode}")
    failure_summary = result.get("failure_summary")
    if isinstance(failure_summary, dict):
        error_codes = failure_summary.get("error_codes") or []
        exception_types = failure_summary.get("exception_types") or []
        failed_tests = failure_summary.get("failed_tests") or []
        assertion_excerpt = str(failure_summary.get("assertion_excerpt") or "").strip()
        if error_codes:
            parts.append("error_codes: " + ", ".join(error_codes[:8]))
        if exception_types:
            parts.append("exception_types: " + ", ".join(exception_types[:8]))
        if failed_tests:
            parts.append("failed_tests: " + ", ".join(failed_tests[:8]))
        if assertion_excerpt:
            parts.append("assertion_excerpt: " + assertion_excerpt)
    stdout_excerpt = _read_pre_submit_output_excerpt(result.get("stdout_path"))
    stderr_excerpt = _read_pre_submit_output_excerpt(result.get("stderr_path"))
    if stdout_excerpt:
        parts.append("stdout_tail: " + stdout_excerpt)
    if stderr_excerpt:
        parts.append("stderr_tail: " + stderr_excerpt)
    return " | ".join(part for part in parts if part)


def _format_classified_pre_submit_error(
    result: dict[str, Any],
    *,
    fail_to_pass: list[str],
    pass_to_pass: list[str],
) -> str:
    scope = _classify_pre_submit_semantic_scope(
        result,
        fail_to_pass=fail_to_pass,
        pass_to_pass=pass_to_pass,
    )
    prefix = {
        "fail_to_pass": "pre_submit_fail_to_pass_failed",
        "pass_to_pass": "pre_submit_pass_to_pass_regressed",
    }.get(scope, "pre_submit_verification_failed")
    return f"{prefix}: {_format_pre_submit_failure(result)}"


def _classify_pre_submit_semantic_scope(
    result: dict[str, Any],
    *,
    fail_to_pass: list[str],
    pass_to_pass: list[str],
) -> str:
    failure_summary = result.get("failure_summary")
    failed_tests: list[str] = []
    if isinstance(failure_summary, dict):
        failed_tests = _coerce_string_list(failure_summary.get("failed_tests"))

    if failed_tests:
        if _any_test_text_matches_hints(failed_tests, pass_to_pass):
            return "pass_to_pass"
        if _any_test_text_matches_hints(failed_tests, fail_to_pass):
            return "fail_to_pass"

    command = str(result.get("command") or "")
    if command:
        if _text_matches_any_test_hint(command, pass_to_pass):
            return "pass_to_pass"
        if _text_matches_any_test_hint(command, fail_to_pass):
            return "fail_to_pass"

    return "generic"


def _should_promote_environment_failure_to_semantic_retry(
    result: dict[str, Any],
    *,
    fail_to_pass: list[str],
    pass_to_pass: list[str],
) -> bool:
    scope = _classify_pre_submit_semantic_scope(
        result,
        fail_to_pass=fail_to_pass,
        pass_to_pass=pass_to_pass,
    )
    if scope == "generic":
        return False

    failure_summary = result.get("failure_summary")
    if not isinstance(failure_summary, dict):
        return False

    failed_tests = _coerce_string_list(failure_summary.get("failed_tests"))
    if failed_tests:
        return True

    assertion_excerpt = str(failure_summary.get("assertion_excerpt") or "").strip()
    output_excerpt = str(failure_summary.get("output_excerpt") or "").strip()
    if _looks_like_semantic_failure_text(assertion_excerpt):
        return True
    if _looks_like_semantic_failure_text(output_excerpt):
        return True
    if result.get("error") == "timeout" and output_excerpt:
        return True
    return False


def _looks_like_semantic_failure_text(text: str) -> bool:
    if not text:
        return False
    return bool(re.search(
        r"\bFAILED\s+[^\s]+::[^\s]+|"
        r"\b(?:FAIL|ERROR):\s+test[\w_]+\s+\(|"
        r"\bAssertionError\b|"
        r"\bSystemCheckError\b|"
        r"\([A-Za-z_][\w.]*\.[EW]\d+\)",
        text,
        re.IGNORECASE,
    ))


def _any_test_text_matches_hints(test_texts: list[str], hints: list[str]) -> bool:
    return any(_text_matches_any_test_hint(test_text, hints) for test_text in test_texts)


def _text_matches_any_test_hint(text: str, hints: list[str]) -> bool:
    normalized_text = _normalize_test_match_text(text)
    if not normalized_text:
        return False
    for hint in hints:
        for token in _test_hint_match_tokens(hint):
            if token and token in normalized_text:
                return True
    return False


def _test_hint_match_tokens(hint: str) -> list[str]:
    normalized = normalize_test_hint(hint)
    tokens: list[str] = []
    if normalized:
        node_id = str(normalized.get("node_id") or "")
        if node_id:
            normalized_node = _normalize_test_match_text(node_id)
            tokens.append(normalized_node)
            tokens.append(_normalize_test_match_text(node_id.rsplit("::", 1)[-1]))
        module = str(normalized.get("module") or "")
        class_name = str(normalized.get("class_name") or "")
        test_name = str(normalized.get("test_name") or "")
        if module and class_name and test_name:
            tokens.extend([
                _normalize_test_match_text(f"{module}.{class_name}.{test_name}"),
                _normalize_test_match_text(f"{class_name}.{test_name}"),
                _normalize_test_match_text(test_name),
            ])
    else:
        tokens.append(_normalize_test_match_text(hint))
        tokens.append(_normalize_test_match_text(hint.rsplit("::", 1)[-1]))
        tokens.append(_normalize_test_match_text(hint.rsplit(".", 1)[-1]))
    return _dedupe_strings([token for token in tokens if token])


def _normalize_test_match_text(value: str) -> str:
    text = str(value or "").strip().replace("\\", "/").lower()
    text = re.sub(r"\[[^\]]*\]", "", text)
    text = text.replace("::", ".")
    text = re.sub(r"\s+", " ", text)
    return text


def _summarize_pre_submit_failure(
    *,
    returncode: int,
    stdout: str,
    stderr: str,
) -> dict[str, Any]:
    combined = _ANSI_ESCAPE_PATTERN.sub("", f"{stdout}\n{stderr}")
    combined = combined.replace("\r\n", "\n")
    lines = [line.strip() for line in combined.splitlines() if line.strip()]
    exception_types = _dedupe_strings(re.findall(
        r"\b([A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Warning))\b",
        combined,
    ))
    error_codes = _dedupe_strings(re.findall(r"\(([A-Za-z_][\w.]*\.[EW]\d+)\)", combined))
    failed_tests = _extract_failed_tests(combined)
    assertion_lines = [
        line
        for line in lines
        if (
            "AssertionError" in line
            or line.startswith("assert ")
            or line.startswith("E   ")
            or "SystemCheckError:" in line
            or re.search(r"\([A-Za-z_][\w.]*\.[EW]\d+\)", line)
        )
    ]
    assertion_excerpt = _compact_excerpt(" ".join(assertion_lines[:4]), max_chars=600)
    output_excerpt = _compact_excerpt(" ".join(lines[-8:]), max_chars=1200)
    return {
        "returncode": returncode,
        "failed_tests": failed_tests,
        "exception_types": exception_types,
        "error_codes": error_codes,
        "assertion_excerpt": assertion_excerpt,
        "output_excerpt": output_excerpt,
    }


def _extract_failed_tests(output: str) -> list[str]:
    tests: list[str] = []
    tests.extend(re.findall(r"\bFAILED\s+([^\s]+::[^\s]+)", output))
    for match in re.finditer(
        r"^(?:FAIL|ERROR):\s+([A-Za-z_][A-Za-z0-9_]*)\s+\(([^)]+)\)",
        output,
        re.MULTILINE,
    ):
        test_name = match.group(1)
        qualified_case = match.group(2)
        tests.append(f"{qualified_case}.{test_name}")
    return _dedupe_strings(tests)


def _compact_excerpt(text: str, *, max_chars: int) -> str:
    excerpt = re.sub(r"\s+", " ", text).strip()
    if len(excerpt) > max_chars:
        excerpt = excerpt[:max_chars].rstrip() + "..."
    return excerpt


def _compact_multiline_excerpt(text: str, *, max_chars: int) -> str:
    excerpt = _ANSI_ESCAPE_PATTERN.sub("", text).strip()
    if len(excerpt) > max_chars:
        excerpt = excerpt[:max_chars].rstrip() + "\n... truncated for focus."
    return excerpt


def _read_pre_submit_output_excerpt(path_value: Any, *, max_lines: int = 8, max_chars: int = 1200) -> str:
    if not isinstance(path_value, str) or not path_value.strip():
        return ""
    path = Path(path_value)
    if not path.exists() or not path.is_file():
        return ""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    selected = lines[-max_lines:]
    text = "\n".join(selected).strip()
    text = _ANSI_ESCAPE_PATTERN.sub("", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_chars:
        text = text[:max_chars].rstrip() + "..."
    return text


def _resolve_pre_submit_verification_commands(
    *,
    config: WrapperConfig,
    spec: InstanceSpec,
    repo_path: Path,
    output_dir: Path | None = None,
) -> list[str]:
    explicit_commands = spec.pre_submit_verification_commands or []
    if explicit_commands:
        return explicit_commands

    enabled = (
        spec.auto_pre_submit_verification
        if spec.auto_pre_submit_verification is not None
        else config.auto_pre_submit_verification
    )
    if not enabled:
        return []

    include_pass_to_pass = (
        spec.auto_pre_submit_include_pass_to_pass
        if spec.auto_pre_submit_include_pass_to_pass is not None
        else config.auto_pre_submit_include_pass_to_pass
    )
    docker_setup_command = (
        spec.pre_submit_docker_setup_command
        if spec.pre_submit_docker_setup_command is not None
        else config.pre_submit_docker_setup_command
    )
    apply_test_patch = (
        spec.pre_submit_apply_test_patch
        if spec.pre_submit_apply_test_patch is not None
        else config.pre_submit_apply_test_patch
    )
    test_patch_file_path = None
    if (
        apply_test_patch
        and spec.test_patch.strip()
        and output_dir is not None
        and _is_docker_apply_patch_runner(config.auto_pre_submit_runner)
    ):
        test_patch_file_path = _materialize_pre_submit_test_patch(
            output_dir=output_dir,
            test_patch=spec.test_patch,
        )
    commands = _build_auto_pre_submit_commands(
        instance_id=spec.instance_id,
        repo_path=repo_path,
        fail_to_pass=spec.fail_to_pass or [],
        pass_to_pass=spec.pass_to_pass or [],
        include_pass_to_pass=include_pass_to_pass,
        python_executable=config.pre_submit_python_executable,
        runner=config.auto_pre_submit_runner,
        wsl_distro=config.pre_submit_wsl_distro,
        docker_image_template=config.pre_submit_docker_image_template,
        docker_setup_command=docker_setup_command,
        apply_test_patch=apply_test_patch,
        test_patch=spec.test_patch,
        test_patch_file_path=test_patch_file_path,
    )
    return commands[: config.auto_pre_submit_max_commands]


def _classify_semantic_gate_status(
    *,
    config: WrapperConfig,
    spec: InstanceSpec,
    repo_path: Path,
    effective_pre_submit_verification_commands: list[str],
) -> str:
    if spec.pre_submit_verification_commands:
        return "issue_repro_backed"

    include_pass_to_pass = (
        spec.auto_pre_submit_include_pass_to_pass
        if spec.auto_pre_submit_include_pass_to_pass is not None
        else config.auto_pre_submit_include_pass_to_pass
    )
    docker_setup_command = (
        spec.pre_submit_docker_setup_command
        if spec.pre_submit_docker_setup_command is not None
        else config.pre_submit_docker_setup_command
    )
    visible_local_commands = _build_auto_pre_submit_commands(
        instance_id=spec.instance_id,
        repo_path=repo_path,
        fail_to_pass=spec.fail_to_pass or [],
        pass_to_pass=spec.pass_to_pass or [],
        include_pass_to_pass=include_pass_to_pass,
        python_executable=config.pre_submit_python_executable,
        runner=config.auto_pre_submit_runner,
        wsl_distro=config.pre_submit_wsl_distro,
        docker_image_template=config.pre_submit_docker_image_template,
        docker_setup_command=docker_setup_command,
        apply_test_patch=False,
        test_patch="",
        test_patch_file_path=None,
    )
    if visible_local_commands:
        return "visible_local"

    if effective_pre_submit_verification_commands and _supports_test_patch_backed_semantic_gate(
        config=config,
        spec=spec,
    ):
        return "test_patch_backed"

    return "unavailable"


def _supports_test_patch_backed_semantic_gate(
    *,
    config: WrapperConfig,
    spec: InstanceSpec,
) -> bool:
    apply_test_patch = (
        spec.pre_submit_apply_test_patch
        if spec.pre_submit_apply_test_patch is not None
        else config.pre_submit_apply_test_patch
    )
    return (
        _is_docker_apply_patch_runner(config.auto_pre_submit_runner)
        and apply_test_patch
        and bool(spec.test_patch.strip())
    )


def _materialize_pre_submit_test_patch(*, output_dir: Path, test_patch: str) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    patch_path = output_dir / "pre-submit-test.patch"
    patch_text = test_patch if test_patch.endswith("\n") else test_patch + "\n"
    with patch_path.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(patch_text)
    return patch_path


def _resolve_reject_removed_python_definitions(
    *,
    config: WrapperConfig,
    spec: InstanceSpec,
) -> bool:
    if spec.reject_removed_python_definitions is not None:
        return spec.reject_removed_python_definitions
    return config.reject_removed_python_definitions


def _resolve_reject_pre_submit_environment_failures(
    *,
    config: WrapperConfig,
    spec: InstanceSpec,
) -> bool:
    if spec.reject_pre_submit_environment_failures is not None:
        return spec.reject_pre_submit_environment_failures
    return config.reject_pre_submit_environment_failures


def _build_pre_submit_instance_image_warmup_context(
    *,
    config: WrapperConfig,
    spec: InstanceSpec,
) -> PreSubmitInstanceImageWarmupContext | None:
    if not config.auto_pre_submit_warm_instance_image_on_missing:
        return None
    if not _is_docker_pre_submit_runner(config.auto_pre_submit_runner):
        return None
    return PreSubmitInstanceImageWarmupContext(
        instance_id=spec.instance_id,
        wsl_distro=config.pre_submit_wsl_distro,
        dataset_name=config.pre_submit_dataset_name,
        dataset_split=config.pre_submit_dataset_split,
        image_namespace=config.pre_submit_image_namespace,
        instance_image_tag=config.pre_submit_instance_image_tag,
        env_image_tag=config.pre_submit_env_image_tag,
        enabled=True,
    )


def _build_auto_pre_submit_commands(
    *,
    instance_id: str = "",
    repo_path: Path,
    fail_to_pass: list[str],
    pass_to_pass: list[str],
    include_pass_to_pass: bool,
    python_executable: str,
    runner: str = "local",
    wsl_distro: str = "Ubuntu-24.04",
    docker_image_template: str = "sweb.eval.x86_64.{instance_id}:latest",
    docker_setup_command: str = "",
    apply_test_patch: bool = False,
    test_patch: str = "",
    test_patch_file_path: Path | None = None,
) -> list[str]:
    commands: list[str] = []
    commands.extend(_build_precise_commands_from_hints(
        instance_id=instance_id,
        repo_path=repo_path,
        hints=fail_to_pass,
        python_executable=python_executable,
        runner=runner,
        wsl_distro=wsl_distro,
        docker_image_template=docker_image_template,
        docker_setup_command=docker_setup_command,
        apply_test_patch=apply_test_patch,
        test_patch=test_patch,
        test_patch_file_path=test_patch_file_path,
    ))
    if include_pass_to_pass:
        commands.extend(_build_precise_commands_from_hints(
            instance_id=instance_id,
            repo_path=repo_path,
            hints=pass_to_pass,
            python_executable=python_executable,
            runner=runner,
            wsl_distro=wsl_distro,
            docker_image_template=docker_image_template,
            docker_setup_command=docker_setup_command,
            apply_test_patch=apply_test_patch,
            test_patch=test_patch,
            test_patch_file_path=test_patch_file_path,
    ))
    return _dedupe_strings(commands)


def _build_precise_commands_from_hints(
    *,
    instance_id: str,
    repo_path: Path,
    hints: list[str],
    python_executable: str,
    runner: str,
    wsl_distro: str,
    docker_image_template: str,
    docker_setup_command: str,
    apply_test_patch: bool = False,
    test_patch: str = "",
    test_patch_file_path: Path | None = None,
) -> list[str]:
    if not hints:
        return []

    command_python = "python" if _is_docker_pre_submit_runner(runner) else _quote_command_token(python_executable)
    runtests_path = repo_path / "tests" / "runtests.py"
    if runtests_path.exists():
        has_unittest_style_hints = any(
            (normalize_test_hint(hint) or {}).get("kind") == "file-keyword"
            for hint in hints
        )
        django_labels = _build_django_runtests_labels(
            repo_path,
            hints,
            runner=runner,
            apply_test_patch=apply_test_patch,
            test_patch=test_patch,
        )
        if django_labels:
            return [
                _wrap_pre_submit_command(
                    "{} tests/runtests.py {}".format(
                        command_python,
                        " ".join(django_labels[:8]),
                    ),
                    instance_id=instance_id,
                    repo_path=repo_path,
                    runner=runner,
                    wsl_distro=wsl_distro,
                    docker_image_template=docker_image_template,
                    docker_setup_command=docker_setup_command,
                    apply_test_patch=apply_test_patch,
                    test_patch=test_patch,
                    test_patch_file_path=test_patch_file_path,
                )
            ]
        if has_unittest_style_hints:
            return []

    commands: list[str] = []
    node_ids = _dedupe_strings([
        normalized["node_id"]
        for hint in hints
        if (normalized := normalize_test_hint(hint))
        and normalized.get("kind") == "nodeid"
        and (
            _local_pytest_nodeid_exists(
                repo_path=repo_path,
                node_id=normalized["node_id"],
            )
            or (
                _supports_pytest_nodeid_from_test_patch(
                    runner=runner,
                    apply_test_patch=apply_test_patch,
                    test_patch=test_patch,
                )
                and _test_patch_makes_pytest_nodeid_collectable(
                    repo_path=repo_path,
                    node_id=normalized["node_id"],
                    test_patch=test_patch,
                )
            )
        )
    ])
    if node_ids:
        commands.append(
            _wrap_pre_submit_command(
                "{} -m pytest -xvs {}".format(
                    command_python,
                    " ".join(node_ids[:8]),
                ),
                instance_id=instance_id,
                repo_path=repo_path,
                runner=runner,
                wsl_distro=wsl_distro,
                docker_image_template=docker_image_template,
                docker_setup_command=docker_setup_command,
                apply_test_patch=apply_test_patch,
                test_patch=test_patch,
                test_patch_file_path=test_patch_file_path,
            )
        )

    keyword_hints = [
        hint
        for hint in hints
        if (normalized := normalize_test_hint(hint))
        and normalized.get("kind") == "file-keyword"
        and (
            _local_file_keyword_target_exists(
                repo_path=repo_path,
                normalized_hint=normalized,
            )
            or (
                _supports_pytest_nodeid_from_test_patch(
                    runner=runner,
                    apply_test_patch=apply_test_patch,
                    test_patch=test_patch,
                )
                and _test_patch_makes_file_keyword_collectable(
                    repo_path=repo_path,
                    normalized_hint=normalized,
                    test_patch=test_patch,
                )
            )
        )
    ]

    for command in build_pytest_commands_from_hints(keyword_hints):
        if " -k " not in command:
            continue
        file_match = re.search(r"pytest\s+-xvs\s+([^\s]+)\s+-k\s+", command)
        if not file_match:
            continue
        if not (repo_path / file_match.group(1)).exists():
            continue
        if not _is_docker_pre_submit_runner(runner):
            command = command.replace("python ", f"{_quote_command_token(python_executable)} ", 1)
        commands.append(
            _wrap_pre_submit_command(
                command,
                instance_id=instance_id,
                repo_path=repo_path,
                runner=runner,
                wsl_distro=wsl_distro,
                docker_image_template=docker_image_template,
                docker_setup_command=docker_setup_command,
                apply_test_patch=apply_test_patch,
                test_patch=test_patch,
                test_patch_file_path=test_patch_file_path,
            )
        )
    return _dedupe_strings(commands)


def _local_file_keyword_target_exists(
    *,
    repo_path: Path,
    normalized_hint: dict[str, str],
) -> bool:
    file_path = normalized_hint.get("file_path") or ""
    class_name = normalized_hint.get("class_name") or ""
    test_name = normalized_hint.get("test_name") or ""
    if not file_path or not class_name or not test_name:
        return False
    source_path = repo_path / file_path
    if not source_path.exists():
        return False
    try:
        tree = ast.parse(source_path.read_text(encoding="utf-8"), filename=str(source_path))
    except (OSError, SyntaxError, UnicodeDecodeError):
        return False
    return _pytest_target_path_exists(tree.body, [class_name, test_name])


def _test_patch_makes_file_keyword_collectable(
    *,
    repo_path: Path,
    normalized_hint: dict[str, str],
    test_patch: str,
) -> bool:
    file_path = normalized_hint.get("file_path") or ""
    class_name = normalized_hint.get("class_name") or ""
    test_name = normalized_hint.get("test_name") or ""
    if not file_path or not class_name or not test_name or not test_patch.strip():
        return False
    patched_source = _build_patched_python_source_for_file(
        repo_path=repo_path,
        changed_file=file_path,
        patch_text=test_patch,
    )
    if patched_source is None:
        return False
    try:
        tree = ast.parse(patched_source, filename=file_path)
    except SyntaxError:
        return False
    return _pytest_target_path_exists(tree.body, [class_name, test_name])


def _build_django_runtests_labels(
    repo_path: Path,
    hints: list[str],
    *,
    runner: str = "local",
    apply_test_patch: bool = False,
    test_patch: str = "",
) -> list[str]:
    labels: list[str] = []
    for hint in hints:
        normalized = normalize_test_hint(hint)
        if not normalized or normalized.get("kind") != "file-keyword":
            continue
        module = normalized.get("module")
        class_name = normalized.get("class_name")
        test_name = normalized.get("test_name")
        if not module or not class_name or not test_name:
            continue
        if not _django_test_method_exists(
            repo_path=repo_path,
            module=module,
            class_name=class_name,
            test_name=test_name,
        ) and not (
            _supports_pytest_nodeid_from_test_patch(
                runner=runner,
                apply_test_patch=apply_test_patch,
                test_patch=test_patch,
            )
            and _test_patch_adds_django_method(
                repo_path=repo_path,
                test_patch=test_patch,
                module=module,
                class_name=class_name,
                test_name=test_name,
            )
        ):
            continue
        labels.append(f"{module}.{class_name}.{test_name}")
    return _dedupe_strings(labels)


def _django_test_method_exists(
    *,
    repo_path: Path,
    module: str,
    class_name: str,
    test_name: str,
) -> bool:
    source_path = repo_path / "tests" / Path(*module.split(".")).with_suffix(".py")
    if not source_path.exists():
        return False
    try:
        tree = ast.parse(source_path.read_text(encoding="utf-8"), filename=str(source_path))
    except (OSError, SyntaxError, UnicodeDecodeError):
        return False
    for node in tree.body:
        if not isinstance(node, ast.ClassDef) or node.name != class_name:
            continue
        for item in node.body:
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and item.name == test_name:
                return True
    return False


def _test_patch_adds_django_method(
    *,
    repo_path: Path,
    test_patch: str,
    module: str,
    class_name: str,
    test_name: str,
) -> bool:
    if not test_patch.strip():
        return False

    source_path = "tests/" + "/".join(module.split(".")) + ".py"
    if not _test_patch_explicitly_adds_method(test_patch=test_patch, test_name=test_name):
        return False
    patched_source = _build_patched_python_source_for_file(
        repo_path=repo_path,
        changed_file=source_path,
        patch_text=test_patch,
    )
    if patched_source is None:
        return False
    try:
        tree = ast.parse(patched_source, filename=source_path)
    except SyntaxError:
        return False
    if _django_class_method_exists_in_tree(
        tree=tree,
        class_name=class_name,
        test_name=test_name,
    ):
        return True
    return False


def _supports_pytest_nodeid_from_test_patch(
    *,
    runner: str,
    apply_test_patch: bool,
    test_patch: str,
) -> bool:
    return (
        _is_docker_apply_patch_runner(runner)
        and apply_test_patch
        and bool(test_patch.strip())
    )


def _test_patch_makes_pytest_nodeid_collectable(
    *,
    repo_path: Path,
    node_id: str,
    test_patch: str,
) -> bool:
    if not test_patch.strip():
        return False

    file_path, _, test_path = node_id.strip().replace("\\", "/").partition("::")
    if not file_path:
        return False

    patched_source = _build_patched_python_source_for_file(
        repo_path=repo_path,
        changed_file=file_path,
        patch_text=test_patch,
    )
    if patched_source is None:
        return False

    target_path = [part for part in test_path.split("::") if part]
    if not target_path:
        return True

    try:
        tree = ast.parse(patched_source, filename=file_path)
    except SyntaxError:
        return False
    return _pytest_target_path_exists(tree.body, target_path)


def _build_patched_python_source_for_file(
    *,
    repo_path: Path,
    changed_file: str,
    patch_text: str,
) -> str | None:
    normalized_file = changed_file.replace("\\", "/")
    hunks = [
        hunk
        for hunk in _parse_patch_hunks(patch_text, changed_files=[normalized_file])
        if hunk.file == normalized_file
    ]
    if not hunks:
        return None

    source_path = repo_path / normalized_file
    try:
        base_source = source_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        base_source = ""
    base_lines = base_source.splitlines()
    rendered_lines: list[str] = []
    source_index = 0

    for hunk in hunks:
        target_index = max(hunk.old_start - 1, 0)
        rendered_lines.extend(base_lines[source_index:target_index])
        source_index = target_index
        for line in hunk.lines:
            if line.kind == " ":
                rendered_lines.append(line.text)
                source_index += 1
            elif line.kind == "-":
                source_index += 1
            elif line.kind == "+":
                rendered_lines.append(line.text)
        source_index = min(source_index, len(base_lines))

    rendered_lines.extend(base_lines[source_index:])
    patched_source = "\n".join(rendered_lines)
    return patched_source + ("\n" if patched_source else "")


def _django_class_method_exists_in_tree(
    *,
    tree: ast.AST,
    class_name: str,
    test_name: str,
) -> bool:
    for node in getattr(tree, "body", []):
        if not isinstance(node, ast.ClassDef) or node.name != class_name:
            continue
        for item in node.body:
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and item.name == test_name:
                return True
    return False


def _django_class_exists(
    *,
    repo_path: Path,
    module: str,
    class_name: str,
) -> bool:
    source_path = repo_path / "tests" / Path(*module.split(".")).with_suffix(".py")
    if not source_path.exists():
        return False
    try:
        tree = ast.parse(source_path.read_text(encoding="utf-8"), filename=str(source_path))
    except (OSError, SyntaxError, UnicodeDecodeError):
        return False
    return any(
        isinstance(node, ast.ClassDef) and node.name == class_name
        for node in tree.body
    )


def _test_patch_explicitly_adds_method(*, test_patch: str, test_name: str) -> bool:
    method_pattern = re.compile(
        rf"^\+\s+def\s+{re.escape(test_name)}\s*\(",
        re.MULTILINE,
    )
    return bool(method_pattern.search(test_patch))


def _local_pytest_nodeid_exists(*, repo_path: Path, node_id: str) -> bool:
    file_path, _, test_path = node_id.strip().replace("\\", "/").partition("::")
    if not file_path:
        return False

    source_path = repo_path / file_path
    if not source_path.exists():
        return False
    if not test_path:
        return True

    try:
        tree = ast.parse(source_path.read_text(encoding="utf-8"), filename=str(source_path))
    except (OSError, SyntaxError, UnicodeDecodeError):
        return False

    target_path = [part for part in test_path.split("::") if part]
    if not target_path:
        return True

    return _pytest_target_path_exists(tree.body, target_path)


def _pytest_target_path_exists(
    statements: list[ast.stmt],
    target_path: list[str],
) -> bool:
    if not target_path:
        return False

    target_name = target_path[0]
    remaining_path = target_path[1:]
    for statement in statements:
        if isinstance(statement, ast.ClassDef) and statement.name == target_name:
            if not remaining_path:
                return True
            if _pytest_target_path_exists(statement.body, remaining_path):
                return True
            continue

        if (
            isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef))
            and statement.name == target_name
            and not remaining_path
        ):
            return True

    return False


def _with_checkout_pythonpath(command: str) -> str:
    if os.name == "nt":
        return "set PYTHONDONTWRITEBYTECODE=1&& set PYTHONPATH=%CD%;%CD%\\tests&& " + command
    return (
        'PYTHONDONTWRITEBYTECODE=1 '
        'PYTHONPATH="$PWD:$PWD/tests${PYTHONPATH:+:$PYTHONPATH}" '
        + command
    )


def _wrap_pre_submit_command(
    command: str,
    *,
    instance_id: str,
    repo_path: Path,
    runner: str,
    wsl_distro: str,
    docker_image_template: str,
    docker_setup_command: str,
    apply_test_patch: bool = False,
    test_patch: str = "",
    test_patch_file_path: Path | None = None,
) -> str:
    if _is_docker_pre_submit_runner(runner):
        image = docker_image_template.format(instance_id=instance_id)
        linux_repo_path = _windows_path_to_wsl_path(repo_path)
        use_internal_testbed = _is_docker_apply_patch_runner(runner)
        test_command = (
            'PYTHONDONTWRITEBYTECODE=1 '
            'PYTHONPATH="/testbed:/testbed/tests${PYTHONPATH:+:$PYTHONPATH}" '
            + command
        )
        use_mounted_test_patch = (
            use_internal_testbed
            and apply_test_patch
            and test_patch_file_path is not None
        )
        if use_mounted_test_patch:
            test_command = "git apply -v /tmp/swebench-test.patch && " + test_command
        elif use_internal_testbed and apply_test_patch and test_patch.strip():
            test_command = (
                "echo 'pre_submit_apply_test_patch requires a mounted "
                "/tmp/swebench-test.patch file' >&2; exit 97"
            )
        inner_command = test_command
        setup_command = docker_setup_command.strip()
        if setup_command:
            inner_command = setup_command + " && " + inner_command
        if use_internal_testbed:
            patch_command = (
                "git config --global --add safe.directory /candidate && "
                "git -C /candidate -c core.fileMode=false diff --binary "
                "--ignore-cr-at-eol --no-ext-diff > /tmp/candidate.patch && "
                "if [ -s /tmp/candidate.patch ]; then "
                "git apply --ignore-space-change -v /tmp/candidate.patch; "
                "fi"
            )
            inner_command = patch_command + " && " + inner_command
        quoted_image = shlex.quote(image)
        if use_internal_testbed:
            volume_mounts = [f"-v {shlex.quote(linux_repo_path + ':/candidate:ro')}"]
            if use_mounted_test_patch and test_patch_file_path is not None:
                linux_test_patch_path = _windows_path_to_wsl_path(test_patch_file_path)
                volume_mounts.append(
                    f"-v {shlex.quote(linux_test_patch_path + ':/tmp/swebench-test.patch:ro')}"
                )
            volume_args = " ".join(volume_mounts)
        else:
            volume_args = f"-v {shlex.quote(linux_repo_path + ':/testbed')}"
        docker_command = (
            f"docker image inspect {quoted_image} >/dev/null 2>&1 || "
            f"(echo {shlex.quote('No such image: ' + image)} >&2; exit 127); "
            f"docker run --rm {volume_args} "
            f"-w /testbed {quoted_image} /bin/bash -lc {shlex.quote(inner_command)}"
        )
        return (
            f"wsl -d {_quote_command_token(wsl_distro)} sh -lc "
            f"{_quote_windows_double(docker_command)}"
        )
    return _with_checkout_pythonpath(command)


def _is_docker_pre_submit_runner(value: str) -> bool:
    normalized = value.strip().lower().replace("-", "_")
    return normalized in {
        "docker_instance",
        "wsl_docker_instance",
        "swebench_docker",
        "docker_instance_apply_patch",
        "wsl_docker_instance_apply_patch",
        "swebench_docker_apply_patch",
    }


def _is_docker_apply_patch_runner(value: str) -> bool:
    return value.strip().lower().replace("-", "_") in {
        "docker_instance_apply_patch",
        "wsl_docker_instance_apply_patch",
        "swebench_docker_apply_patch",
    }


def _windows_path_to_wsl_path(path: Path) -> str:
    text = str(path.resolve()).replace("\\", "/")
    match = re.match(r"^([A-Za-z]):/(.*)$", text)
    if not match:
        return text
    drive = match.group(1).lower()
    rest = match.group(2)
    return f"/mnt/{drive}/{rest}"


def _quote_windows_double(value: str) -> str:
    return '"' + value.replace('"', r'\"') + '"'


def _quote_command_token(value: str) -> str:
    if not value:
        return "python"
    if os.name == "nt":
        if re.search(r"\s", value) and not (value.startswith('"') and value.endswith('"')):
            return f'"{value}"'
        return value
    return value


def _format_syntax_error(changed_file: str, source: str, error: SyntaxError) -> str:
    line_number = error.lineno or 0
    message = f"python_syntax_error: {changed_file}:{line_number}:{error.msg}"
    context = _source_context_for_error(source, line_number)
    if context:
        message += " | context: " + context
    return message


def _source_context_for_error(source: str, line_number: int, *, radius: int = 3) -> str:
    if line_number <= 0:
        return ""
    lines = source.splitlines()
    if not lines:
        return ""
    start = max(1, line_number - radius)
    end = min(len(lines), line_number + radius)
    snippets: list[str] = []
    for current_line_number in range(start, end + 1):
        text = lines[current_line_number - 1].strip()
        if len(text) > 120:
            text = text[:117].rstrip() + "..."
        marker = ">>" if current_line_number == line_number else "  "
        snippets.append(f"{marker}L{current_line_number}:{text}")
    return " || ".join(snippets)


def _python_definition_boundary_errors(
    *,
    repo_path: Path,
    changed_file: str,
    current_source: str,
) -> list[str]:
    base_source = _read_git_head_text(repo_path=repo_path, changed_file=changed_file)
    if base_source is None:
        return []
    try:
        base_definitions = _collect_python_definitions(base_source)
        current_definitions = _collect_python_definitions(current_source)
    except SyntaxError:
        return []
    missing_qualified = sorted(set(base_definitions) - set(current_definitions))
    if not missing_qualified:
        return []

    current_by_leaf: dict[tuple[str, str], list[str]] = {}
    for qualified_name, definition in current_definitions.items():
        key = (definition["kind"], definition["name"])
        current_by_leaf.setdefault(key, []).append(qualified_name)

    moved: list[str] = []
    missing: list[str] = []
    for qualified_name in missing_qualified:
        definition = base_definitions[qualified_name]
        replacements = [
            candidate
            for candidate in sorted(current_by_leaf.get((definition["kind"], definition["name"]), []))
            if candidate != qualified_name
        ]
        if replacements:
            moved.append(f"{qualified_name} -> {', '.join(replacements[:3])}")
        else:
            missing.append(qualified_name)

    errors: list[str] = []
    if moved:
        errors.append("moved_python_definitions: " + "; ".join(moved))
    if missing:
        errors.append("missing_python_definitions: " + ", ".join(missing))
    return errors


def _read_git_head_text(*, repo_path: Path, changed_file: str) -> str | None:
    try:
        process = subprocess.run(
            ["git", "show", f"HEAD:{changed_file}"],
            cwd=repo_path,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return None
    if process.returncode != 0:
        return None
    return process.stdout


def _collect_python_function_infos(source: str) -> list[_PythonFunctionInfo]:
    tree = ast.parse(source)
    functions: list[_PythonFunctionInfo] = []

    class FunctionVisitor(ast.NodeVisitor):
        def __init__(self) -> None:
            self.stack: list[str] = []

        def visit_ClassDef(self, node: ast.ClassDef) -> None:
            self.stack.append(node.name)
            self.generic_visit(node)
            self.stack.pop()

        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            self._record(node)

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            self._record(node)

        def _record(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
            functions.append(_PythonFunctionInfo(
                qualified_name=".".join([*self.stack, node.name]),
                lineno=getattr(node, "lineno", 0),
                end_lineno=getattr(node, "end_lineno", getattr(node, "lineno", 0)),
                node=node,
            ))
            self.stack.append(node.name)
            self.generic_visit(node)
            self.stack.pop()

    FunctionVisitor().visit(tree)
    return functions


def _find_enclosing_python_function(
    functions: list[_PythonFunctionInfo],
    line_number: int | None,
) -> _PythonFunctionInfo | None:
    if not line_number:
        return None
    candidates = [
        function
        for function in functions
        if function.lineno <= line_number <= function.end_lineno
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda function: function.end_lineno - function.lineno)


def _analyze_function_local_name(function_node: ast.AST, name: str) -> dict[str, Any]:
    assign_lines: list[int] = []
    load_lines: list[int] = []
    global_names: set[str] = set()
    nonlocal_names: set[str] = set()

    class LocalNameVisitor(ast.NodeVisitor):
        def visit_Name(self, node: ast.Name) -> None:
            if node.id != name:
                return
            if isinstance(node.ctx, ast.Store):
                assign_lines.append(getattr(node, "lineno", 0))
            elif isinstance(node.ctx, ast.Load):
                load_lines.append(getattr(node, "lineno", 0))

        def visit_Global(self, node: ast.Global) -> None:
            global_names.update(node.names)

        def visit_Nonlocal(self, node: ast.Nonlocal) -> None:
            nonlocal_names.update(node.names)

        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            return

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            return

        def visit_ClassDef(self, node: ast.ClassDef) -> None:
            return

        def visit_Lambda(self, node: ast.Lambda) -> None:
            return

    visitor = LocalNameVisitor()
    for statement in getattr(function_node, "body", []):
        visitor.visit(statement)
    return {
        "assign_lines": sorted(line for line in assign_lines if line),
        "load_lines": sorted(line for line in load_lines if line),
        "is_global_or_nonlocal": name in global_names or name in nonlocal_names,
    }


def _latest_assignment_before_line(assign_lines: list[int], line_number: int) -> int:
    candidates = [
        assign_line
        for assign_line in assign_lines
        if assign_line and assign_line <= line_number
    ]
    if not candidates:
        return 0
    return max(candidates)


def _has_non_deleted_assignment_after_hunk_line(
    hunk: _PatchHunk,
    *,
    start_index: int,
    name: str,
) -> bool:
    for line in hunk.lines[start_index + 1:]:
        if line.kind == "-":
            continue
        if _extract_simple_local_assignment_name(line.text) == name:
            return True
    return False


def _syntax_error_likely_control_flow_boundary(error: str) -> bool:
    detail = error.split(":", 1)[1].strip() if ":" in error else error
    lowered = detail.lower()
    if re.search(
        r"after '(?:if|elif|else|for|while|try|except|finally|with)' statement|"
        r"expected an indented block",
        lowered,
    ):
        return True
    context_lines = _extract_syntax_error_context_lines(detail)
    if any(_line_is_python_control_flow_header(context_line) for context_line in context_lines):
        return True
    return _syntax_error_context_looks_like_return_boundary_bleed(context_lines)


def _syntax_error_context_looks_like_return_boundary_bleed(context_lines: list[str]) -> bool:
    stripped = [line.strip() for line in context_lines if line.strip()]
    saw_return = False
    saw_post_return_assignment = False
    for line in stripped:
        if line == "return" or line.startswith("return "):
            saw_return = True
            continue
        if not saw_return:
            continue
        if _line_is_python_control_flow_header(line) or re.match(r"^(?:except|finally)\b", line):
            return True
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?\s*=", line):
            saw_post_return_assignment = True
            continue
        if saw_post_return_assignment and re.match(r"^(?:raise|return|pass|continue|break)\b", line):
            return True
    return False


def _syntax_error_likely_test_literal_boundary(error: str) -> bool:
    detail = error.split(":", 1)[1].strip() if ":" in error else error
    context_lines = _extract_syntax_error_context_lines(detail)
    if not any(_looks_like_python_definition_line(line) for line in context_lines):
        return False
    return any(
        _line_looks_like_python_literal_fragment(line)
        for line in context_lines
        if not _looks_like_python_definition_line(line)
    )


def _extract_syntax_error_context_lines(detail: str) -> list[str]:
    _main_detail, _separator, context = detail.partition(" | context: ")
    if not context:
        return []
    lines: list[str] = []
    for snippet in context.split("||"):
        text = snippet.strip()
        if ":" in text:
            text = text.split(":", 1)[1].strip()
        if text:
            lines.append(text)
    return lines


def _line_looks_like_python_literal_fragment(line: str) -> bool:
    stripped = line.strip()
    if not stripped:
        return False
    if re.match(r'^[rubf]*["\']', stripped, re.IGNORECASE):
        return True
    if stripped.endswith((",", "[", "(", "{")):
        return True
    if stripped in {"[", "(", "{", "]", ")", "}"}:
        return True
    return False


def _removed_local_assignment_later_use_errors(
    *,
    repo_path: Path,
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    errors: list[str] = []
    current_sources: dict[str, str] = {}
    base_sources: dict[str, str | None] = {}
    base_functions_by_file: dict[str, list[_PythonFunctionInfo]] = {}
    current_functions_by_file: dict[str, dict[str, _PythonFunctionInfo]] = {}
    cluster_candidates: dict[tuple[str, str, int, int], list[dict[str, Any]]] = {}

    for hunk in _parse_patch_hunks(patch_text, changed_files=changed_files):
        if hunk.file not in implementation_files:
            continue

        if hunk.file not in current_sources:
            source_path = repo_path / hunk.file
            if not source_path.exists():
                current_sources[hunk.file] = ""
            else:
                try:
                    with tokenize.open(str(source_path)) as handle:
                        current_sources[hunk.file] = handle.read()
                except (OSError, SyntaxError, UnicodeDecodeError):
                    current_sources[hunk.file] = ""

        if hunk.file not in base_sources:
            base_sources[hunk.file] = _read_git_head_text(repo_path=repo_path, changed_file=hunk.file)

        if hunk.file not in base_functions_by_file:
            base_source = base_sources[hunk.file]
            if not base_source:
                base_functions_by_file[hunk.file] = []
            else:
                try:
                    base_functions_by_file[hunk.file] = _collect_python_function_infos(base_source)
                except SyntaxError:
                    base_functions_by_file[hunk.file] = []

        if hunk.file not in current_functions_by_file:
            current_source = current_sources[hunk.file]
            if not current_source:
                current_functions_by_file[hunk.file] = {}
            else:
                try:
                    current_functions_by_file[hunk.file] = {
                        function.qualified_name: function
                        for function in _collect_python_function_infos(current_source)
                    }
                except SyntaxError:
                    current_functions_by_file[hunk.file] = {}

        base_functions = base_functions_by_file[hunk.file]
        current_functions = current_functions_by_file[hunk.file]

        for index, patch_line in enumerate(hunk.lines):
            if patch_line.kind != "-":
                continue
            name = _extract_simple_local_assignment_name(patch_line.text)
            if not name:
                continue

            base_function = _find_enclosing_python_function(base_functions, patch_line.old_lineno)
            if base_function is None:
                continue
            base_analysis = _analyze_function_local_name(base_function.node, name)
            same_hunk_later_use = any(
                _line_mentions_name_as_load(later_line.text, name)
                for later_line in hunk.lines[index + 1:]
            )
            base_later_use = any(
                load_line > (patch_line.old_lineno or 0)
                for load_line in base_analysis.get("load_lines", [])
            )
            if not same_hunk_later_use and not base_later_use:
                continue

            first_base_later_load = min(
                load_line
                for load_line in base_analysis.get("load_lines", [])
                if load_line > (patch_line.old_lineno or 0)
            ) if base_later_use else 0
            if first_base_later_load:
                latest_base_assignment = _latest_assignment_before_line(
                    base_analysis.get("assign_lines", []),
                    first_base_later_load,
                )
                if latest_base_assignment and latest_base_assignment != (patch_line.old_lineno or 0):
                    continue

            current_function = current_functions.get(base_function.qualified_name)
            if current_function is not None:
                current_analysis = _analyze_function_local_name(current_function.node, name)
                if current_analysis["is_global_or_nonlocal"]:
                    continue

                current_assign_lines = current_analysis.get("assign_lines", [])
                current_load_lines = current_analysis.get("load_lines", [])
                if current_load_lines:
                    first_current_load = min(current_load_lines)
                    prior_assignments = [
                        assign_line
                        for assign_line in current_assign_lines
                        if assign_line <= first_current_load
                    ]
                    if prior_assignments:
                        continue

                    detail_parts = [
                        hunk.file,
                        f"function={base_function.qualified_name}",
                        f"name={name}",
                        f"removed_old_line={patch_line.old_lineno or 0}",
                    ]
                    if same_hunk_later_use:
                        detail_parts.append("same_hunk_later_use")
                    if current_assign_lines:
                        detail_parts.append(f"first_current_assign_line={min(current_assign_lines)}")
                    else:
                        detail_parts.append("current_assignment_missing")
                    detail_parts.append(f"first_current_load_line={first_current_load}")
                    errors.append(
                        "removed_local_assignment_with_later_use: "
                        + " | ".join(detail_parts)
                    )
                    cluster_key = (
                        hunk.file,
                        base_function.qualified_name,
                        hunk.old_start,
                        hunk.new_start,
                    )
                    cluster_candidates.setdefault(cluster_key, []).append({
                        "name": name,
                        "removed_old_line": patch_line.old_lineno or 0,
                        "same_hunk_later_use": same_hunk_later_use,
                    })
                    continue

            if _has_non_deleted_assignment_after_hunk_line(hunk, start_index=index, name=name):
                continue

            detail_parts = [
                hunk.file,
                f"function={base_function.qualified_name}",
                f"name={name}",
                f"removed_old_line={patch_line.old_lineno or 0}",
                "current_function_unparseable_or_missing",
            ]
            if same_hunk_later_use:
                detail_parts.append("same_hunk_later_use")
            if first_base_later_load:
                detail_parts.append(f"first_base_later_load_line={first_base_later_load}")
            errors.append(
                "removed_local_assignment_with_later_use: "
                + " | ".join(detail_parts)
            )
            cluster_key = (
                hunk.file,
                base_function.qualified_name,
                hunk.old_start,
                hunk.new_start,
            )
            cluster_candidates.setdefault(cluster_key, []).append({
                "name": name,
                "removed_old_line": patch_line.old_lineno or 0,
                "same_hunk_later_use": same_hunk_later_use,
            })

    errors.extend(_local_assignment_cluster_errors(cluster_candidates))
    return _dedupe_strings(errors)


def _duplicated_live_implementation_block_errors(
    *,
    repo_path: Path,
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    errors: list[str] = []
    current_functions_by_file: dict[str, list[_PythonFunctionInfo]] = {}

    for hunk in _parse_patch_hunks(patch_text, changed_files=changed_files):
        if hunk.file not in implementation_files:
            continue

        if hunk.file not in current_functions_by_file:
            source_path = repo_path / hunk.file
            try:
                current_source = source_path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                current_functions_by_file[hunk.file] = []
            else:
                try:
                    current_functions_by_file[hunk.file] = _collect_python_function_infos(
                        current_source
                    )
                except SyntaxError:
                    current_functions_by_file[hunk.file] = []

        current_functions = current_functions_by_file[hunk.file]
        index = 0
        while index < len(hunk.lines):
            if hunk.lines[index].kind != "+":
                index += 1
                continue

            added_block: list[_PatchHunkLine] = []
            while index < len(hunk.lines) and hunk.lines[index].kind == "+":
                if hunk.lines[index].text.strip():
                    added_block.append(hunk.lines[index])
                index += 1
            if len(added_block) < 2:
                continue

            context_block: list[_PatchHunkLine] = []
            lookahead = index
            while lookahead < len(hunk.lines) and hunk.lines[lookahead].kind == " ":
                if hunk.lines[lookahead].text.strip():
                    context_block.append(hunk.lines[lookahead])
                    if len(context_block) >= len(added_block):
                        break
                lookahead += 1
            if len(context_block) < len(added_block):
                continue

            duplicated_targets: list[str] = []
            differing_pairs = 0
            duplicated = True
            for added_line, context_line in zip(added_block, context_block):
                if _patch_line_indent(added_line.text) != _patch_line_indent(context_line.text):
                    duplicated = False
                    break
                added_target = _extract_python_assignment_target_key(added_line.text)
                context_target = _extract_python_assignment_target_key(context_line.text)
                if not added_target or added_target != context_target:
                    duplicated = False
                    break
                duplicated_targets.append(added_target)
                if added_line.text.strip() != context_line.text.strip():
                    differing_pairs += 1
            if not duplicated or len(duplicated_targets) < 2 or differing_pairs == 0:
                continue

            function = _find_enclosing_python_function(
                current_functions,
                context_block[0].new_lineno or added_block[0].new_lineno,
            )
            function_name = function.qualified_name if function else "module_or_unknown"
            primary_name = _assignment_target_root_name(duplicated_targets[0]) or duplicated_targets[0]
            errors.append(
                "duplicated_live_implementation_block: "
                + hunk.file
                + f" | function={function_name}"
                + f" | name={primary_name}"
                + " | targets_json="
                + json.dumps(duplicated_targets, ensure_ascii=False)
                + f" | block_length={len(duplicated_targets)}"
                + f" | added_new_start={added_block[0].new_lineno or 0}"
                + f" | stale_context_start={context_block[0].new_lineno or 0}"
            )

    return _dedupe_strings(errors)


def _stale_assignment_override_errors(
    *,
    repo_path: Path,
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    errors: list[str] = []
    scope_cache: dict[str, tuple[list[_PythonFunctionInfo], list[_PythonClassInfo]]] = {}

    for hunk in _parse_patch_hunks(patch_text, changed_files=changed_files):
        if hunk.file not in implementation_files:
            continue

        if hunk.file not in scope_cache:
            source_path = repo_path / hunk.file
            try:
                current_source = source_path.read_text(encoding="utf-8")
                scope_cache[hunk.file] = (
                    _collect_python_function_infos(current_source),
                    _collect_python_class_infos(current_source),
                )
            except (OSError, SyntaxError, UnicodeDecodeError):
                scope_cache[hunk.file] = ([], [])

        functions, classes = scope_cache[hunk.file]
        for index, added_line in enumerate(hunk.lines):
            if added_line.kind != "+":
                continue
            target = _extract_python_assignment_target_key(added_line.text)
            if not target:
                continue

            stale_line = _find_later_stale_assignment_context_line(
                hunk.lines[index + 1:],
                target=target,
                added_text=added_line.text,
            )
            if stale_line is None:
                continue

            scope_name = _python_scope_name_for_line(
                functions=functions,
                classes=classes,
                line_number=stale_line.new_lineno or added_line.new_lineno,
            )
            errors.append(
                "stale_assignment_override: "
                + hunk.file
                + f" | scope={scope_name}"
                + f" | target={target}"
                + f" | added_line={added_line.new_lineno or 0}"
                + f" | stale_line={stale_line.new_lineno or 0}"
            )

    return _dedupe_strings(errors)


def _find_later_stale_assignment_context_line(
    lines: list[_PatchHunkLine],
    *,
    target: str,
    added_text: str,
) -> _PatchHunkLine | None:
    added_indent = _patch_line_indent(added_text)
    for line in lines:
        if line.kind == "-":
            continue
        if _is_python_control_flow_boundary(line.text, max_indent=added_indent):
            return None
        if line.kind == "+" and line.text.strip() == added_text.strip():
            continue
        if _patch_line_indent(line.text) != added_indent:
            continue
        if _extract_python_assignment_target_key(line.text) != target:
            continue
        if line.text.strip() == added_text.strip():
            continue
        if line.kind == " ":
            return line
    return None


def _is_python_control_flow_boundary(line: str, *, max_indent: int) -> bool:
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        return False
    if _patch_line_indent(line) > max_indent or not stripped.endswith(":"):
        return False
    return bool(re.match(
        r"(?:async\s+def|def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b",
        stripped,
    ))


def _python_scope_name_for_line(
    *,
    functions: list[_PythonFunctionInfo],
    classes: list[_PythonClassInfo],
    line_number: int | None,
) -> str:
    function = _find_enclosing_python_function(functions, line_number)
    if function is not None:
        return function.qualified_name
    class_info = _find_enclosing_python_class(classes, line_number)
    if class_info is not None:
        return class_info.qualified_name
    return "module_or_unknown"


def _removed_python_decorator_errors(
    *,
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    errors: list[str] = []
    for hunk in _parse_patch_hunks(patch_text, changed_files=changed_files):
        if hunk.file not in implementation_files:
            continue
        for index, patch_line in enumerate(hunk.lines):
            if patch_line.kind != "-":
                continue
            decorator = patch_line.text.strip()
            if not decorator.startswith("@"):
                continue
            target, has_added_decorator = _find_decorated_definition_context_line(
                hunk.lines[index + 1:]
            )
            if target is None:
                continue
            if has_added_decorator:
                continue
            definition = _extract_python_definition_signature(target.text)
            if definition is None:
                continue
            errors.append(
                "removed_python_decorator: "
                + hunk.file
                + f" | decorator={decorator}"
                + f" | target={_format_definition_signature(definition)}"
                + f" | old_line={patch_line.old_lineno or 0}"
            )

    return _dedupe_strings(errors)


def _find_decorated_definition_context_line(
    lines: list[_PatchHunkLine],
) -> tuple[_PatchHunkLine | None, bool]:
    has_added_decorator = False
    for line in lines:
        stripped = line.text.strip()
        if not stripped:
            continue
        if stripped.startswith("@"):
            if line.kind == "+":
                has_added_decorator = True
            continue
        if line.kind == " " and _extract_python_definition_signature(line.text):
            return line, has_added_decorator
        return None, has_added_decorator
    return None, has_added_decorator


def _missing_internal_import_symbol_errors(
    *,
    repo_path: Path,
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    python_files = {
        path
        for path in changed_files
        if path.replace("\\", "/").lower().endswith(".py")
    }
    if not python_files or not patch_text.strip():
        return []

    module_exports_cache: dict[str, set[str] | None] = {}
    errors: list[str] = []
    for hunk in _parse_patch_hunks(patch_text, changed_files=changed_files):
        if hunk.file not in python_files:
            continue
        for patch_line, statement, added_symbols in _iter_added_from_import_statements(hunk.lines):
            imported = _parse_added_from_import_statement(statement)
            if imported is None:
                continue
            module, _symbols = imported
            if not _looks_like_internal_python_module(repo_path, module):
                continue
            if module not in module_exports_cache:
                module_exports_cache[module] = _collect_python_module_exports(
                    repo_path=repo_path,
                    module=module,
                )
            exports = module_exports_cache[module]
            if exports is None:
                continue
            missing = [
                symbol
                for symbol in added_symbols
                if symbol != "*" and symbol not in exports
            ]
            if not missing:
                continue
            errors.append(
                "missing_internal_import_symbol: "
                + hunk.file
                + f" | module={module}"
                + " | symbols="
                + ", ".join(missing)
                + f" | line={patch_line.new_lineno or 0}"
            )

    return _dedupe_strings(errors)


def _iter_added_from_import_statements(
    lines: list[_PatchHunkLine],
) -> list[tuple[_PatchHunkLine, str, list[str]]]:
    statements: list[tuple[_PatchHunkLine, str, list[str]]] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        if line.kind not in {" ", "+"} or not re.match(
            r"\s*from\s+[A-Za-z_][A-Za-z0-9_.]*\s+import\b",
            line.text,
        ):
            index += 1
            continue

        statement_lines: list[str] = []
        statement_hunk_lines: list[_PatchHunkLine] = []
        cursor = index
        parsed_statement = False
        while cursor < len(lines):
            current_line = lines[cursor]
            if current_line.kind == "-":
                cursor += 1
                continue
            if current_line.kind not in {" ", "+"}:
                break
            statement_lines.append(current_line.text)
            statement_hunk_lines.append(current_line)
            statement = "\n".join(statement_lines)
            import_from = _parse_from_import_statement(statement)
            if import_from is not None:
                added_symbols, first_added_line = _added_symbols_from_import_statement(
                    import_from=import_from,
                    statement_hunk_lines=statement_hunk_lines,
                )
                if first_added_line is not None and added_symbols:
                    statements.append((first_added_line, statement, added_symbols))
                parsed_statement = True
                break
            cursor += 1
        index = cursor + 1 if parsed_statement else index + 1
    return statements


def _parse_added_from_import_statement(statement: str) -> tuple[str, list[str]] | None:
    import_from = _parse_from_import_statement(statement)
    if import_from is None:
        return None
    symbols = [alias.name for alias in import_from.names if alias.name]
    if not symbols:
        return None
    return import_from.module or "", symbols


def _parse_from_import_statement(statement: str) -> ast.ImportFrom | None:
    normalized_statement = "\n".join(line.lstrip() for line in statement.splitlines())
    try:
        tree = ast.parse(normalized_statement)
    except SyntaxError:
        return None
    if len(tree.body) != 1 or not isinstance(tree.body[0], ast.ImportFrom):
        return None
    import_from = tree.body[0]
    if import_from.level != 0 or not import_from.module:
        return None
    return import_from


def _added_symbols_from_import_statement(
    *,
    import_from: ast.ImportFrom,
    statement_hunk_lines: list[_PatchHunkLine],
) -> tuple[list[str], _PatchHunkLine | None]:
    added_symbols: list[str] = []
    first_added_line: _PatchHunkLine | None = None
    for alias in import_from.names:
        alias_lineno = int(getattr(alias, "lineno", 0) or 0)
        hunk_line = (
            statement_hunk_lines[alias_lineno - 1]
            if 1 <= alias_lineno <= len(statement_hunk_lines)
            else None
        )
        if hunk_line is None or hunk_line.kind != "+":
            continue
        added_symbols.append(alias.name)
        if first_added_line is None:
            first_added_line = hunk_line
    return added_symbols, first_added_line


def _looks_like_internal_python_module(repo_path: Path, module: str) -> bool:
    top_level = module.split(".", 1)[0]
    return (repo_path / top_level).is_dir() or (repo_path / f"{top_level}.py").is_file()


def _collect_python_module_exports(
    *,
    repo_path: Path,
    module: str,
) -> set[str] | None:
    source_path = _resolve_python_module_path(repo_path=repo_path, module=module)
    if source_path is None:
        return None
    try:
        source = source_path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(source_path))
    except (OSError, SyntaxError, UnicodeDecodeError):
        return None

    exports: set[str] = set()
    for statement in tree.body:
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            exports.add(statement.name)
            if statement.name == "__getattr__":
                return None
        elif isinstance(statement, ast.Assign):
            for target in statement.targets:
                exports.update(_collect_store_names(target))
                if isinstance(target, ast.Name) and target.id == "__all__":
                    exports.update(_collect_literal_string_sequence(statement.value))
        elif isinstance(statement, ast.AnnAssign):
            exports.update(_collect_store_names(statement.target))
            if isinstance(statement.target, ast.Name) and statement.target.id == "__all__":
                exports.update(_collect_literal_string_sequence(statement.value))
        elif isinstance(statement, (ast.Import, ast.ImportFrom)):
            for alias in statement.names:
                if alias.name == "*":
                    return None
                exports.add(alias.asname or alias.name.split(".", 1)[0])
    return exports


def _resolve_python_module_path(*, repo_path: Path, module: str) -> Path | None:
    module_parts = module.split(".")
    module_path = repo_path.joinpath(*module_parts)
    candidates = [
        module_path.with_suffix(".py"),
        module_path / "__init__.py",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _collect_store_names(target: ast.AST) -> set[str]:
    if isinstance(target, ast.Name):
        return {target.id}
    if isinstance(target, (ast.Tuple, ast.List)):
        names: set[str] = set()
        for element in target.elts:
            names.update(_collect_store_names(element))
        return names
    return set()


def _collect_literal_string_sequence(node: ast.AST) -> set[str]:
    if not isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        return set()
    values: set[str] = set()
    for element in node.elts:
        if isinstance(element, ast.Constant) and isinstance(element.value, str):
            values.add(element.value)
    return values


def _diff_content_inspection_after_edit_recovery_errors(
    *,
    session_summary: SessionSummary | None,
    changed_files: list[str],
) -> list[str]:
    if session_summary is None or not changed_files:
        return []
    raw_events = getattr(session_summary, "raw_events", None) or []
    mismatch_index = _first_edit_apply_mismatch_event_index(raw_events)
    if mismatch_index is None:
        return []
    if _has_later_diff_content_inspection(
        raw_events[mismatch_index + 1:],
        changed_files=changed_files,
    ):
        return []
    return [
        "missing_diff_content_inspection_after_edit_recovery: "
        + ", ".join(changed_files)
    ]


def _first_edit_apply_mismatch_event_index(
    raw_events: list[dict[str, Any]],
) -> int | None:
    for index, event in enumerate(raw_events):
        if not isinstance(event, dict):
            continue
        for diagnostic in _coerce_dict_list(event.get("diagnostics")):
            if diagnostic.get("kind") == "edit_apply_without_effect":
                return index
        if _EDIT_APPLY_WITHOUT_EFFECT_PATTERN.search(str(event.get("content") or "")):
            return index
    return None


def _has_later_diff_content_inspection(
    raw_events: list[dict[str, Any]],
    *,
    changed_files: list[str],
) -> bool:
    normalized_changed = [
        _normalize_repo_relative_path(path)
        for path in changed_files
        if _normalize_repo_relative_path(path)
    ]
    for event in raw_events:
        if not isinstance(event, dict):
            continue
        content = str(event.get("content") or "")
        if _content_contains_changed_file_diff_hunk(
            content,
            changed_files=normalized_changed,
        ):
            return True
        tool_call = event.get("toolCall")
        if not isinstance(tool_call, dict):
            continue
        if str(tool_call.get("toolName") or "").strip() != "shell":
            continue
        args = tool_call.get("args")
        if not isinstance(args, dict):
            continue
        command = str(args.get("command") or "")
        if not _looks_like_git_content_diff_command(command):
            continue
        if _content_contains_changed_file_diff_hunk(
            content,
            changed_files=normalized_changed,
        ):
            return True
    return False


def _content_contains_changed_file_diff_hunk(
    content: str,
    *,
    changed_files: list[str],
) -> bool:
    normalized_content = content.replace("\\", "/")
    if not changed_files:
        return "diff --git " in normalized_content and "@@" in normalized_content
    for path in changed_files:
        header_index = -1
        header_length = 0
        for header in (
            f"diff --git a/{path} b/{path}",
            f'diff --git "a/{path}" "b/{path}"',
        ):
            header_index = normalized_content.find(header)
            if header_index >= 0:
                header_length = len(header)
                break
        if header_index < 0:
            continue
        next_header_index = normalized_content.find("\ndiff --git ", header_index + header_length)
        file_diff = (
            normalized_content[header_index:]
            if next_header_index < 0
            else normalized_content[header_index:next_header_index]
        )
        if "@@" in file_diff:
            return True
        if re.search(r"(?m)^[+-](?![+-]{2}\s).+", file_diff):
            return True
    return False


def _looks_like_git_content_diff_command(command: str) -> bool:
    normalized = re.sub(r"\s+", " ", command.replace("\\", "/")).strip()
    if "git diff" not in normalized:
        return False
    if "--name-only" in normalized or "--name-status" in normalized:
        return False
    return bool(re.search(r"\bgit\s+(?:-C\s+\S+\s+)?diff\b", normalized))


def _local_assignment_cluster_errors(
    cluster_candidates: dict[tuple[str, str, int, int], list[dict[str, Any]]],
) -> list[str]:
    errors: list[str] = []
    for (file_path, function_name, old_start, new_start), items in cluster_candidates.items():
        distinct_names = sorted({
            str(item.get("name") or "").strip()
            for item in items
            if str(item.get("name") or "").strip()
        })
        if len(distinct_names) < 2:
            continue

        removed_lines = sorted({
            int(item.get("removed_old_line") or 0)
            for item in items
            if int(item.get("removed_old_line") or 0) > 0
        })
        if len(removed_lines) < 2:
            continue
        if removed_lines[-1] - removed_lines[0] > 6:
            continue

        same_hunk_count = sum(
            1
            for item in items
            if bool(item.get("same_hunk_later_use"))
        )
        detail_parts = [
            file_path,
            f"function={function_name}",
            f"old_start={old_start}",
            f"new_start={new_start}",
            "names=" + ", ".join(distinct_names),
            "removed_old_lines=" + ", ".join(str(line) for line in removed_lines),
        ]
        if same_hunk_count:
            detail_parts.append(f"same_hunk_later_use_count={same_hunk_count}")
        errors.append(
            "rewrote_local_assignment_cluster: "
            + " | ".join(detail_parts)
        )
    return errors


def _extract_python_assignment_target_key(line: str) -> str:
    text = line.rstrip()
    if not text.strip() or text.lstrip().startswith("#"):
        return ""
    statement = text if text[:1] in {" ", "\t"} else "    " + text
    try:
        tree = ast.parse("def _probe():\n" + statement + "\n")
    except SyntaxError:
        return ""
    function = tree.body[0] if tree.body else None
    if not isinstance(function, ast.FunctionDef) or not function.body:
        return ""
    node = function.body[0]
    target: ast.AST | None = None
    if isinstance(node, ast.Assign) and len(node.targets) == 1:
        target = node.targets[0]
    elif isinstance(node, ast.AnnAssign):
        target = node.target
    elif isinstance(node, ast.AugAssign):
        target = node.target
    if target is None:
        return ""
    try:
        return ast.unparse(target).strip()
    except Exception:
        return ""


def _assignment_target_root_name(target: str) -> str:
    match = re.match(r"([A-Za-z_][A-Za-z0-9_]*)", target.strip())
    return match.group(1) if match else ""


def _patch_line_indent(line: str) -> int:
    return len(line) - len(line.lstrip(" \t"))


def _non_live_implementation_change_errors(
    *,
    repo_path: Path,
    patch_text: str,
    changed_files: list[str],
) -> list[str]:
    implementation_files = set(_changed_python_implementation_files(changed_files))
    if not implementation_files or not patch_text.strip():
        return []

    hunks_by_file: dict[str, list[_PatchHunk]] = {}
    for hunk in _parse_patch_hunks(patch_text, changed_files=changed_files):
        if hunk.file not in implementation_files:
            continue
        hunks_by_file.setdefault(hunk.file, []).append(hunk)

    errors: list[str] = []
    for changed_file, file_hunks in hunks_by_file.items():
        source_path = repo_path / changed_file
        if not source_path.exists():
            continue
        base_source = _read_git_head_text(repo_path=repo_path, changed_file=changed_file)
        if base_source is None:
            continue
        try:
            with tokenize.open(str(source_path)) as handle:
                current_source = handle.read()
            base_line_tags = _collect_non_live_python_line_tags(base_source)
            current_line_tags = _collect_non_live_python_line_tags(current_source)
        except (OSError, SyntaxError, UnicodeDecodeError, tokenize.TokenError):
            continue

        current_class_infos = _collect_python_class_infos(current_source)
        claimed_init_kwarg_claims = _extract_claimed_init_kwarg_claims_from_patch_hunks(
            file_hunks,
        )
        for claim in claimed_init_kwarg_claims:
            class_scope, live_init_kwargs = _resolve_claimed_init_class_scope(
                changed_file=changed_file,
                current_class_infos=current_class_infos,
                current_source=current_source,
                claim_line_number=claim.line_number,
            )
            detail_parts = [
                changed_file,
                f"class_scope={class_scope}",
            ]
            missing_kwargs = [
                kwarg
                for kwarg in claim.kwargs
                if kwarg not in live_init_kwargs
            ]
            if missing_kwargs:
                detail_parts.append("kwargs=" + ", ".join(sorted(missing_kwargs)))
                errors.append(
                    "constructor_signature_missing_claimed_kwargs: "
                    + " | ".join(detail_parts)
                )

        live_code_change_detected = False
        changed_line_count = 0
        categories: set[str] = set()
        for hunk in file_hunks:
            inline_comment_only_keys = _collect_inline_comment_only_patch_line_keys(hunk)
            for patch_line in hunk.lines:
                if patch_line.kind not in {"+", "-"}:
                    continue
                line_key = _patch_hunk_line_key(patch_line)
                if line_key in inline_comment_only_keys:
                    tags = {"comment"}
                else:
                    line_number = patch_line.old_lineno if patch_line.kind == "-" else patch_line.new_lineno
                    if not line_number:
                        continue
                    tags = set(
                        base_line_tags.get(line_number, set())
                        if patch_line.kind == "-"
                        else current_line_tags.get(line_number, set())
                    )
                    if not patch_line.text.strip():
                        tags.add("blank")
                if not tags:
                    live_code_change_detected = True
                    break
                changed_line_count += 1
                categories.update(tag for tag in tags if tag != "blank")
            if live_code_change_detected:
                break

        if live_code_change_detected or not changed_line_count:
            continue

        category_text = ", ".join(sorted(categories)) if categories else "blank"
        errors.append(
            "non_live_implementation_change: "
            + changed_file
            + f" | categories={category_text} | changed_lines={changed_line_count}"
        )

    return _dedupe_strings(errors)


def _collect_non_live_python_line_tags(source: str) -> dict[int, set[str]]:
    tags_by_line: dict[int, set[str]] = {}
    source_lines = source.splitlines()
    docstring_ranges = _collect_python_docstring_line_ranges(source)
    for start_line, end_line in docstring_ranges:
        for line_number in range(start_line, end_line + 1):
            tags_by_line.setdefault(line_number, set()).add("docstring")
    for start_line, end_line in _collect_python_non_docstring_string_line_ranges(
        source,
        docstring_ranges=docstring_ranges,
    ):
        for line_number in range(start_line, end_line + 1):
            tags_by_line.setdefault(line_number, set()).add("string_literal")
    try:
        token_stream = tokenize.generate_tokens(io.StringIO(source).readline)
        for token_info in token_stream:
            if token_info.type != tokenize.COMMENT:
                continue
            line_number = token_info.start[0]
            if not (1 <= line_number <= len(source_lines)):
                continue
            line_text = source_lines[line_number - 1]
            if line_text[:token_info.start[1]].strip():
                continue
            tags_by_line.setdefault(line_number, set()).add("comment")
    except tokenize.TokenError:
        pass
    return tags_by_line


def _collect_inline_comment_only_patch_line_keys(hunk: _PatchHunk) -> set[tuple[str, int, int, str]]:
    keys: set[tuple[str, int, int, str]] = set()
    removed_block: list[_PatchHunkLine] = []
    added_block: list[_PatchHunkLine] = []

    def flush_block() -> None:
        nonlocal removed_block, added_block
        for removed_line, added_line in zip(removed_block, added_block):
            if not _is_inline_comment_only_line_change(removed_line.text, added_line.text):
                continue
            keys.add(_patch_hunk_line_key(removed_line))
            keys.add(_patch_hunk_line_key(added_line))
        removed_block = []
        added_block = []

    for patch_line in hunk.lines:
        if patch_line.kind == " ":
            flush_block()
            continue
        if patch_line.kind == "-":
            if added_block:
                flush_block()
            removed_block.append(patch_line)
            continue
        if patch_line.kind == "+":
            added_block.append(patch_line)
    flush_block()
    return keys


def _patch_hunk_line_key(line: _PatchHunkLine) -> tuple[str, int, int, str]:
    return (
        line.kind,
        line.old_lineno or 0,
        line.new_lineno or 0,
        line.text,
    )


def _is_inline_comment_only_line_change(old_line: str, new_line: str) -> bool:
    old_code, old_has_comment = _split_python_line_comment(old_line)
    new_code, new_has_comment = _split_python_line_comment(new_line)
    if not old_has_comment and not new_has_comment:
        return False
    if not old_code.strip() or not new_code.strip():
        return False
    if old_code.rstrip() != new_code.rstrip():
        return False
    return old_line != new_line


def _split_python_line_comment(line: str) -> tuple[str, bool]:
    try:
        token_stream = tokenize.generate_tokens(io.StringIO(line + "\n").readline)
        for token_info in token_stream:
            if token_info.type != tokenize.COMMENT:
                continue
            return line[:token_info.start[1]], True
    except tokenize.TokenError:
        return line, False
    return line, False


def _collect_python_docstring_line_ranges(source: str) -> list[tuple[int, int]]:
    tree = ast.parse(source)
    ranges: list[tuple[int, int]] = []

    def record_docstring(body: list[ast.stmt]) -> None:
        if not body:
            return
        first_statement = body[0]
        if not isinstance(first_statement, ast.Expr):
            return
        value = getattr(first_statement, "value", None)
        if not _is_python_string_literal_node(value):
            return
        start_line = getattr(first_statement, "lineno", 0)
        end_line = getattr(first_statement, "end_lineno", start_line) or start_line
        if start_line:
            ranges.append((start_line, max(start_line, end_line)))

    record_docstring(getattr(tree, "body", []))

    class DocstringVisitor(ast.NodeVisitor):
        def visit_ClassDef(self, node: ast.ClassDef) -> None:
            record_docstring(getattr(node, "body", []))
            self.generic_visit(node)

        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            record_docstring(getattr(node, "body", []))
            self.generic_visit(node)

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            record_docstring(getattr(node, "body", []))
            self.generic_visit(node)

    DocstringVisitor().visit(tree)
    return ranges


def _collect_python_non_docstring_string_line_ranges(
    source: str,
    *,
    docstring_ranges: list[tuple[int, int]] | None = None,
) -> list[tuple[int, int]]:
    tree = ast.parse(source)
    source_lines = source.splitlines()
    excluded_ranges = docstring_ranges or []
    ranges: list[tuple[int, int]] = []

    class StringLiteralVisitor(ast.NodeVisitor):
        def visit_Expr(self, node: ast.Expr) -> None:
            if _is_python_string_literal_node(node.value):
                start_line = getattr(node, "lineno", 0)
                end_line = getattr(node, "end_lineno", start_line) or start_line
                if start_line and not _line_range_is_within_any_range(
                    start_line,
                    end_line,
                    excluded_ranges,
                ):
                    if start_line == end_line and not _is_standalone_string_literal_statement_line(
                        source_lines[_source_line_index(start_line)],
                        source=source,
                        node=node,
                    ):
                        return
                    ranges.append((start_line, max(start_line, end_line)))
            self.generic_visit(node)

    StringLiteralVisitor().visit(tree)
    return ranges


def _source_line_index(line_number: int) -> int:
    return max(line_number - 1, 0)


def _line_range_is_within_any_range(
    start_line: int,
    end_line: int,
    ranges: list[tuple[int, int]],
) -> bool:
    return any(
        range_start <= start_line <= end_line <= range_end
        for range_start, range_end in ranges
    )


def _is_standalone_string_literal_statement_line(
    line_text: str,
    *,
    source: str,
    node: ast.Expr,
) -> bool:
    segment = ast.get_source_segment(source, node)
    if not segment:
        return False
    line_without_comment, _has_comment = _split_python_line_comment(line_text)
    return line_without_comment.strip() == segment.strip()


def _is_python_string_literal_node(node: ast.AST | None) -> bool:
    if isinstance(node, ast.Constant):
        return isinstance(node.value, str)
    return isinstance(node, ast.Str)


def _extract_claimed_init_kwarg_claims_from_patch_hunks(
    hunks: list[_PatchHunk],
) -> list[_ClaimedInitKwargClaim]:
    claims: list[_ClaimedInitKwargClaim] = []
    seen: set[tuple[int, tuple[str, ...]]] = set()
    for hunk in hunks:
        for patch_line in hunk.lines:
            if patch_line.kind != "+" or patch_line.new_lineno is None:
                continue
            for kwargs in _extract_claimed_init_kwargs_from_line_text(patch_line.text):
                if not kwargs:
                    continue
                claim_key = (patch_line.new_lineno, tuple(kwargs))
                if claim_key in seen:
                    continue
                seen.add(claim_key)
                claims.append(_ClaimedInitKwargClaim(
                    kwargs=kwargs,
                    line_number=patch_line.new_lineno,
                ))
    return claims


def _extract_claimed_init_kwargs_from_line_text(line: str) -> list[list[str]]:
    kwargs_by_claim: list[list[str]] = []
    for match in re.finditer(r"def\s+__init__\((.*?)\)\s*:", line):
        signature_source = "def __init__(" + match.group(1) + "):\n    pass\n"
        try:
            tree = ast.parse(signature_source)
        except SyntaxError:
            continue
        function_node = tree.body[0] if tree.body else None
        if not isinstance(function_node, ast.FunctionDef):
            continue
        kwargs = [
            arg.arg
            for arg in [
                *function_node.args.posonlyargs,
                *function_node.args.args,
                *function_node.args.kwonlyargs,
            ]
            if arg.arg not in {"self", "cls"}
        ]
        kwargs_by_claim.append(sorted(set(kwargs)))
    return kwargs_by_claim


def _collect_live_init_parameter_names(source: str) -> set[str]:
    tree = ast.parse(source)
    parameter_names: set[str] = set()

    class InitVisitor(ast.NodeVisitor):
        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            if node.name == "__init__":
                for arg in [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]:
                    if arg.arg not in {"self", "cls"}:
                        parameter_names.add(arg.arg)
            self.generic_visit(node)

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            if node.name == "__init__":
                for arg in [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]:
                    if arg.arg not in {"self", "cls"}:
                        parameter_names.add(arg.arg)
            self.generic_visit(node)

    InitVisitor().visit(tree)
    return parameter_names


def _resolve_claimed_init_class_scope(
    *,
    changed_file: str,
    current_class_infos: list[_PythonClassInfo],
    current_source: str,
    claim_line_number: int | None,
) -> tuple[str, set[str]]:
    enclosing_class = _find_enclosing_python_class(
        current_class_infos,
        claim_line_number,
    )
    if enclosing_class is not None:
        return enclosing_class.qualified_name, enclosing_class.init_parameter_names

    likely_class = _find_likely_module_scope_python_class(
        changed_file=changed_file,
        current_class_infos=current_class_infos,
    )
    if likely_class is not None:
        return likely_class.qualified_name, likely_class.init_parameter_names

    if not current_class_infos:
        return "module_or_unknown", _collect_live_init_parameter_names(current_source)

    common_init_kwargs = set(current_class_infos[0].init_parameter_names)
    for class_info in current_class_infos[1:]:
        common_init_kwargs &= class_info.init_parameter_names
    return "ambiguous_module_scope", common_init_kwargs


def _collect_python_class_infos(source: str) -> list[_PythonClassInfo]:
    tree = ast.parse(source)
    classes: list[_PythonClassInfo] = []

    class ClassVisitor(ast.NodeVisitor):
        def __init__(self) -> None:
            self.stack: list[str] = []

        def visit_ClassDef(self, node: ast.ClassDef) -> None:
            classes.append(_PythonClassInfo(
                qualified_name=".".join([*self.stack, node.name]),
                lineno=getattr(node, "lineno", 0),
                end_lineno=getattr(node, "end_lineno", getattr(node, "lineno", 0)),
                init_parameter_names=_collect_class_init_parameter_names(node),
            ))
            self.stack.append(node.name)
            self.generic_visit(node)
            self.stack.pop()

    ClassVisitor().visit(tree)
    return classes


def _find_likely_module_scope_python_class(
    *,
    changed_file: str,
    current_class_infos: list[_PythonClassInfo],
) -> _PythonClassInfo | None:
    if not current_class_infos:
        return None

    normalized_stem = Path(changed_file).stem.strip().lower()
    if normalized_stem:
        stem_matches = [
            class_info
            for class_info in current_class_infos
            if class_info.qualified_name.rsplit(".", 1)[-1].strip().lower() == normalized_stem
        ]
        if len(stem_matches) == 1:
            return stem_matches[0]

    top_level_classes = [
        class_info
        for class_info in current_class_infos
        if "." not in class_info.qualified_name
    ]
    if len(top_level_classes) == 1:
        return top_level_classes[0]

    return None


def _collect_class_init_parameter_names(node: ast.ClassDef) -> set[str]:
    parameter_names: set[str] = set()
    for statement in node.body:
        if not isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if statement.name != "__init__":
            continue
        for arg in [*statement.args.posonlyargs, *statement.args.args, *statement.args.kwonlyargs]:
            if arg.arg not in {"self", "cls"}:
                parameter_names.add(arg.arg)
    return parameter_names


def _find_enclosing_python_class(
    classes: list[_PythonClassInfo],
    line_number: int | None,
) -> _PythonClassInfo | None:
    if not line_number:
        return None
    candidates = [
        class_info
        for class_info in classes
        if class_info.lineno <= line_number <= class_info.end_lineno
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda class_info: class_info.end_lineno - class_info.lineno)


def _collect_python_definitions(source: str) -> dict[str, dict[str, Any]]:
    tree = ast.parse(source)
    definitions: dict[str, dict[str, Any]] = {}

    class DefinitionVisitor(ast.NodeVisitor):
        def __init__(self) -> None:
            self.stack: list[str] = []

        def visit_ClassDef(self, node: ast.ClassDef) -> None:
            self._record(node, kind="class")

        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            self._record(node, kind="function")

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            self._record(node, kind="function")

        def _record(
            self,
            node: ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef,
            *,
            kind: str,
        ) -> None:
            qualified_name = ".".join([*self.stack, node.name])
            definitions[qualified_name] = {
                "kind": kind,
                "name": node.name,
                "lineno": getattr(node, "lineno", None),
            }
            self.stack.append(node.name)
            self.generic_visit(node)
            self.stack.pop()

    DefinitionVisitor().visit(tree)
    return definitions


def _removed_python_definitions_without_replacement(patch_text: str) -> list[str]:
    removed: set[tuple[str, str]] = set()
    added: set[tuple[str, str]] = set()
    for line in patch_text.splitlines():
        if line.startswith("---") or line.startswith("+++"):
            continue
        if line.startswith("-"):
            definition = _extract_python_definition_signature(line[1:])
            if definition:
                removed.add(definition)
        elif line.startswith("+"):
            definition = _extract_python_definition_signature(line[1:])
            if definition:
                added.add(definition)
    return [
        _format_definition_signature(definition)
        for definition in sorted(removed - added)
    ]


def _extract_python_definition_signature(line: str) -> tuple[str, str] | None:
    match = re.match(
        r"\s*(?P<kind>(?:async\s+)?def|class)\s+"
        r"(?P<name>[A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|:)",
        line,
    )
    if not match:
        return None
    kind = "class" if match.group("kind") == "class" else "function"
    return kind, match.group("name")


def _format_definition_signature(definition: tuple[str, str]) -> str:
    kind, name = definition
    return f"{kind} {name}"


def _classify_pre_submit_failure(*, stdout: str, stderr: str) -> str | None:
    combined = f"{stdout}\n{stderr}"
    if _PRE_SUBMIT_ENVIRONMENT_FAILURE_PATTERN.search(combined):
        return "environment"
    return None


def _classify_environment_failure_kind(text: str) -> str:
    combined = str(text or "")
    if re.search(r"No such image:", combined, re.IGNORECASE):
        return "docker_image_missing"
    if re.search(r"Cannot connect to the Docker daemon", combined, re.IGNORECASE):
        return "docker_daemon_unavailable"
    if re.search(
        r"docker: not found|The term 'docker' is not recognized",
        combined,
        re.IGNORECASE,
    ):
        return "docker_cli_missing"
    if re.search(
        r"ModuleNotFoundError:\s+No module named|"
        r"ImportError while loading conftest|"
        r"Django module not found",
        combined,
        re.IGNORECASE,
    ):
        return "python_dependency_missing"
    if re.search(
        r"setuptools_scm broken or not installed|"
        r"could not determine astropy package version; this indicates a broken installation",
        combined,
        re.IGNORECASE,
    ):
        return "python_build_metadata_unavailable"
    return ""


def _should_cache_pre_submit_environment_failure(
    environment_failure_kind: str,
) -> bool:
    return environment_failure_kind in {
        "docker_image_missing",
        "docker_cli_missing",
    }


def _is_usable_patch(outcome: AttemptOutcome) -> bool:
    return (
        bool(outcome.patch_text.strip())
        and not outcome.patch_error
        and not outcome.patch_acceptance_errors
    )


def _dedupe_strings(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result


def _require_string(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Missing required string field: {key}")
    return value.strip()


def _coerce_optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text or None


def _coerce_optional_raw_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    return value or None


def _coerce_string_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        return [text] if text else []
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for item in value:
        if isinstance(item, str) and item.strip():
            result.append(item.strip())
    return result


def _coerce_dict_list(value: Any) -> list[dict[str, Any]]:
    if value is None or not isinstance(value, list):
        return []
    result: list[dict[str, Any]] = []
    for item in value:
        if isinstance(item, dict):
            result.append(dict(item))
    return result


def _coerce_optional_dict(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    return dict(value)


def _coerce_optional_bool(value: Any) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in {"1", "true", "t", "yes", "y"}:
        return True
    if text in {"0", "false", "f", "no", "n"}:
        return False
    return None


def _normalize_optional_config_string(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in {"none", "null"}:
        return None
    return text


_PROTOCOL_ERROR_PATTERN = re.compile(
    r"multiple adjacent JSON objects|did not match the required agent JSON protocol|"
    r"tool action payloads? and a final|final/summary.*same response as tool",
    re.IGNORECASE,
)
_FINAL_BEFORE_TOOL_RESULTS_PROTOCOL_PATTERN = re.compile(
    r"\{\s*\"type\"\s*:\s*\"tool\"[\s\S]{0,1500}?\}\s*"
    r"\{\s*(?:\"type\"\s*:\s*\"final\"|\"summary\"\s*:)",
    re.IGNORECASE,
)
_AUTOCODE_SALVAGED_TOOL_FINAL_EVENT_PATTERN = re.compile(
    r"Same-turn final/summary content was ignored|"
    r"Ignored the same-turn final/summary payload and preserved the executable tool call",
    re.IGNORECASE,
)
_PROTOCOL_TURN_BOUNDARY_PATTERN = re.compile(
    r"\n\s*(?:Tool\b|Result:|STDOUT:|STDERR:|\[tool|\[assistant raw\])",
    re.IGNORECASE,
)
_STEP_LIMIT_PATTERN = re.compile(r"step limit", re.IGNORECASE)
_NETWORK_ERROR_PATTERN = re.compile(
    r"model network request failed|fetch failed|aborted due to timeout|model returned empty content|\btimeout\b|\btimed?\s+out\b",
    re.IGNORECASE,
)
_MODEL_TRANSPORT_ERROR_PATTERN = re.compile(
    r"model network request failed|model request failed for provider|fetch failed|aborted due to timeout|model returned empty content|\btimeout\b|\btimed?\s+out\b",
    re.IGNORECASE,
)
_PROVIDER_TRANSPORT_DIAGNOSTIC_PATTERN = re.compile(
    r"PROVIDER_TRANSPORT_DIAGNOSTIC\s+(\{.*\})",
    re.IGNORECASE,
)
_PROVIDER_EMPTY_CONTENT_PATTERN = re.compile(
    r"model returned empty content|emptyContentAttemptIndex",
    re.IGNORECASE,
)
_PROVIDER_HTTP_5XX_PATTERN = re.compile(
    r"\b(?:HTTP\s*)?5\d\d\b|\"httpStatus\"\s*:\s*5\d\d",
    re.IGNORECASE,
)
_PROVIDER_UPSTREAM_API_ERROR_PATTERN = re.compile(
    r"\bapi_error\b|upstream|provider_error_payload|providerError",
    re.IGNORECASE,
)
_PROVIDER_TIMEOUT_PATTERN = re.compile(
    r"aborted due to timeout|\btimeout\b|\btimed?\s+out\b",
    re.IGNORECASE,
)
_PROVIDER_FETCH_ERROR_PATTERN = re.compile(
    r"fetch failed|network request failed",
    re.IGNORECASE,
)
_WINDOWS_HEREDOC_ERROR_PATTERN = re.compile(
    r"<<\s+was unexpected at this time\.",
    re.IGNORECASE,
)
_VERIFICATION_MISSING_PATTERN = re.compile(
    r"required verification command was not executed|missing required verification command",
    re.IGNORECASE,
)
_EDIT_APPLY_WITHOUT_EFFECT_PATTERN = re.compile(
    r"SUGGESTED_REPLACE_RANGE_CANDIDATE|"
    r"Exact-string patching is brittle|"
    r"patch did not apply|"
    r"apply_patch misses",
    re.IGNORECASE,
)
_PRE_SUBMIT_ENVIRONMENT_FAILURE_PATTERN = re.compile(
    r"ModuleNotFoundError: No module named|"
    r"ImportError while loading conftest|"
    r"setuptools_scm broken or not installed|"
    r"Django module not found|"
    r"could not determine astropy package version; this indicates a broken installation|"
    r"No such image:|"
    r"Cannot connect to the Docker daemon|"
    r"docker: not found|"
    r"The term 'docker' is not recognized",
    re.IGNORECASE,
)
_MISSING_MODULE_PATTERN = re.compile(
    r"ModuleNotFoundError:\s+No module named ['\"]([^'\"\r\n]+)['\"]",
    re.IGNORECASE,
)
_COMMAND_BLOCK_PATTERN = re.compile(
    r"^COMMAND:\s*\n(?P<command>[^\n]+)",
    re.IGNORECASE | re.MULTILINE,
)
_PATCH_HUNK_HEADER_PATTERN = re.compile(
    r"^@@\s+-(?P<old_start>\d+)(?:,(?P<old_count>\d+))?\s+"
    r"\+(?P<new_start>\d+)(?:,(?P<new_count>\d+))?\s+@@"
)
_SIMPLE_LOCAL_ASSIGNMENT_PATTERN = re.compile(
    r"^(?P<indent>\s+)(?P<name>[A-Za-z_][A-Za-z0-9_]*)"
    r"\s*(?::[^=\n]+)?\s*(?:=|\+=|-=|\*=|/=|//=|%=|\|=|&=|\^=|>>=|<<=)"
)
_PYTHON_CONTROL_FLOW_HEADER_PATTERN = re.compile(
    r"^\s*(?:if|elif|else|for|while|try|except|finally|with)\b.*:\s*$"
)
_JSON_CONTENT_FIELD_PATTERN = re.compile(
    r'"content"\s*:\s*"(?:\\.|[^"\\])*"',
    re.DOTALL,
)
_WRAPPER_RETRY_FEEDBACK_NOISE_LINE_PATTERN = re.compile(
    r"^\s*(?:"
    r"Wrapper retry feedback:|"
    r"Wrapper structured retry target:|"
    r"WRAPPER_STRUCTURED_RETRY_TARGET_JSON:|"
    r"The previous attempt\b|"
    r"The patch\b|"
    r"Python syntax validation failed\b|"
    r"Before producing the next patch\b|"
    r"Before finishing\b|"
    r"Pay particular attention\b|"
    r"For implementation-file\b|"
    r"Implementation files needing\b|"
    r"The previous patch changed\b|"
    r"The previous implementation diff touched\b|"
    r"The previous implementation hunk touched\b|"
    r"For syntax errors reported\b|"
    r"Keep removed/missing definitions\b|"
    r"Use a surgical retry\b|"
    r"Keep the next diff\b|"
    r"Preserve these existing definitions\b|"
    r"Do not move code\b|"
    r"For test-file syntax errors\b|"
    r"Next attempt invariant:|"
    r"Next attempt order:|"
    r"Failed command excerpt:|"
    r"Write-intent shell command excerpt:|"
    r"Write-intent signals:|"
    r"Observed mutation paths without content diff:|"
    r"Unexecuted tool kinds included:|"
    r"Output budget:|"
    r"Path:|"
    r"Command excerpt:|"
    r"Edit/apply diagnostic excerpt:|"
    r"Missing dependency/module:|"
    r"Environment failure excerpt:|"
    r"Unavailable verification command:|"
    r"Protocol diagnostic excerpt:|"
    r"Protocol diagnostic summary:|"
    r"Produce a new patch that satisfies these acceptance checks\."
    r")",
    re.IGNORECASE,
)
_COMPRESSIBLE_AGENT_DIAGNOSTIC_KINDS = {
    "edit_apply_without_effect",
    "final_before_tool_results_protocol_error",
    "verification_environment_failure",
}
_ANSI_ESCAPE_PATTERN = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


if __name__ == "__main__":
    raise SystemExit(main())
