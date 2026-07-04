param(
    [Parameter(Mandatory = $true)]
    [string]$EvalRoot,
    [string]$RunLabel = "lite25-harness-run",
    [string]$PredictionsPath = "",
    [string]$InstanceIdsPath = "",
    [string]$WslDistro = "Ubuntu-24.04",
    [string]$RunId = "",
    [string]$LogDir = "",
    [string]$ReportDir = "",
    [string]$ShellScriptPath = "",
    [ValidateSet("none", "base", "env", "instance")]
    [string]$CacheLevel = "instance",
    $Clean = $false,
    [int]$InfraRetryCount = 1,
    [string]$ProxyUrl = "",
    [string]$DockerBuildProxyUrl = "",
    [string]$HuggingFaceCacheRoot = "",
    [string]$HarnessPatchPath = "",
    [switch]$DisableProxy,
    [switch]$DisableDockerBuildProxy,
    [switch]$DisableCondaNetworkHardening,
    [switch]$DryRun
)

. (Join-Path $PSScriptRoot "SwebenchEvalCommon.ps1")

$ErrorActionPreference = "Stop"

function ConvertTo-HarnessBoolText {
    param($Value)

    if ($Value -is [bool]) {
        if ($Value) {
            return "true"
        }
        return "false"
    }

    $text = ([string]$Value).Trim().ToLowerInvariant()
    if ($text -in @("yes", "true", "t", "y", "1")) {
        return "true"
    }
    if ($text -in @("no", "false", "f", "n", "0")) {
        return "false"
    }

    throw "Clean must be a boolean value such as true/false, `$true/`$false, or 1/0. Got: $Value"
}

function Get-AttemptPath {
    param(
        [Parameter(Mandatory = $true)]
        [string]$BasePath,
        [Parameter(Mandatory = $true)]
        [int]$AttemptIndex,
        [switch]$FilePath
    )

    if ($AttemptIndex -eq 0) {
        return $BasePath
    }

    $suffix = "infra-retry$AttemptIndex"
    if (-not $FilePath) {
        return "$BasePath-$suffix"
    }

    $directory = Split-Path -Parent $BasePath
    $leaf = Split-Path -Leaf $BasePath
    $retryLeaf = "$leaf.$suffix"
    if ($directory) {
        return Join-Path $directory $retryLeaf
    }

    return $retryLeaf
}

