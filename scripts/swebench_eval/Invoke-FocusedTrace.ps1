param(
    [Parameter(Mandatory = $true)]
    [string]$EvalRoot,
    [Parameter(Mandatory = $true)]
    [string]$InstanceId,
    [string]$RunLabel = ("lite25-" + (Get-Date -Format "yyyyMMdd-HHmmss") + "-focused-trace"),
    [string]$ManifestPath = "",
    [string]$SpecOverridesPath = "",
    [string]$ConfigPath = "",
    [string]$EnvFile = "",
    [string]$PromptProfile = "",
    [switch]$NoReport
)

. (Join-Path $PSScriptRoot "SwebenchEvalCommon.ps1")

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
    $ManifestPath = Join-Path $EvalRoot "manifests\lite25-wrapper-manifest.jsonl"
}
if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $EvalRoot "config.json"
}

$instanceId = $InstanceId
$repoRoot = Get-SwebenchRepoRoot
if (-not $EnvFile) {
    $EnvFile = Join-Path $repoRoot ".auto-code\local.env"
}
$manifestRecords = Load-JsonLines -Path $ManifestPath
$instanceRecord = $manifestRecords | Where-Object { [string]$_.instance_id -eq $instanceId } | Select-Object -First 1
if ($null -eq $instanceRecord) {
    throw "Instance not found in manifest: $instanceId"
}
$workspaceRepoPath = [string]$instanceRecord.repo_path

