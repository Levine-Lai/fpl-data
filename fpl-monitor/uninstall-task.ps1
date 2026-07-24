[CmdletBinding()]
param(
    [string]$TaskName = 'FPL Local Monitor'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$removed = $false
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($null -ne $task) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    $removed = $true
}

$startupDirectory = [Environment]::GetFolderPath('Startup')
$shortcutPath = Join-Path $startupDirectory "$TaskName.lnk"
if (Test-Path -LiteralPath $shortcutPath) {
    Remove-Item -LiteralPath $shortcutPath -Force
    $removed = $true
}

Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
    Where-Object { $_.CommandLine -like '*fpl-monitor.ps1*' } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }

if ($removed) {
    Write-Host "已删除并停止：$TaskName"
}
else {
    Write-Host "未找到任务或启动项：$TaskName"
}



