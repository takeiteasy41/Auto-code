Set-StrictMode -Version Latest

$script:SwebenchRepoRoot = [System.IO.Path]::GetFullPath(
    (Join-Path $PSScriptRoot "..\..")
)

function Get-SwebenchRepoRoot {
    return $script:SwebenchRepoRoot
}

function Resolve-SwebenchPath {
    param(
        [Parameter(Mandatory = $true)]
        [string]$PathText
    )

    return [System.IO.Path]::GetFullPath($PathText)
}

function Assert-UnderRoot {
    param(
        [Parameter(Mandatory = $true)]
        [string]$PathText,
        [Parameter(Mandatory = $true)]
        [string]$RootText
    )

    $fullPath = Resolve-SwebenchPath $PathText
    $fullRoot = Resolve-SwebenchPath $RootText
    if (-not $fullPath.StartsWith($fullRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to operate outside root.`nPath: $fullPath`nRoot: $fullRoot"
    }
}

function Remove-PathSafe {
    param(
        [Parameter(Mandatory = $true)]
        [string]$TargetPath,
        [Parameter(Mandatory = $true)]
        [string]$RootText
    )

    if (-not (Test-Path $TargetPath)) {
        return
    }

    Assert-UnderRoot -PathText $TargetPath -RootText $RootText
    Remove-Item -Recurse -Force -LiteralPath $TargetPath
}

function New-Utf8NoBomEncoding {
    return New-Object System.Text.UTF8Encoding($false)
}

function Write-Utf8NoBomFile {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path,
        [Parameter(Mandatory = $true)]
        [AllowEmptyString()]
        [string]$Content
    )

    $directory = Split-Path -Parent $Path
    if ($directory) {
        New-Item -ItemType Directory -Force $directory | Out-Null
    }

    [System.IO.File]::WriteAllText(
        (Resolve-SwebenchPath $Path),
        $Content,
        (New-Utf8NoBomEncoding)
    )
}

function Set-SwebenchProxyEnvironment {
    param(
        [string]$ProxyUrl = ""
    )

    if ([string]::IsNullOrWhiteSpace($ProxyUrl)) {
        return
    }

    $env:HTTP_PROXY = $ProxyUrl
    $env:HTTPS_PROXY = $ProxyUrl
    $env:ALL_PROXY = $ProxyUrl
    $env:http_proxy = $ProxyUrl
    $env:https_proxy = $ProxyUrl
    $env:all_proxy = $ProxyUrl
    $env:NO_PROXY = "localhost,127.0.0.1"
    $env:GIT_HTTP_PROXY = $ProxyUrl
    $env:GIT_HTTPS_PROXY = $ProxyUrl
    $env:PYTHONIOENCODING = "utf-8"
}

function Import-LocalEnvFile {
    param(
        [Parameter(Mandatory = $true)]
        [string]$EnvFile
    )

    if (-not (Test-Path $EnvFile)) {
        throw "Env file not found: $EnvFile"
    }

    Get-Content $EnvFile | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) {
            return
        }

        if ($line -match "^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$") {
            $name = $matches[1]
            $value = $matches[2].Trim()
            if (
                ($value.StartsWith('"') -and $value.EndsWith('"')) -or
                ($value.StartsWith("'") -and $value.EndsWith("'"))
            ) {
                $value = $value.Substring(1, $value.Length - 2)
            }

            Set-Item -Path ("Env:" + $name) -Value $value
        }
    }
}

function Ensure-RequiredEnvironment {
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Names
    )

    $missing = @(
        $Names | Where-Object {
            -not [Environment]::GetEnvironmentVariable($_, "Process")
        }
    )

    if ($missing.Count -gt 0) {
        throw "Missing required environment variables: $($missing -join ', ')"
    }
}

function Load-JsonLines {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )

    if (-not (Test-Path $Path)) {
        throw "JSONL file not found: $Path"
    }

    return @(
        Get-Content -Encoding utf8 $Path |
            ForEach-Object { $_.Trim() } |
            Where-Object { $_ } |
            ForEach-Object { $_ | ConvertFrom-Json }
    )
}

function Get-InstanceIdList {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )

    if (-not (Test-Path $Path)) {
        throw "Instance ID file not found: $Path"
    }

    $items = @(
        Get-Content -Encoding utf8 $Path |
            ForEach-Object { $_.Trim() } |
            Where-Object { $_ }
    )

    return ,$items
}

function Convert-WindowsPathToLinux {
    param(
        [Parameter(Mandatory = $true)]
        [string]$PathText
    )

    $fullPath = Resolve-SwebenchPath $PathText
    if ($fullPath -notmatch "^(?<drive>[A-Za-z]):\\(?<rest>.*)$") {
        throw "Unsupported Windows path for WSL conversion: $PathText"
    }

    $drive = $matches["drive"].ToLowerInvariant()
    $rest = $matches["rest"] -replace "\\", "/"
    if ([string]::IsNullOrEmpty($rest)) {
        return "/mnt/$drive"
    }

    return "/mnt/$drive/$rest"
}

function Normalize-PromptProfile {
    param(
        [AllowEmptyString()]
        [string]$PromptProfile
    )

    $text = [string]$PromptProfile
    if ([string]::IsNullOrWhiteSpace($text)) {
        return ""
    }

    switch ($text.Trim().ToLowerInvariant()) {
        "default" { return "default" }
        "richer_hints" { return "richer_hints" }
        default { return "default" }
    }
}
