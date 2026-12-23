#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Install', 'Status', 'Remove')]
    [string] $Action = 'Status',
    [string] $Python,
    [string] $Data
)

$ErrorActionPreference = 'Stop'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$taskName = 'FidesOrigin-Intelligence-Local'
$description = "FidesOrigin offline intelligence sync v1 ($($identity.User.Value))"
$runner = Join-Path $PSScriptRoot 'run.py'

function Get-LocalIntelligenceTask {
    try {
        $task = Get-ScheduledTask -TaskPath '\' -TaskName $taskName -ErrorAction Stop
    } catch {
        if ($_.FullyQualifiedErrorId -like 'CmdletizationQuery_NotFound*,Get-ScheduledTask') {
            return $null
        }
        throw
    }
    # A path match alone cannot establish ownership of a pre-existing task.
    $arguments = '^-B "' + [regex]::Escape($runner) + '" sync --data "[^"]+"$'
    if ($task.TaskPath -ne '\' -or $task.TaskName -ne $taskName -or
        $task.Description -cne $description -or @($task.Actions).Count -ne 1 -or
        $task.Actions[0].WorkingDirectory -ne $PSScriptRoot -or
        $task.Actions[0].Arguments -notmatch $arguments -or
        (Split-Path -Leaf $task.Actions[0].Execute) -ne 'pythonw.exe') {
        throw "Refusing to manage an unrelated task named $taskName."
    }
    $owner = $task.Principal.UserId
    if ($owner -ne $identity.User.Value -and $owner -ne $identity.Name) {
        $sid = [System.Security.Principal.NTAccount]::new($owner).Translate(
            [System.Security.Principal.SecurityIdentifier])
        if ($sid.Value -ne $identity.User.Value) {
            throw "Task $taskName belongs to a different user."
        }
    }
    return $task
}

$existing = Get-LocalIntelligenceTask
if ($Action -eq 'Remove' -and $existing) {
    Unregister-ScheduledTask -InputObject $existing -Confirm:$false
    $existing = $null
}

if ($Action -eq 'Install') {
    if (-not $Python -or -not $Data) {
        throw 'Install requires -Python <python.exe> and -Data <existing directory>.'
    }
    $pythonFile = Get-Item -LiteralPath $Python
    $directory = Get-Item -LiteralPath $Data
    $pythonw = Join-Path $pythonFile.DirectoryName 'pythonw.exe'
    if ($pythonFile.Name -notin @('python.exe', 'pythonw.exe') -or
        -not (Test-Path -LiteralPath $pythonw -PathType Leaf) -or
        -not (Test-Path -LiteralPath $runner -PathType Leaf) -or
        -not $directory.PSIsContainer -or $directory.PSProvider.Name -ne 'FileSystem' -or
        -not $directory.Parent -or ($runner + $pythonw + $directory.FullName) -match '[%"\r\n]') {
        throw 'Expected a local Python installation with pythonw.exe, run.py and a dedicated data directory.'
    }
    $arguments = '-B "{0}" sync --data "{1}"' -f $runner, $directory.FullName.TrimEnd('\')
    $command = New-ScheduledTaskAction -Execute $pythonw -Argument $arguments -WorkingDirectory $PSScriptRoot
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
    # Omitting RepetitionDuration keeps this timer active indefinitely.
    $timer = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(30) `
        -RepetitionInterval (New-TimeSpan -Minutes 30)
    $login = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
    $settings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 8 `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 22)
    $registration = @{
        TaskPath = '\'
        TaskName = $taskName
        Description = $description
        Action = $command
        Principal = $principal
        Trigger = @($timer, $login)
        Settings = $settings
    }
    # Never force the first registration over an unexpected name collision.
    Register-ScheduledTask @registration -Force:([bool]$existing) | Out-Null
    $existing = Get-LocalIntelligenceTask
    if (-not $existing) { throw 'The registered task could not be read back.' }
}

if (-not $existing) {
    [pscustomobject]@{ TaskName = $taskName; Installed = $false }
    return
}
$info = Get-ScheduledTaskInfo -InputObject $existing
[pscustomobject]@{
    TaskName = $taskName
    Installed = $true
    State = $existing.State
    User = $existing.Principal.UserId
    LogonType = $existing.Principal.LogonType
    RunLevel = $existing.Principal.RunLevel
    Execute = $existing.Actions[0].Execute
    Arguments = $existing.Actions[0].Arguments
    WorkingDirectory = $existing.Actions[0].WorkingDirectory
    Interval = $existing.Triggers.Repetition.Interval
    TimeLimit = $existing.Settings.ExecutionTimeLimit
    NextRunTime = $info.NextRunTime
    LastRunTime = $info.LastRunTime
    LastTaskResult = $info.LastTaskResult
    NumberOfMissedRuns = $info.NumberOfMissedRuns
}
