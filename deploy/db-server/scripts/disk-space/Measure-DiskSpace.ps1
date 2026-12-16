<#
.SYNOPSIS
    Measures the free space on the Windows drive that holds Docker's data, and
    records it for the app's storage page (dashboard/tests, tab=storage).

.DESCRIPTION
    MinIO cannot report this itself. Under Docker Desktop it runs inside a WSL2
    virtual machine whose disk is one growing file (docker_data.vhdx) on a Windows
    drive. Asked for free space, MinIO sees the virtual disk's ceiling (about
    1 TB), not the drive the file sits on. When that drive fills up, MinIO and
    PostgreSQL both stop writing while MinIO still reports hundreds of GB free.

    So this script runs on the DB server itself, outside Docker:
      1. finds Docker's virtual disk file (or -Drive, if given),
      2. reads the size and free space of the drive it is on,
      3. writes one row to the app database's job_run table, job name
         'measure-disk-space', with the numbers in its detail JSON.
    The app reads the newest successful row. A failure is recorded as a failed
    row with its error text, so the health tile shows why.

    Register it to run every hour with Register-DiskSpaceTask.ps1.

.EXAMPLE
    .\Measure-DiskSpace.ps1

.EXAMPLE
    .\Measure-DiskSpace.ps1 -Drive D      # measure D: instead of auto-detecting
#>
param(
    # The drive letter to measure. Empty = the drive holding Docker's data.
    [string]$Drive = '',
    [string]$PostgresContainer = 'postgres',
    # Empty = POSTGRES_DB / POSTGRES_USER of the postgres container.
    [string]$Database = '',
    [string]$DbUser = '',
    [string]$DockerExe = 'docker'
)

# NOT "Stop": docker and psql write to stderr, and Windows PowerShell 5.1 turns a
# native command's stderr into a terminating error. Exit codes are checked instead.
$ErrorActionPreference = 'Continue'
$JobName = 'measure-disk-space'
$started = (Get-Date).ToUniversalTime()

function Invoke-Docker {
    $out = & $DockerExe @args
    if ($LASTEXITCODE -ne 0) { throw "docker $($args -join ' ') failed (exit code $LASTEXITCODE)" }
    $out
}

# Docker Desktop's virtual disk: the default places first, then a custom
# "disk image location" from Docker Desktop's settings.
function Find-DockerDisk {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Docker\wsl\disk\docker_data.vhdx'),
        (Join-Path $env:LOCALAPPDATA 'Docker\wsl\data\ext4.vhdx')
    )
    foreach ($name in 'settings-store.json', 'settings.json') {
        $path = Join-Path $env:APPDATA "Docker\$name"
        if (-not (Test-Path $path)) { continue }
        try {
            $settings = Get-Content $path -Raw | ConvertFrom-Json
            foreach ($p in $settings.PSObject.Properties) {
                if ($p.Name -match '^(customWslDistroDir|dataFolder|diskImageLocation)$' -and $p.Value) {
                    $found = Get-ChildItem -Path $p.Value -Recurse -Filter '*.vhdx' -ErrorAction SilentlyContinue |
                        Sort-Object Length -Descending | Select-Object -First 1
                    if ($found) { $candidates = @($found.FullName) + $candidates }
                }
            }
        } catch { }
    }
    foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return Get-Item $c } }
    return $null
}

# Single quotes doubled: the value goes inside a SQL string literal.
function Sql([string]$s) { "'" + $s.Replace("'", "''") + "'" }

# The SQL is piped to psql on stdin, never passed as an argument: PowerShell 5.1
# mangles double quotes in native arguments, and the JSON is full of them.
function Write-JobRun([string]$Status, [string]$DetailJson, [string]$ErrorText) {
    $detail = if ($DetailJson) { (Sql $DetailJson) + '::jsonb' } else { 'NULL' }
    $err = if ($ErrorText) { Sql $ErrorText } else { 'NULL' }
    $sql = "INSERT INTO job_run (job_name, started_at, finished_at, status, detail, error_text, host) " +
        "VALUES ($(Sql $JobName), $(Sql $started.ToString('o')), now(), $(Sql $Status), $detail, $err, $(Sql $env:COMPUTERNAME));"
    $OutputEncoding = New-Object System.Text.UTF8Encoding $false
    $out = $sql | & $DockerExe exec -i $PostgresContainer psql -U $script:DbUser -d $script:Database -v ON_ERROR_STOP=1 -q 2>&1
    if ($LASTEXITCODE -ne 0) { throw "psql failed (exit code $LASTEXITCODE): $out" }
}

try {
    if (-not $DbUser) { $script:DbUser = (Invoke-Docker exec $PostgresContainer printenv POSTGRES_USER | Select-Object -First 1).Trim() }
    if (-not $Database) { $script:Database = (Invoke-Docker exec $PostgresContainer printenv POSTGRES_DB | Select-Object -First 1).Trim() }
} catch {
    Write-Host "Cannot reach the '$PostgresContainer' container: $_"
    exit 2
}

try {
    $disk = Find-DockerDisk
    $letter = $Drive.TrimEnd(':', '\')
    if (-not $letter) {
        if (-not $disk) {
            throw "Docker's disk file (docker_data.vhdx) was not found under $env:LOCALAPPDATA\Docker. " +
                "Run this as the Windows user that runs Docker Desktop, or pass -Drive."
        }
        $letter = $disk.FullName.Substring(0, 1)
    }
    $info = New-Object System.IO.DriveInfo ($letter + ':')
    if (-not $info.IsReady) { throw "Drive ${letter}: is not ready." }

    $detail = [ordered]@{
        measuredAt      = (Get-Date).ToUniversalTime().ToString('o')
        drive           = "${letter}:"
        totalBytes      = [int64]$info.TotalSize
        freeBytes       = [int64]$info.AvailableFreeSpace
        dockerDiskBytes = if ($disk) { [int64]$disk.Length } else { $null }
        dockerDiskPath  = if ($disk) { $disk.FullName } else { $null }
    }
    $json = $detail | ConvertTo-Json -Compress
    Write-JobRun 'ok' $json $null

    $gb = { param($b) '{0:N1} GB' -f ($b / 1GB) }
    Write-Host ("{0} {1} free of {2}" -f $detail.drive, (& $gb $detail.freeBytes), (& $gb $detail.totalBytes))
    if ($disk) { Write-Host ("Docker's disk file: {0} ({1})" -f $disk.FullName, (& $gb $disk.Length)) }
    exit 0
} catch {
    $message = "$_"
    Write-Host "Measurement failed: $message"
    try { Write-JobRun 'failed' $null $message } catch { Write-Host "Could not record the failure: $_" }
    exit 1
}
