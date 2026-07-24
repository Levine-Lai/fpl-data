[CmdletBinding()]
param(
    [string]$ConfigPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $PSScriptRoot 'config.json'
}

if (-not (Test-Path -LiteralPath $ConfigPath)) {
    throw "找不到配置文件：$ConfigPath"
}

$config = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json

$smtpUsername = Read-Host '请输入 Gmail 发件地址（例如 name@gmail.com）'
if ([string]::IsNullOrWhiteSpace($smtpUsername)) {
    throw 'Gmail 发件地址不能为空。'
}

$recipient = Read-Host "请输入收件地址（直接回车使用 $($config.recipient_email)）"
if (-not [string]::IsNullOrWhiteSpace($recipient)) {
    $config.recipient_email = $recipient.Trim()
}

Write-Host '请输入 Gmail 应用专用密码（输入内容不会显示）。'
$securePassword = Read-Host -AsSecureString
if ($securePassword.Length -eq 0) {
    throw '应用专用密码不能为空。'
}

$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
    $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    $normalizedPassword = $plainPassword -replace '\s', ''
    if ($normalizedPassword.Length -ne 16) {
        throw 'Gmail 应用专用密码去除空格后应为 16 个字符；请勿输入普通 Gmail 登录密码。'
    }
    $securePassword = ConvertTo-SecureString -String $normalizedPassword -AsPlainText -Force
}
finally {
    if ($passwordPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
    $plainPassword = $null
    $normalizedPassword = $null
}

$config.smtp_username = $smtpUsername.Trim()
$baseDirectory = Split-Path -Parent (Resolve-Path -LiteralPath $ConfigPath)
$passwordPath = if ([System.IO.Path]::IsPathRooted([string]$config.smtp_password_file)) {
    [string]$config.smtp_password_file
}
else {
    Join-Path $baseDirectory ([string]$config.smtp_password_file)
}

$securePassword | ConvertFrom-SecureString |
    Set-Content -LiteralPath $passwordPath -Encoding UTF8
$config | ConvertTo-Json -Depth 5 |
    Set-Content -LiteralPath $ConfigPath -Encoding UTF8

Write-Host ''
Write-Host '配置完成。密码已使用 Windows DPAPI 加密，仅当前 Windows 用户可解密。'
Write-Host "收件地址：$($config.recipient_email)"
Write-Host ''
Write-Host '建议先运行：'
Write-Host "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$PSScriptRoot\fpl-monitor.ps1`" -Once -DryRun"
Write-Host ''
Write-Host '然后运行 install-task.ps1 安装后台任务。'




