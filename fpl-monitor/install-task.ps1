[CmdletBinding()]
param(
    [string]$TaskName = 'FPL Local Monitor'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$monitorPath = Join-Path $PSScriptRoot 'fpl-monitor.ps1'
$configPath = Join-Path $PSScriptRoot 'config.json'

if (-not (Test-Path -LiteralPath $monitorPath)) {
    throw "找不到监控脚本：$monitorPath"
}
if (-not (Test-Path -LiteralPath $configPath)) {
    throw "找不到配置文件：$configPath"
}

$argument = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$monitorPath`" -ConfigPath `"$configPath`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal `
    -UserId $env:USERNAME `
    -LogonType Interactive `
    -RunLevel Limited

$installedMode = 'scheduled-task'
try {
    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $action `
        -Trigger $trigger `
        -Settings $settings `
        -Principal $principal `
        -Description '每 10 秒检查 FPL 官网，恢复后发送邮件提醒。' `
        -Force | Out-Null

    Start-ScheduledTask -TaskName $TaskName
}
catch [Microsoft.Management.Infrastructure.CimException] {
    if ($_.Exception.Message -notmatch 'Access is denied|拒绝访问') {
        throw
    }

    $installedMode = 'startup-shortcut'
    $startupDirectory = [Environment]::GetFolderPath('Startup')
    $shortcutPath = Join-Path $startupDirectory "$TaskName.lnk"
    $powershellPath = Join-Path $PSHOME 'powershell.exe'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $powershellPath
    $shortcut.Arguments = $argument
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'FPL 官网秒级监控'
    $shortcut.Save()

    Start-Process `
        -FilePath $powershellPath `
        -ArgumentList $argument `
        -WorkingDirectory $PSScriptRoot `
        -WindowStyle Hidden
}

Write-Host "监控已安装并启动：$TaskName（$installedMode）"
Write-Host "日志：$(Join-Path $PSScriptRoot 'fpl-monitor.log')"



