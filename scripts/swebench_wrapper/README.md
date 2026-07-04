# SWE-bench Wrapper

This directory contains an optional wrapper for driving `auto-code run` over
materialized SWE-bench instances and collecting patch predictions.

## Files

- `config.example.json`: wrapper configuration template.
- `spec.example.json`: one-instance example input.
- `manifest.example.jsonl`: JSONL batch manifest example.
- `prompt_builder.py`: converts an instance spec into an AutoCode task.
- `run_instance.py`: runs one instance and writes logs, metadata and patch
  output.
- `run_batch.py`: runs a JSONL manifest and writes predictions.
- `patch_utils.py`: exports `git diff --binary` while filtering runtime
  artifacts.
- `session_utils.py`: extracts saved-session paths and task summaries.

## Manifest Format

One JSON object per line:

```json
{
  "instance_id": "example__repo-123",
  "repo_path": "C:/example/swebench-eval/workspaces/example__repo-123",
  "problem_statement": "Fix the failing behavior described by the SWE-bench instance.",
  "hints_text": "",
  "verified_findings": [],
  "implementation_guardrails": [],
  "required_changed_files": [],
  "pre_submit_verification_commands": [],
  "prompt_profile": "default",
  "FAIL_TO_PASS": [],
  "PASS_TO_PASS": [],
  "verification_commands": []
}
```

Prompt profiles:

- `default`: lower-noise prompt shape.
- `richer_hints`: includes suggested verification commands and a larger hints
  budget.

## Environment

Configure the model through private environment variables or an ignored local
env file:

```powershell
$env:AUTO_CODE_PROVIDER = "openai-compatible"
$env:AUTO_CODE_API_KEY = "replace-with-your-key"
$env:AUTO_CODE_BASE_URL = "https://api.example.com/v1"
$env:AUTO_CODE_MODEL = "example-code-model"
```

Use `--provider mock` in direct AutoCode smoke tests when no real model should
be contacted.

## Run One Instance

```powershell
python -m scripts.swebench_wrapper.run_instance `
  --config scripts\swebench_wrapper\config.example.json `
  --spec-file C:\example\swebench-eval\specs\one-instance.json `
  --output-dir C:\example\swebench-eval\outputs\example__repo-123 `
  --prompt-profile richer_hints
```

## Run A Batch

```powershell
python -m scripts.swebench_wrapper.run_batch `
  --config scripts\swebench_wrapper\config.example.json `
  --manifest C:\example\swebench-eval\manifests\pilot.jsonl `
  --output-root C:\example\swebench-eval\outputs `
  --predictions-path C:\example\swebench-eval\predictions\pilot.jsonl `
  --prompt-profile richer_hints `
  --limit 5
```

## Outputs

Per-instance output may include:

- `task.txt`
- `stdout.txt`
- `stderr.txt`
- `patch.diff`
- `meta.json`
- retry attempt logs
- captured session JSON files

Batch output may include:

- `predictions.jsonl`
- `summary.json`
- `retry-manifest.jsonl`

Review generated outputs before sharing them. They can include prompts, local
paths, model configuration diagnostics, command output, and repository diffs.
