#Requires -RunAsAdministrator
<#
.SYNOPSIS
    Registers (or removes) the Task Scheduler job that runs Measure-DiskSpace.ps1
    every hour on the DB server.

.DESCRIPTION
    Creates \DigitalFactory\Disk Space - Hourly. It must run as the Windows user
    that runs Docker Desktop: that user can reach docker, and Docker's disk file
    is under that user's profile. You are asked for its password so the task runs
    whether or not the user is logged on.

    With -AsSystem it runs as SYSTEM, which cannot find Docker Desktop's disk
    file: pass -Drive then (the drive Docker's data is on).

.EXAMPLE
    .\Register-DiskSpaceTask.ps1

.EXAMPLE
    .\Register-DiskSpaceTask.ps1 -AsSystem -Drive D

.EXAMPLE
    .\Register-DiskSpaceTask.ps1 -Unregister
#>
param(
    [string]$ScriptPath = (Join-Path $PSScriptRoot 'Measure-DiskSpace.ps1'),
    [string]$Drive = '',
    [string]$TaskPath = '\DigitalFactory\',
    [string]$TaskName = 'Disk Space - Hourly',
    [switch]$AsSystem,
    [switch]$Unregister
)

$ErrorActionPreference = 'Stop'

if ($Unregister) {
    if (Get-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskPath $TaskPath -TaskName $TaskName -Confirm:$false
        Write-Host "Removed $TaskPath$TaskName"
    }
    return
}

if ($AsSystem -and -not $Drive) { throw 'With -AsSystem pass -Drive: SYSTEM cannot find Docker Desktop''s disk file.' }

$ScriptPath = (Resolve-Path $ScriptPath).Path
$arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$ScriptPath`""
if ($Drive) { $arguments += " -Drive $Drive" }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory (Split-Path $ScriptPath)

# Every hour, starting a minute from now, for as long as the machine runs.
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

$common = @{
    TaskPath    = $TaskPath
    TaskName    = $TaskName
    Action      = $action
    Trigger     = $trigger
    Settings    = $settings
    Description = 'Free space on the drive holding Docker data, for the storage page. Writes job_run measure-disk-space.'
    Force       = $true
}
if ($AsSystem) {
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    Register-ScheduledTask @common -Principal $principal | Out-Null
} else {
    $cred = Get-Credential -UserName "$env:USERDOMAIN\$env:USERNAME" `
        -Message 'Windows account that runs Docker Desktop'
    Register-ScheduledTask @common -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Highest | Out-Null
}

Write-Host "Registered $TaskPath$TaskName (every hour)"
Write-Host ''
Write-Host "Test now:  Start-ScheduledTask -TaskPath '$TaskPath' -TaskName '$TaskName'"
