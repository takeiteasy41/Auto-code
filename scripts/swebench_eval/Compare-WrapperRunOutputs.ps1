param(
    [Parameter(Mandatory = $true)]
    [string]$BaseOutputRoot,
    [Parameter(Mandatory = $true)]
    [string]$CompareOutputRoot,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$InstanceIds = @()
)

$ErrorActionPreference = "Stop"

function Get-MetaMap {
    param(
        [string]$Root
    )

    $map = @{}
    Get-ChildItem -Path $Root -Recurse -Filter meta.json -File | ForEach-Object {
        $payload = Get-Content -Raw -Encoding utf8 $_.FullName | ConvertFrom-Json
        $map[[string]$payload.instance_id] = $payload
    }
    return $map
}

$baseMap = Get-MetaMap -Root $BaseOutputRoot
$compareMap = Get-MetaMap -Root $CompareOutputRoot

$allIds = if ($InstanceIds.Count -gt 0) {
    @($InstanceIds)
} else {
    @($baseMap.Keys + $compareMap.Keys | Sort-Object -Unique)
}

$rows = foreach ($instanceId in $allIds) {
    $base = if ($baseMap.ContainsKey($instanceId)) { $baseMap[$instanceId] } else { $null }
    $compare = if ($compareMap.ContainsKey($instanceId)) { $compareMap[$instanceId] } else { $null }
    $basePatch = $false
    $comparePatch = $false
    if ($base) { $basePatch = [bool]$base.patch_path }
    if ($compare) { $comparePatch = [bool]$compare.patch_path }

    $changeClass = "unchanged"
    if ($basePatch -and -not $comparePatch) {
        $changeClass = "regressed_to_missing_prediction"
    } elseif (-not $basePatch -and $comparePatch) {
        $changeClass = "recovered_prediction"
    } elseif ($basePatch -ne $comparePatch) {
        $changeClass = "prediction_changed"
    } elseif ($base -and $compare -and ($base.status -ne $compare.status)) {
        $changeClass = "status_changed"
    }

    [PSCustomObject]@{
        instance_id = $instanceId
        change_class = $changeClass
        base_status = if ($base) { $base.status } else { $null }
        base_patch_present = $basePatch
        base_attempt_count = if ($base) { $base.attempt_count } else { $null }
        compare_status = if ($compare) { $compare.status } else { $null }
        compare_patch_present = $comparePatch
        compare_attempt_count = if ($compare) { $compare.attempt_count } else { $null }
        compare_retry_reason = if ($compare) { $compare.retry_reason } else { $null }
    }
}

$rows | ConvertTo-Json -Depth 6
