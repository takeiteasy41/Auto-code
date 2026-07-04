param(
    [Parameter(Mandatory = $true)]
    [string]$EvalRoot,
    [string]$SourceWrapperManifestPath = "",
    [string]$DestinationRoot = "",
    [string]$SummaryPath = "",
    [switch]$DryRun
)

. (Join-Path $PSScriptRoot "SwebenchEvalCommon.ps1")

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($SourceWrapperManifestPath)) {
    $SourceWrapperManifestPath = Join-Path $EvalRoot "manifests\lite25-wrapper-manifest.jsonl"
}
if ([string]::IsNullOrWhiteSpace($DestinationRoot)) {
    $DestinationRoot = Join-Path $EvalRoot "workspaces\prepared-workspaces"
}
if ([string]::IsNullOrWhiteSpace($SummaryPath)) {
    $SummaryPath = Join-Path $EvalRoot "manifests\workspace-prep-summary.json"
}

$manifestRecords = Load-JsonLines -Path $SourceWrapperManifestPath
$destinationParent = Split-Path -Parent $DestinationRoot

if ($DryRun) {
    [PSCustomObject]@{
        action = "dry-run"
        source_manifest = $SourceWrapperManifestPath
        destination_root = $DestinationRoot
        summary_path = $SummaryPath
        instance_count = $manifestRecords.Count
    } | ConvertTo-Json -Depth 4
    exit 0
}

Remove-PathSafe -TargetPath $DestinationRoot -RootText $destinationParent
New-Item -ItemType Directory -Force $DestinationRoot | Out-Null

$summaryItems = New-Object System.Collections.Generic.List[object]

foreach ($record in $manifestRecords) {
    $instanceId = [string]$record.instance_id
    $sourcePath = [string]$record.repo_path
    $destinationPath = Join-Path $DestinationRoot $instanceId

    if (-not (Test-Path $sourcePath)) {
        throw "Missing source workspace: $sourcePath"
    }

    Write-Host ("[rebuild] {0}" -f $instanceId)
    & git clone --quiet --no-local $sourcePath $destinationPath | Out-Null
    & git -C $destinationPath reset --hard HEAD | Out-Null
    & git -C $destinationPath clean -fdxq | Out-Null

    $headCommit = [string]((& git -C $destinationPath rev-parse HEAD | Out-String).Trim())
    $statusText = [string]((& git -C $destinationPath status --short | Out-String).Trim())
    if ($statusText) {
        throw "Workspace not clean after rebuild for $instanceId`n$statusText"
    }

    $summaryItems.Add([PSCustomObject]@{
        instance_id = $instanceId
        source_repo_path = $sourcePath
        dest_workspace = $destinationPath
        head_commit = $headCommit
        source_materialize_method = "baseline_clone"
    }) | Out-Null
}

$summary = [PSCustomObject]@{
    generated_at = (Get-Date).ToString("s")
    workspace_root = $DestinationRoot
    instance_count = $summaryItems.Count
    instances = $summaryItems
}

Write-Utf8NoBomFile -Path $SummaryPath -Content ($summary | ConvertTo-Json -Depth 8)
$summary | ConvertTo-Json -Depth 6