$outputRoot = Join-Path $EvalRoot ("wrapper-outputs\" + $RunLabel)
$tempSpecDir = Join-Path $EvalRoot ("tmp\" + $RunLabel + "-specs")
$predictionsPath = Join-Path $EvalRoot ("predictions\lite25-" + $RunLabel + ".jsonl")
$idsPath = Join-Path $EvalRoot ("tmp\" + $RunLabel + "-ids.txt")
$tracePath = Join-Path $outputRoot "agent-trace.jsonl"
$runInfoPath = Join-Path $outputRoot "trace-run-info.json"
$reportJsonPath = Join-Path $outputRoot "trace-report.json"
$reportMarkdownPath = Join-Path $outputRoot "trace-report.md"

function Write-WorkspaceGitSnapshot {
    param(
        [Parameter(Mandatory = $true)]
        [string]$RepoPath,
        [Parameter(Mandatory = $true)]
        [string]$OutputRoot,
        [Parameter(Mandatory = $true)]
        [string]$Prefix
    )

    New-Item -ItemType Directory -Force $OutputRoot | Out-Null
    $statusPath = Join-Path $OutputRoot ($Prefix + "-workspace-status.txt")
    $nameOnlyPath = Join-Path $OutputRoot ($Prefix + "-workspace-diff-name-only.txt")
    $diffPath = Join-Path $OutputRoot ($Prefix + "-workspace-diff.patch")

    if ([string]::IsNullOrWhiteSpace($RepoPath) -or -not (Test-Path -LiteralPath $RepoPath)) {
        $message = "Workspace repo path not found: $RepoPath`r`n"
        Write-Utf8NoBomFile -Path $statusPath -Content $message
        Write-Utf8NoBomFile -Path $nameOnlyPath -Content $message
        Write-Utf8NoBomFile -Path $diffPath -Content $message
        return
    }

    Push-Location $RepoPath
    try {
        $status = (& git status --short 2>&1 | Out-String)
        $nameOnly = (& git diff --name-only 2>&1 | Out-String)
        $diff = (& git diff --no-ext-diff --binary 2>&1 | Out-String)
    }
    finally {
        Pop-Location
    }

    Write-Utf8NoBomFile -Path $statusPath -Content $status
    Write-Utf8NoBomFile -Path $nameOnlyPath -Content $nameOnly
    Write-Utf8NoBomFile -Path $diffPath -Content $diff
}

New-Item -ItemType Directory -Force (Split-Path -Parent $idsPath) | Out-Null
Write-Utf8NoBomFile -Path $idsPath -Content ($instanceId + "`r`n")

Import-LocalEnvFile -EnvFile $EnvFile

$previousTracePath = $env:AUTO_CODE_AGENT_TRACE_PATH
if ([string]::IsNullOrWhiteSpace($env:AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS)) {
    $env:AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS = "90000"
}
if ([string]::IsNullOrWhiteSpace($env:AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT)) {
    $env:AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "0"
}
if ([string]::IsNullOrWhiteSpace($env:AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS)) {
$env:AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS = "5000"
}
$env:AUTO_CODE_AGENT_TRACE_PATH = $tracePath

Remove-PathSafe -TargetPath $outputRoot -RootText $EvalRoot
Remove-PathSafe -TargetPath $tempSpecDir -RootText $EvalRoot
if (Test-Path $predictionsPath) {
    Remove-Item -Force -LiteralPath $predictionsPath
}
New-Item -ItemType Directory -Force $outputRoot | Out-Null
Write-WorkspaceGitSnapshot -RepoPath $workspaceRepoPath -OutputRoot $outputRoot -Prefix "pre-run"

$wrapperError = $null
$wrapperExitCode = 0
try {
    $wrapperArgs = @{
        EvalRoot = $EvalRoot
        RunLabel = $RunLabel
        ManifestPath = $ManifestPath
        ConfigPath = $ConfigPath
        EnvFile = $EnvFile
        OutputRoot = $outputRoot
        TempSpecDir = $tempSpecDir
        PredictionsPath = $predictionsPath
        InstanceIdsPath = $idsPath
        PromptProfile = $PromptProfile
        ForceRerun = $true
    }
    if (-not [string]::IsNullOrWhiteSpace($SpecOverridesPath)) {
        $wrapperArgs["SpecOverridesPath"] = $SpecOverridesPath
    }
    & (Join-Path $PSScriptRoot "Invoke-FrozenLite25WrapperSerial.ps1") @wrapperArgs
    $wrapperExitCode = $LASTEXITCODE
}
catch {
    $wrapperError = [string]$_
    $wrapperExitCode = 1
}
finally {
    if ($null -eq $previousTracePath) {
        Remove-Item Env:\AUTO_CODE_AGENT_TRACE_PATH -ErrorAction SilentlyContinue
    } else {
        $env:AUTO_CODE_AGENT_TRACE_PATH = $previousTracePath
    }
}

New-Item -ItemType Directory -Force $outputRoot | Out-Null
Write-WorkspaceGitSnapshot -RepoPath $workspaceRepoPath -OutputRoot $outputRoot -Prefix "post-run"
$runInfo = [ordered]@{
    created_at = (Get-Date).ToUniversalTime().ToString("o")
    run_label = $RunLabel
    instance_id = $instanceId
    repo_root = $repoRoot
    eval_root = $EvalRoot
    paths = [ordered]@{
        output_root = $outputRoot
        instance_output_dir = (Join-Path $outputRoot $instanceId)
        summary_json = (Join-Path $outputRoot "summary.json")
        meta_json = (Join-Path (Join-Path $outputRoot $instanceId) "meta.json")
        predictions_jsonl = $predictionsPath
        agent_trace_jsonl = $tracePath
        report_json = $reportJsonPath
        report_markdown = $reportMarkdownPath
        pre_run_workspace_status = (Join-Path $outputRoot "pre-run-workspace-status.txt")
        pre_run_workspace_diff_name_only = (Join-Path $outputRoot "pre-run-workspace-diff-name-only.txt")
        pre_run_workspace_diff = (Join-Path $outputRoot "pre-run-workspace-diff.patch")
        post_run_workspace_status = (Join-Path $outputRoot "post-run-workspace-status.txt")
        post_run_workspace_diff_name_only = (Join-Path $outputRoot "post-run-workspace-diff-name-only.txt")
        post_run_workspace_diff = (Join-Path $outputRoot "post-run-workspace-diff.patch")
    }
    model = [ordered]@{
        provider = $env:AUTO_CODE_PROVIDER
        model = $env:AUTO_CODE_MODEL
        base_url = $env:AUTO_CODE_BASE_URL
    }
    env = [ordered]@{
        agent_trace_env = "AUTO_CODE_AGENT_TRACE_PATH"
        request_timeout_ms = $env:AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS
        network_retry_count = $env:AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT
        network_retry_backoff_ms = $env:AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS
    }
    wrapper = [ordered]@{
        exit_code = $wrapperExitCode
        error = $wrapperError
        script = (Join-Path $PSScriptRoot "Invoke-FrozenLite25WrapperSerial.ps1")
        manifest_path = $ManifestPath
        spec_overrides_path = $SpecOverridesPath
        config_path = $ConfigPath
        prompt_profile = $PromptProfile
    }
}
Write-Utf8NoBomFile -Path $runInfoPath -Content (($runInfo | ConvertTo-Json -Depth 20) + "`r`n")

if (-not $NoReport) {
    $reportScript = Join-Path $PSScriptRoot "build_autocode_trace_report.py"
    & python $reportScript --run-info $runInfoPath
    if ($LASTEXITCODE -ne 0) {
        throw "Trace report builder failed with exit code $LASTEXITCODE"
    }
}

$result = [ordered]@{
    run_label = $RunLabel
    instance_id = $instanceId
    output_root = $outputRoot
    trace_path = $tracePath
    run_info_path = $runInfoPath
    report_json_path = $reportJsonPath
    report_markdown_path = $reportMarkdownPath
    wrapper_exit_code = $wrapperExitCode
    wrapper_error = $wrapperError
}

$result | ConvertTo-Json -Depth 8

if ($wrapperError) {
    throw "Focused trace wrapper failed: $wrapperError"
}
if ($wrapperExitCode -ne 0) {
    exit $wrapperExitCode
}
