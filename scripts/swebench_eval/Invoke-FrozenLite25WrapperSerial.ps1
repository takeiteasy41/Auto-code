param(
    [Parameter(Mandatory = $true)]
    [string]$EvalRoot,
    [string]$RunLabel = "lite25-wrapper-run",
    [string]$ManifestPath = "",
    [string]$SpecOverridesPath = "",
    [string]$InstanceIdsPath = "",
    [string]$ConfigPath = "",
    [string]$EnvFile = "",
    [string]$OutputRoot = "",
    [string]$TempSpecDir = "",
    [string]$PredictionsPath = "",
    [string]$PromptProfile = "",
    [string[]]$OnlyIds = @(),
    [int]$Limit = 0,
    [switch]$ResetOutputs,
    [switch]$ForceRerun,
    [switch]$DryRun
)

. (Join-Path $PSScriptRoot "SwebenchEvalCommon.ps1")

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
    $ManifestPath = Join-Path $EvalRoot "manifests\lite25-wrapper-manifest.jsonl"
}
if ([string]::IsNullOrWhiteSpace($InstanceIdsPath)) {
    $InstanceIdsPath = Join-Path $EvalRoot "manifests\lite25-instance-ids.txt"
}
if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $EvalRoot "config.json"
}

if (-not $OutputRoot) {
    $OutputRoot = Join-Path $EvalRoot ("wrapper-outputs\" + $RunLabel)
}
if (-not $TempSpecDir) {
    $TempSpecDir = Join-Path $EvalRoot ("tmp\" + $RunLabel + "-specs")
}
if (-not $PredictionsPath) {
    $PredictionsPath = Join-Path $EvalRoot ("predictions\lite25-" + $RunLabel + ".jsonl")
}
$PromptProfile = Normalize-PromptProfile $PromptProfile

$repoRoot = Get-SwebenchRepoRoot
if (-not $EnvFile) {
    $EnvFile = Join-Path $repoRoot ".auto-code\local.env"
}
$manifestRecords = Load-JsonLines -Path $ManifestPath
$recordMap = @{}
foreach ($record in $manifestRecords) {
    $recordMap[[string]$record.instance_id] = $record
}
$overrideMap = @{}
if (-not [string]::IsNullOrWhiteSpace($SpecOverridesPath)) {
    if (-not (Test-Path $SpecOverridesPath)) {
        throw "Spec overrides file not found: $SpecOverridesPath"
    }

    $overridePayload = Get-Content -Raw -Encoding utf8 $SpecOverridesPath | ConvertFrom-Json
    if ($overridePayload -is [System.Collections.IEnumerable] -and -not ($overridePayload -is [string])) {
        foreach ($item in @($overridePayload)) {
            if ($null -eq $item) {
                continue
            }
            $overrideInstanceId = [string]$item.instance_id
            if ([string]::IsNullOrWhiteSpace($overrideInstanceId)) {
                throw "Spec override item missing instance_id in $SpecOverridesPath"
            }
            $overrideMap[$overrideInstanceId] = $item
        }
    } else {
        throw "Spec overrides file must be a JSON array of per-instance override objects: $SpecOverridesPath"
    }
}

$normalizedOnlyIds = @(
    @($OnlyIds) | Where-Object {
        -not [string]::IsNullOrWhiteSpace([string]$_)
    } | ForEach-Object {
        ([string]$_) -split ","
    } | ForEach-Object {
        ([string]$_).Trim()
    } | Where-Object {
        -not [string]::IsNullOrWhiteSpace([string]$_)
    }
)

$instanceIds = @(
    if ($normalizedOnlyIds.Count -gt 0) {
        $normalizedOnlyIds
    } else {
        Get-InstanceIdList -Path $InstanceIdsPath
    }
)
if ($Limit -gt 0) {
    $instanceIds = @($instanceIds | Select-Object -First $Limit)
}

if ($ResetOutputs) {
    Remove-PathSafe -TargetPath $OutputRoot -RootText $EvalRoot
    Remove-PathSafe -TargetPath $TempSpecDir -RootText $EvalRoot
    if (Test-Path $PredictionsPath) {
        Remove-Item -Force -LiteralPath $PredictionsPath
    }
}

if ($DryRun) {
    [PSCustomObject]@{
        action = "dry-run"
        repo_root = $repoRoot
        run_label = $RunLabel
        output_root = $OutputRoot
        temp_spec_dir = $TempSpecDir
        predictions_path = $PredictionsPath
        manifest_path = $ManifestPath
        config_path = $ConfigPath
        env_file = $EnvFile
        prompt_profile = $PromptProfile
        spec_overrides_path = $SpecOverridesPath
        override_instance_ids = @($overrideMap.Keys | Sort-Object)
        instance_ids = $instanceIds
    } | ConvertTo-Json -Depth 6
    exit 0
}

Set-SwebenchProxyEnvironment
Import-LocalEnvFile -EnvFile $EnvFile
Ensure-RequiredEnvironment -Names @(
    "AUTO_CODE_PROVIDER",
    "AUTO_CODE_API_KEY",
    "AUTO_CODE_BASE_URL",
    "AUTO_CODE_MODEL"
)

New-Item -ItemType Directory -Force $OutputRoot | Out-Null
New-Item -ItemType Directory -Force $TempSpecDir | Out-Null

function Test-RetryCandidate {
    param($Result)

    if ($null -ne $Result.prediction_record) {
        return $false
    }

    $flags = @()
    if ($null -ne $Result.diagnostic_flags) {
        $flags = @($Result.diagnostic_flags)
    }

    if ($flags -contains "protocol_error" -or $flags -contains "step_limit") {
        return $true
    }

    if ($Result.status -eq "agent_completed_no_diff" -or $Result.status -eq "no_patch") {
        return $true
    }

    if ($Result.task_status -eq "completed" -and -not [string]::IsNullOrWhiteSpace([string]$Result.final_summary)) {
        return $true
    }

    return $false
}

function Test-PredictionEmitted {
    param($Result)

    if ($Result.PSObject.Properties.Name -contains "prediction_emitted") {
        return [bool]$Result.prediction_emitted
    }

    return $null -ne $Result.prediction_record
}

function Test-PatchAccepted {
    param($Result)

    if ($Result.PSObject.Properties.Name -contains "patch_accepted") {
        return [bool]$Result.patch_accepted
    }

    return $null -ne $Result.prediction_record
}

function Get-WrapperMetaResults {
    param(
        [string]$Root,
        [string[]]$OrderedIds
    )

    $results = New-Object System.Collections.Generic.List[object]
    foreach ($instanceId in $OrderedIds) {
        $metaPath = Join-Path (Join-Path $Root $instanceId) "meta.json"
        if (-not (Test-Path $metaPath)) {
            continue
        }

        $results.Add((Get-Content -Raw -Encoding utf8 $metaPath | ConvertFrom-Json)) | Out-Null
    }

    return ,($results.ToArray())
}

function Write-PredictionsFromResults {
    param(
        $Results,
        [string]$Path
    )

    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($result in $Results) {
        if ($null -eq $result.prediction_record) {
            continue
        }

        $lines.Add(($result.prediction_record | ConvertTo-Json -Compress -Depth 20)) | Out-Null
    }

    Write-Utf8NoBomFile -Path $Path -Content (($lines -join "`r`n") + $(if ($lines.Count -gt 0) { "`r`n" } else { "" }))
}

function Write-SummaryFromResults {
    param(
        $Results,
        [string]$Path
    )

    $statusCounts = @{}
    foreach ($group in ($Results | Group-Object status)) {
        $statusCounts[$group.Name] = $group.Count
    }
    $wrapperOutcomeCounts = @{}
    foreach ($result in $Results) {
        $wrapperOutcome = [string]$result.wrapper_outcome
        if ([string]::IsNullOrWhiteSpace($wrapperOutcome)) {
            $wrapperOutcome = "unknown"
        }
        if (-not $wrapperOutcomeCounts.ContainsKey($wrapperOutcome)) {
            $wrapperOutcomeCounts[$wrapperOutcome] = 0
        }
        $wrapperOutcomeCounts[$wrapperOutcome] += 1
    }

    $predictionEmitted = @($Results | Where-Object { Test-PredictionEmitted $_ })
    $patchAccepted = @($Results | Where-Object { Test-PatchAccepted $_ })
    $missingPredictions = @($Results | Where-Object { -not (Test-PredictionEmitted $_) })
    $legacyResolved = @($Results | Where-Object { $_.status -eq "resolved" })

    $summary = [ordered]@{
        total = @($Results).Count
        status_counts = $statusCounts
        prediction_count = $predictionEmitted.Count
        prediction_emitted_count = $predictionEmitted.Count
        patch_accepted_count = $patchAccepted.Count
        wrapper_accepted_count = $patchAccepted.Count
        prediction_emitted_instance_ids = @($predictionEmitted | Select-Object -ExpandProperty instance_id)
        patch_accepted_instance_ids = @($patchAccepted | Select-Object -ExpandProperty instance_id)
        wrapper_accepted_instance_ids = @($patchAccepted | Select-Object -ExpandProperty instance_id)
        missing_prediction_ids = @($missingPredictions | Select-Object -ExpandProperty instance_id)
        wrapper_outcome_counts = $wrapperOutcomeCounts
        retry_candidate_ids = @($Results | Where-Object { Test-RetryCandidate $_ } | Select-Object -ExpandProperty instance_id)
        legacy_resolved_instance_ids = @($legacyResolved | Select-Object -ExpandProperty instance_id)
        resolved_instance_ids = @($legacyResolved | Select-Object -ExpandProperty instance_id)
        results = @($Results)
    }

    Write-Utf8NoBomFile -Path $Path -Content (($summary | ConvertTo-Json -Depth 10))
}

function Merge-SpecOverride {
    param(
        [Parameter(Mandatory = $true)]
        $BaseRecord,
        $OverrideRecord
    )

    if ($null -eq $OverrideRecord) {
        return $BaseRecord
    }

    $merged = [ordered]@{}
    foreach ($property in $BaseRecord.PSObject.Properties) {
        $merged[$property.Name] = $property.Value
    }

    foreach ($property in $OverrideRecord.PSObject.Properties) {
        if ($property.Name -eq "instance_id") {
            continue
        }
        $merged[$property.Name] = $property.Value
    }

    return [PSCustomObject]$merged
}

$total = @($instanceIds).Count
for ($index = 0; $index -lt $total; $index += 1) {
    $instanceId = $instanceIds[$index]
    if (-not $recordMap.ContainsKey($instanceId)) {
        throw "Instance not found in manifest: $instanceId"
    }

    $outputDir = Join-Path $OutputRoot $instanceId
    $metaPath = Join-Path $outputDir "meta.json"
    if ((Test-Path $metaPath) -and -not $ForceRerun) {
        $existing = Get-Content -Raw -Encoding utf8 $metaPath | ConvertFrom-Json
        Write-Host ("[{0}/{1}] skip {2} status={3} patch={4}" -f ($index + 1), $total, $instanceId, $existing.status, [bool]$existing.patch_path)
        continue
    }

    if (Test-Path $outputDir) {
        Remove-PathSafe -TargetPath $outputDir -RootText $OutputRoot
    }

    $specPath = Join-Path $TempSpecDir ($instanceId + ".json")
    $specRecord = $recordMap[$instanceId]
    if ($overrideMap.ContainsKey($instanceId)) {
        $specRecord = Merge-SpecOverride -BaseRecord $specRecord -OverrideRecord $overrideMap[$instanceId]
    }
    Write-Utf8NoBomFile -Path $specPath -Content (($specRecord | ConvertTo-Json -Depth 20))

    Write-Host ("[{0}/{1}] run {2}" -f ($index + 1), $total, $instanceId)
    Push-Location $repoRoot
    try {
        $pythonArgs = @(
            "-m", "scripts.swebench_wrapper.run_instance",
            "--config", $ConfigPath,
            "--spec-file", $specPath,
            "--output-dir", $outputDir
        )
        if (-not [string]::IsNullOrWhiteSpace($PromptProfile)) {
            $pythonArgs += @("--prompt-profile", $PromptProfile)
        }
        & python @pythonArgs | Out-Null
        $exitCode = $LASTEXITCODE
    }
    finally {
        Pop-Location
    }

    if (-not (Test-Path $metaPath)) {
        throw "Wrapper run did not produce metadata for $instanceId (exit=$exitCode)"
    }

    $result = Get-Content -Raw -Encoding utf8 $metaPath | ConvertFrom-Json
    Write-Host ("[{0}/{1}] done {2} status={3} attempts={4} patch={5}" -f ($index + 1), $total, $instanceId, $result.status, $result.attempt_count, [bool]$result.patch_path)
}

$results = Get-WrapperMetaResults -Root $OutputRoot -OrderedIds $instanceIds
Write-PredictionsFromResults -Results $results -Path $PredictionsPath
Write-SummaryFromResults -Results $results -Path (Join-Path $OutputRoot "summary.json")

[PSCustomObject]@{
    run_label = $RunLabel
    output_root = $OutputRoot
    predictions_path = $PredictionsPath
    summary_path = (Join-Path $OutputRoot "summary.json")
    total = @($results).Count
    prediction_count = @($results | Where-Object { Test-PredictionEmitted $_ }).Count
    prediction_emitted_count = @($results | Where-Object { Test-PredictionEmitted $_ }).Count
    patch_accepted_count = @($results | Where-Object { Test-PatchAccepted $_ }).Count
    wrapper_accepted_count = @($results | Where-Object { Test-PatchAccepted $_ }).Count
    prediction_emitted_instance_ids = @($results | Where-Object { Test-PredictionEmitted $_ } | Select-Object -ExpandProperty instance_id)
    patch_accepted_instance_ids = @($results | Where-Object { Test-PatchAccepted $_ } | Select-Object -ExpandProperty instance_id)
    wrapper_accepted_instance_ids = @($results | Where-Object { Test-PatchAccepted $_ } | Select-Object -ExpandProperty instance_id)
    missing_prediction_ids = @($results | Where-Object { -not (Test-PredictionEmitted $_) } | Select-Object -ExpandProperty instance_id)
} | ConvertTo-Json -Depth 6