function Get-ReportInt {
    param(
        $Report,
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    if ($null -eq $Report) {
        return 0
    }
    if ($Report.PSObject.Properties.Name -notcontains $Name) {
        return 0
    }

    return [int]$Report.$Name
}

function Get-HarnessInfraRetryReason {
    param(
        $Result
    )

    if ($null -eq $Result) {
        return ""
    }

    if ([int]$Result.error_instances -gt 0) {
        return "harness_report_error_instances"
    }

    if ([int]$Result.exit_code -eq 0) {
        return ""
    }

    $summaryPath = [string]$Result.summary_path
    $summaryMissing = [string]::IsNullOrWhiteSpace($summaryPath) -or -not (Test-Path -LiteralPath $summaryPath)
    $submittedCount = [int]$Result.submitted_instances
    $completedCount = [int]$Result.completed_instances

    if (-not $summaryMissing -and ($submittedCount -gt 0 -or $completedCount -gt 0)) {
        return ""
    }

    $logText = ""
    $combinedLogPath = [string]$Result.combined_log_path
    if (-not [string]::IsNullOrWhiteSpace($combinedLogPath) -and (Test-Path -LiteralPath $combinedLogPath)) {
        $logText = Get-Content -Raw -Encoding utf8 -LiteralPath $combinedLogPath
    } else {
        $logText = (([string]$Result.stdout_tail), ([string]$Result.stderr_tail)) -join "`n"
    }

    if ([string]::IsNullOrWhiteSpace($logText)) {
        return ""
    }

    $retryablePatterns = @(
        "requests\.exceptions\.(ConnectionError|ConnectTimeout|ReadTimeout|Timeout|SSLError|ProxyError|ChunkedEncodingError)",
        "urllib3\.exceptions\.(ProtocolError|MaxRetryError|ReadTimeoutError|ConnectTimeoutError|SSLError|NameResolutionError)",
        "RemoteDisconnected|Connection aborted|Connection reset by peer|ConnectionResetError|ConnectionRefusedError",
        "Temporary failure in name resolution|Name or service not known|Failed to establish a new connection",
        "CondaHTTPError|CondaSSLError|CondaConnectionError|HTTP 000 CONNECTION FAILED",
        "Cannot connect to the Docker daemon|docker\.errors\.(DockerException|APIError)"
    )

    foreach ($pattern in $retryablePatterns) {
        if ($logText -match $pattern) {
            return "harness_startup_infra_error"
        }
    }

    if (
        $summaryMissing -and
        $submittedCount -eq 0 -and
        $completedCount -eq 0 -and
        $logText -match "(build_base_images|build_env_images|make_test_spec|get_requirements_by_commit)" -and
        $logText -match "(Traceback|Exception|Error)"
    ) {
        return "harness_startup_env_build_error"
    }

    return ""
}

function ConvertTo-ShSingleQuoted {
    param(
        [AllowEmptyString()]
        [string]$Value
    )

    return "'" + $Value.Replace("'", "'\''") + "'"
}

function New-HarnessEnvironmentScript {
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("export AUTO_CODE_SWEBENCH_HARNESS_PATCHES=1") | Out-Null
    if (-not [string]::IsNullOrWhiteSpace($HuggingFaceCacheRoot)) {
        $linuxHuggingFaceCacheRoot = Convert-WindowsPathToLinux -PathText $HuggingFaceCacheRoot
        $quotedHuggingFaceCacheRoot = ConvertTo-ShSingleQuoted $linuxHuggingFaceCacheRoot
        $lines.Add("export HF_HOME=$quotedHuggingFaceCacheRoot") | Out-Null
        $lines.Add("export HF_DATASETS_CACHE=$quotedHuggingFaceCacheRoot/datasets") | Out-Null
        $lines.Add("export HUGGINGFACE_HUB_CACHE=$quotedHuggingFaceCacheRoot/hub") | Out-Null
    }
    if (-not $DisableCondaNetworkHardening) {
        $lines.Add("export AUTO_CODE_SWEBENCH_CONDA_NETWORK_HARDENING=1") | Out-Null
        $lines.Add("export AUTO_CODE_CONDA_REMOTE_CONNECT_TIMEOUT_SECS=30") | Out-Null
        $lines.Add("export AUTO_CODE_CONDA_REMOTE_READ_TIMEOUT_SECS=120") | Out-Null
        $lines.Add("export AUTO_CODE_CONDA_REMOTE_MAX_RETRIES=5") | Out-Null
        $lines.Add("export AUTO_CODE_PIP_DEFAULT_TIMEOUT=120") | Out-Null
        $lines.Add("export AUTO_CODE_PIP_RETRIES=5") | Out-Null
    } else {
        $lines.Add("export AUTO_CODE_SWEBENCH_CONDA_NETWORK_HARDENING=0") | Out-Null
    }

    if (-not [string]::IsNullOrWhiteSpace($HarnessPatchPath)) {
        $linuxHarnessPatchPath = Convert-WindowsPathToLinux -PathText $HarnessPatchPath
        $lines.Add(
            "export PYTHONPATH=" +
            (ConvertTo-ShSingleQuoted $linuxHarnessPatchPath) +
            '${PYTHONPATH:+:$PYTHONPATH}'
        ) | Out-Null
    }

    if (-not $DisableProxy -and -not [string]::IsNullOrWhiteSpace($ProxyUrl)) {
        $quotedProxy = ConvertTo-ShSingleQuoted $ProxyUrl
        $lines.Add("export HTTP_PROXY=$quotedProxy") | Out-Null
        $lines.Add("export HTTPS_PROXY=$quotedProxy") | Out-Null
        $lines.Add("export ALL_PROXY=$quotedProxy") | Out-Null
        $lines.Add("export http_proxy=$quotedProxy") | Out-Null
        $lines.Add("export https_proxy=$quotedProxy") | Out-Null
        $lines.Add("export all_proxy=$quotedProxy") | Out-Null
    }

    if (-not $DisableDockerBuildProxy -and -not [string]::IsNullOrWhiteSpace($DockerBuildProxyUrl)) {
        $quotedDockerProxy = ConvertTo-ShSingleQuoted $DockerBuildProxyUrl
        $quotedNoProxy = ConvertTo-ShSingleQuoted "localhost,127.0.0.1,host.docker.internal"
        $lines.Add("export SWE_BENCH_DOCKER_BUILD_HTTP_PROXY=$quotedDockerProxy") | Out-Null
        $lines.Add("export SWE_BENCH_DOCKER_BUILD_HTTPS_PROXY=$quotedDockerProxy") | Out-Null
        $lines.Add("export SWE_BENCH_DOCKER_BUILD_ALL_PROXY=$quotedDockerProxy") | Out-Null
        $lines.Add("export SWE_BENCH_DOCKER_BUILD_NO_PROXY=$quotedNoProxy") | Out-Null
    }

    return ($lines -join "`n")
}

function Invoke-HarnessEvaluationAttempt {
    param(
        [Parameter(Mandatory = $true)]
        [int]$AttemptIndex
    )

    $attemptRunLabel = if ($AttemptIndex -eq 0) {
        $RunLabel
    } else {
        "$RunLabel-infra-retry$AttemptIndex"
    }
    $attemptRunId = if ($AttemptIndex -eq 0) {
        $RunId
    } else {
        $RunId + "_infra_retry$AttemptIndex"
    }
    $attemptLogDir = Get-AttemptPath -BasePath $LogDir -AttemptIndex $AttemptIndex
    $attemptReportDir = Get-AttemptPath -BasePath $ReportDir -AttemptIndex $AttemptIndex
    $attemptShellScriptPath = Get-AttemptPath -BasePath $ShellScriptPath -AttemptIndex $AttemptIndex -FilePath

    $stdoutPath = Join-Path $attemptLogDir "run-evaluation.stdout.txt"
    $stderrPath = Join-Path $attemptLogDir "run-evaluation.stderr.txt"
    $combinedLogPath = Join-Path $attemptLogDir "run-evaluation.txt"
    $exitPath = Join-Path $attemptLogDir "run-evaluation.exit.txt"

    New-Item -ItemType Directory -Force $attemptLogDir | Out-Null
    New-Item -ItemType Directory -Force $attemptReportDir | Out-Null
    New-Item -ItemType Directory -Force (Split-Path -Parent $attemptShellScriptPath) | Out-Null

    $linuxSweBenchRoot = Convert-WindowsPathToLinux -PathText $sweBenchRoot
    $linuxPredictionsPath = Convert-WindowsPathToLinux -PathText $PredictionsPath
    $linuxReportDir = Convert-WindowsPathToLinux -PathText $attemptReportDir
    $linuxStdoutPath = Convert-WindowsPathToLinux -PathText $stdoutPath
    $linuxStderrPath = Convert-WindowsPathToLinux -PathText $stderrPath
    $linuxExitPath = Convert-WindowsPathToLinux -PathText $exitPath
    $linuxShellScriptPath = Convert-WindowsPathToLinux -PathText $attemptShellScriptPath

    $scriptTemplate = @'
#!/bin/sh
cd __SWEBENCH_ROOT__ || exit 97
export HF_HUB_OFFLINE=1
export HF_DATASETS_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
__HARNESS_ENVIRONMENT__
exec > __STDOUT__ 2> __STDERR__
__PYTHON__ -m swebench.harness.run_evaluation -d SWE-bench/SWE-bench_Lite -p __PREDICTIONS__ -i __IDS__ -id __RUN_ID__ -n none --cache_level __CACHE_LEVEL__ --clean __CLEAN__ --report_dir __REPORT_DIR__
status=$?
echo $status > __EXIT_PATH__
exit $status
'@

    $scriptContent = $scriptTemplate.
        Replace("__SWEBENCH_ROOT__", $linuxSweBenchRoot).
        Replace("__STDOUT__", $linuxStdoutPath).
        Replace("__STDERR__", $linuxStderrPath).
        Replace("__PYTHON__", "$linuxSweBenchRoot/.venv-wsl/bin/python").
        Replace("__PREDICTIONS__", $linuxPredictionsPath).
        Replace("__IDS__", $joinedIds).
        Replace("__RUN_ID__", $attemptRunId).
        Replace("__CACHE_LEVEL__", $CacheLevel).
        Replace("__CLEAN__", $cleanText).
        Replace("__HARNESS_ENVIRONMENT__", (New-HarnessEnvironmentScript)).
        Replace("__REPORT_DIR__", $linuxReportDir).
        Replace("__EXIT_PATH__", $linuxExitPath)

    Write-Utf8NoBomFile -Path $attemptShellScriptPath -Content $scriptContent
    if (Test-Path $exitPath) {
        Remove-Item -Force -LiteralPath $exitPath
    }

    & wsl -d $WslDistro sh $linuxShellScriptPath | Out-Null

    $exitCode = if (Test-Path $exitPath) {
        [int](Get-Content -Raw -Encoding utf8 $exitPath).Trim()
    } else {
        -999
    }

    $combinedLog = ""
    if (Test-Path $stdoutPath) {
        $combinedLog = Get-Content -Raw -Encoding utf8 $stdoutPath
    }
    if (Test-Path $stderrPath) {
        if ($combinedLog) {
            $combinedLog += "`r`n`r`n--- STDERR ---`r`n"
        }
        $combinedLog += Get-Content -Raw -Encoding utf8 $stderrPath
    }
    Write-Utf8NoBomFile -Path $combinedLogPath -Content $combinedLog

    $summaryPath = $null
    $summaryFile = Get-ChildItem -Path $sweBenchRoot -Filter ("*." + $attemptRunId + ".json") -File |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if ($summaryFile) {
        $summaryPath = $summaryFile.FullName
    }

    $summary = $null
    if ($summaryPath -and (Test-Path $summaryPath)) {
        $summary = Get-Content -Raw -Encoding utf8 $summaryPath | ConvertFrom-Json
    }

    $stdoutTail = if (Test-Path $stdoutPath) {
        Get-Content -Encoding utf8 -Path $stdoutPath -Tail 40 | Out-String
    } else {
        ""
    }
    $stderrTail = if (Test-Path $stderrPath) {
        Get-Content -Encoding utf8 -Path $stderrPath -Tail 40 | Out-String
    } else {
        ""
    }

    $result = [ordered]@{
        attempt_index = $AttemptIndex
        run_label = $attemptRunLabel
        run_id = $attemptRunId
        exit_code = $exitCode
        stdout_path = $stdoutPath
        stderr_path = $stderrPath
        combined_log_path = $combinedLogPath
        summary_path = $summaryPath
        stdout_tail = $stdoutTail
        stderr_tail = $stderrTail
        total_instances = Get-ReportInt -Report $summary -Name "total_instances"
        submitted_instances = Get-ReportInt -Report $summary -Name "submitted_instances"
        completed_instances = Get-ReportInt -Report $summary -Name "completed_instances"
        resolved_instances = Get-ReportInt -Report $summary -Name "resolved_instances"
        unresolved_instances = Get-ReportInt -Report $summary -Name "unresolved_instances"
        error_instances = Get-ReportInt -Report $summary -Name "error_instances"
    }

    return [PSCustomObject]$result
}

if ($InfraRetryCount -lt 0) {
    throw "InfraRetryCount must be >= 0. Got: $InfraRetryCount"
}

if (-not $PredictionsPath) {
    $PredictionsPath = Join-Path $EvalRoot ("predictions\lite25-" + $RunLabel + ".jsonl")
}
if (-not $InstanceIdsPath) {
    $InstanceIdsPath = Join-Path $EvalRoot "manifests\lite25-instance-ids.txt"
}
if (-not $RunId) {
    $RunId = "auto_code_" + (($RunLabel -replace "[^A-Za-z0-9]+", "_").Trim("_"))
}
if (-not $LogDir) {
    $LogDir = Join-Path $EvalRoot ("logs\" + $RunLabel)
}
if (-not $ReportDir) {
    $ReportDir = Join-Path $EvalRoot ("runs\" + $RunLabel)
}
if (-not $ShellScriptPath) {
    $ShellScriptPath = Join-Path $EvalRoot ("tmp\" + $RunLabel + "-harness.sh")
}
if (-not $HarnessPatchPath) {
    $HarnessPatchPath = Join-Path (Get-SwebenchRepoRoot) "scripts\swebench_eval\harness_sitecustomize"
}
if (-not (Test-Path $HarnessPatchPath)) {
    throw "Harness patch path not found: $HarnessPatchPath"
}

$sweBenchRoot = Join-Path $EvalRoot "SWE-bench"
$instanceIds = Get-InstanceIdList -Path $InstanceIdsPath
$joinedIds = $instanceIds -join " "
$cleanText = ConvertTo-HarnessBoolText $Clean
$cleanBool = $cleanText -eq "true"

if (-not $DisableProxy -and -not [string]::IsNullOrWhiteSpace($ProxyUrl)) {
    Set-SwebenchProxyEnvironment -ProxyUrl $ProxyUrl
}

if ($DryRun) {
    $plannedAttempts = @(
        for ($attemptIndex = 0; $attemptIndex -le $InfraRetryCount; $attemptIndex += 1) {
            $attemptRunLabel = if ($attemptIndex -eq 0) {
                $RunLabel
            } else {
                "$RunLabel-infra-retry$attemptIndex"
            }
            $attemptRunId = if ($attemptIndex -eq 0) {
                $RunId
            } else {
                $RunId + "_infra_retry$attemptIndex"
            }
            [PSCustomObject]@{
                attempt_index = $attemptIndex
                run_label = $attemptRunLabel
                run_id = $attemptRunId
                log_dir = Get-AttemptPath -BasePath $LogDir -AttemptIndex $attemptIndex
                report_dir = Get-AttemptPath -BasePath $ReportDir -AttemptIndex $attemptIndex
                shell_script_path = Get-AttemptPath -BasePath $ShellScriptPath -AttemptIndex $attemptIndex -FilePath
            }
        }
    )

    [PSCustomObject]@{
        action = "dry-run"
        swebench_root = $sweBenchRoot
        predictions_path = $PredictionsPath
        instance_ids_path = $InstanceIdsPath
        wsl_distro = $WslDistro
        run_id = $RunId
        log_dir = $LogDir
        report_dir = $ReportDir
        shell_script_path = $ShellScriptPath
        harness_patch_path = $HarnessPatchPath
        cache_level = $CacheLevel
        clean = $cleanBool
        infra_retry_count = $InfraRetryCount
        proxy_url = $(if ($DisableProxy) { "" } else { $ProxyUrl })
        docker_build_proxy_url = $(if ($DisableDockerBuildProxy) { "" } else { $DockerBuildProxyUrl })
        huggingface_cache_root = $HuggingFaceCacheRoot
        conda_network_hardening = (-not $DisableCondaNetworkHardening)
        planned_attempts = $plannedAttempts
    } | ConvertTo-Json -Depth 6
    exit 0
}

if (-not (Test-Path $PredictionsPath)) {
    throw "Predictions file not found: $PredictionsPath"
}

$attemptResults = New-Object System.Collections.Generic.List[object]
$finalResult = $null

for ($attemptIndex = 0; $attemptIndex -le $InfraRetryCount; $attemptIndex += 1) {
    $result = Invoke-HarnessEvaluationAttempt -AttemptIndex $attemptIndex
    $infraRetryReason = Get-HarnessInfraRetryReason -Result $result
    $result | Add-Member -NotePropertyName "infra_retry_reason" -NotePropertyValue $infraRetryReason -Force
    $attemptResults.Add($result) | Out-Null
    $finalResult = $result

    $hasHarnessErrors = -not [string]::IsNullOrWhiteSpace($infraRetryReason)
    if ($hasHarnessErrors -and $attemptIndex -lt $InfraRetryCount) {
        continue
    }

    break
}

[PSCustomObject]@{
    run_label = $finalResult.run_label
    run_id = $finalResult.run_id
    exit_code = $finalResult.exit_code
    stdout_path = $finalResult.stdout_path
    stderr_path = $finalResult.stderr_path
    combined_log_path = $finalResult.combined_log_path
    summary_path = $finalResult.summary_path
    stdout_tail = $finalResult.stdout_tail
    stderr_tail = $finalResult.stderr_tail
    infra_retry_count = $InfraRetryCount
    infra_retry_performed = $attemptResults.Count -gt 1
    attempt_count = $attemptResults.Count
    attempts = @($attemptResults.ToArray())
} | ConvertTo-Json -Depth 6

if ($finalResult.exit_code -ne 0) {
    exit $finalResult.exit_code
}
