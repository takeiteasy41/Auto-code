# SWE-bench Evaluation Helpers

This directory contains optional helper scripts for running AutoCode against a
materialized SWE-bench Lite workspace and then invoking an official harness
through WSL.

These scripts are not required for normal AutoCode usage. They assume you have
already prepared a local SWE-bench evaluation root with manifests, workspaces,
predictions, logs, and harness dependencies.

## Local Evaluation Root

Use a neutral local path and pass it explicitly when possible:

```powershell
$evalRoot = "C:\example\swebench-eval"
```

The PowerShell scripts also accept `-EvalRoot` so you do not need to edit the
scripts for each machine:

```powershell
powershell -File scripts\swebench_eval\Invoke-FrozenLite25WrapperSerial.ps1 `
  -EvalRoot $evalRoot `
  -ManifestPath "$evalRoot\manifests\lite25-wrapper-manifest.jsonl" `
  -InstanceIdsPath "$evalRoot\manifests\lite25-instance-ids.txt" `
  -ConfigPath "$evalRoot\config.json" `
  -ResetOutputs
```

## Standard Flow

From the AutoCode repository root:

```powershell
npm.cmd run check
npm.cmd run build
python -m py_compile scripts/swebench_wrapper/prompt_builder.py scripts/swebench_wrapper/run_instance.py scripts/swebench_wrapper/run_batch.py
```

Rebuild materialized workspaces when needed:

```powershell
powershell -File scripts\swebench_eval\Rebuild-FrozenLite25Workspace.ps1 -EvalRoot $evalRoot
```

Run the wrapper:

```powershell
powershell -File scripts\swebench_eval\Invoke-FrozenLite25WrapperSerial.ps1 `
  -EvalRoot $evalRoot `
  -ResetOutputs
```

Run the official harness:

```powershell
powershell -File scripts\swebench_eval\Invoke-FrozenLite25Harness.ps1 `
  -EvalRoot $evalRoot
```

Proxy settings are optional. Pass them explicitly only when your local network
requires them:

```powershell
powershell -File scripts\swebench_eval\Invoke-FrozenLite25Harness.ps1 `
  -EvalRoot $evalRoot `
  -ProxyUrl "<proxy-url>" `
  -DockerBuildProxyUrl "<docker-build-proxy-url>"
```

Compare two wrapper output roots:

```powershell
powershell -File scripts\swebench_eval\Compare-WrapperRunOutputs.ps1 `
  -BaseOutputRoot "$evalRoot\wrapper-outputs\baseline" `
  -CompareOutputRoot "$evalRoot\wrapper-outputs\candidate"
```

## Inputs

Expected local inputs typically include:

- `<eval-root>\manifests\lite25-instance-ids.txt`
- `<eval-root>\manifests\lite25-wrapper-manifest.jsonl`
- `<eval-root>\config.json`
- materialized repository workspaces referenced by the manifest

Keep manifests, predictions, logs, official reports, and local traces outside
the public repository unless they have been reviewed for paths, prompts, model
diagnostics, and credentials.

## Notes

- Use `.env.local` or `.auto-code/local.env` for real model credentials.
- Do not commit local SWE-bench workspaces, predictions, official harness logs,
  or generated traces.
- The helper scripts are intentionally parameterized so local paths can be
  supplied from the shell or a private runbook.
