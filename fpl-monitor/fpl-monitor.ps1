[CmdletBinding()]
param(
    [string]$ConfigPath,
    [switch]$Once,
    [switch]$DryRun,
    [switch]$TestNotification
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $PSScriptRoot 'config.json'
}

function Resolve-ConfigPath {
    param([string]$BaseDirectory, [string]$ConfiguredPath)

    if ([System.IO.Path]::IsPathRooted($ConfiguredPath)) {
        return $ConfiguredPath
    }
    return Join-Path $BaseDirectory $ConfiguredPath
}

function Write-MonitorLog {
    param(
        [string]$Message,
        [ValidateSet('INFO', 'WARN', 'ERROR')]
        [string]$Level = 'INFO'
    )

    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz'), $Level, $Message
    Add-Content -LiteralPath $script:LogPath -Value $line -Encoding UTF8
    if ($Once -or $DryRun) {
        Write-Host $line
    }
}

function Read-State {
    if (-not (Test-Path -LiteralPath $script:StatePath)) {
        return [pscustomobject]@{
            last_status = 'unknown'
            notified_for_cycle = $false
            last_checked_at = $null
            last_notification_at = $null
        }
    }

    try {
        return Get-Content -Raw -Encoding UTF8 -LiteralPath $script:StatePath | ConvertFrom-Json
    }
    catch {
        Write-MonitorLog -Level WARN -Message "状态文件无法读取，将使用新状态：$($_.Exception.Message)"
        return [pscustomobject]@{
            last_status = 'unknown'
            notified_for_cycle = $false
            last_checked_at = $null
            last_notification_at = $null
        }
    }
}

function Save-State {
    param([object]$State)

    $State | ConvertTo-Json -Depth 5 |
        Set-Content -LiteralPath $script:StatePath -Encoding UTF8
}

function Get-HttpStatusCode {
    param([System.Management.Automation.ErrorRecord]$ErrorRecord)

    try {
        return [int]$ErrorRecord.Exception.Response.StatusCode
    }
    catch {
        return $null
    }
}

function Test-FplAvailability {
    $result = [ordered]@{
        status = 'error'
        detail = ''
        homepage_http = $null
        api_http = $null
    }

    try {
        $homeResponse = Invoke-WebRequest `
            -Uri $script:Config.homepage_url `
            -UseBasicParsing `
            -TimeoutSec ([int]$script:Config.request_timeout_seconds) `
            -Headers @{ 'User-Agent' = 'FPL-Availability-Monitor/1.0' }

        $result.homepage_http = [int]$homeResponse.StatusCode
        $maintenanceText = $homeResponse.Content -match '(?i)Game\s+Updating|currently\s+being\s+updated'
        if ($maintenanceText) {
            $result.status = 'updating'
            $result.detail = '官网页面显示 Game Updating'
            return [pscustomobject]$result
        }
    }
    catch {
        $code = Get-HttpStatusCode -ErrorRecord $_
        $result.homepage_http = $code
        if ($code -eq 503) {
            $result.status = 'updating'
            $result.detail = '官网返回 HTTP 503'
        }
        else {
            $result.status = 'error'
            $result.detail = "官网请求失败：$($_.Exception.Message)"
        }
        return [pscustomobject]$result
    }

    try {
        $apiResponse = Invoke-WebRequest `
            -Uri $script:Config.api_url `
            -UseBasicParsing `
            -TimeoutSec ([int]$script:Config.request_timeout_seconds) `
            -Headers @{ 'User-Agent' = 'FPL-Availability-Monitor/1.0' }

        $result.api_http = [int]$apiResponse.StatusCode
        $apiData = $apiResponse.Content | ConvertFrom-Json
        $hasTeams = $null -ne $apiData.teams -and @($apiData.teams).Count -gt 0
        $hasPlayers = $null -ne $apiData.elements -and @($apiData.elements).Count -gt 0
        $hasEvents = $null -ne $apiData.events -and @($apiData.events).Count -gt 0

        if ($apiResponse.StatusCode -eq 200 -and $hasTeams -and $hasPlayers -and $hasEvents) {
            $result.status = 'available'
            $result.detail = '官网与 bootstrap-static 接口均已恢复'
        }
        else {
            $result.status = 'error'
            $result.detail = '接口响应存在，但 FPL 数据不完整'
        }
    }
    catch {
        $code = Get-HttpStatusCode -ErrorRecord $_
        $result.api_http = $code
        if ($code -eq 503) {
            $result.status = 'updating'
            $result.detail = 'FPL 接口返回 HTTP 503'
        }
        else {
            $result.status = 'error'
            $result.detail = "FPL 接口请求失败：$($_.Exception.Message)"
        }
    }

    return [pscustomobject]$result
}

function Get-SmtpCredential {
    $passwordPath = Resolve-ConfigPath -BaseDirectory $script:BaseDirectory `
        -ConfiguredPath $script:Config.smtp_password_file

    if ([string]::IsNullOrWhiteSpace([string]$script:Config.smtp_username)) {
        throw '尚未配置 Gmail 发件地址，请先运行 setup.ps1。'
    }
    if (-not (Test-Path -LiteralPath $passwordPath)) {
        throw '找不到加密的 Gmail 应用专用密码，请先运行 setup.ps1。'
    }

    $encryptedPassword = (Get-Content -Raw -Encoding UTF8 -LiteralPath $passwordPath).Trim()
    $securePassword = $encryptedPassword | ConvertTo-SecureString
    return [pscredential]::new([string]$script:Config.smtp_username, $securePassword)
}

function Send-CompletionEmail {
    param(
        [string]$DetectionTime,
        [switch]$IsTest
    )

    $subject = [string]$script:Config.email_subject
    $testNotice = ''
    if ($IsTest) {
        $subject = "[测试] $subject"
        $testNotice = "这是一封模拟推送测试邮件，并不代表 FPL 官网已经恢复。`r`n`r`n"
    }

    $body = @"
$testNotice
FPL 官网已更新完成，可以进入了：
https://fantasy.premierleague.com/

检测时间（本机时间）：$DetectionTime

此邮件由本地 FPL 监控程序自动发送。
"@

    if ($DryRun) {
        Write-MonitorLog -Message "DryRun：将发送邮件到 $($script:Config.recipient_email)，主题：$subject"
        return
    }

    $credential = Get-SmtpCredential
    $message = [System.Net.Mail.MailMessage]::new()
    $smtp = [System.Net.Mail.SmtpClient]::new(
        [string]$script:Config.smtp_server,
        [int]$script:Config.smtp_port
    )

    try {
        $message.From = [System.Net.Mail.MailAddress]::new($credential.UserName)
        [void]$message.To.Add([string]$script:Config.recipient_email)
        $message.Subject = $subject
        $message.SubjectEncoding = [System.Text.Encoding]::UTF8
        $message.Body = $body
        $message.BodyEncoding = [System.Text.Encoding]::UTF8
        $message.IsBodyHtml = $false

        $smtp.EnableSsl = $true
        $smtp.UseDefaultCredentials = $false
        $smtp.Credentials = $credential.GetNetworkCredential()
        $smtp.Timeout = 15000
        $smtp.Send($message)
    }
    finally {
        $message.Dispose()
        $smtp.Dispose()
    }
}

if (-not (Test-Path -LiteralPath $ConfigPath)) {
    throw "找不到配置文件：$ConfigPath"
}

$script:BaseDirectory = Split-Path -Parent (Resolve-Path -LiteralPath $ConfigPath)
$script:Config = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
$script:StatePath = Resolve-ConfigPath -BaseDirectory $script:BaseDirectory `
    -ConfiguredPath $script:Config.state_file
$script:LogPath = Resolve-ConfigPath -BaseDirectory $script:BaseDirectory `
    -ConfiguredPath $script:Config.log_file

if ($TestNotification) {
    $testTime = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz')
    Write-MonitorLog -Message "正在发送模拟恢复测试邮件到 $($script:Config.recipient_email)。"
    Send-CompletionEmail -DetectionTime $testTime -IsTest
    Write-MonitorLog -Message '模拟恢复测试邮件发送成功；真实监控状态未改变。'
    exit 0
}

if (-not $Once) {
    $createdNew = $false
    $script:InstanceMutex = [System.Threading.Mutex]::new(
        $true,
        'Local\FPLLocalMonitor-7D7C292B',
        [ref]$createdNew
    )
    if (-not $createdNew) {
        Write-MonitorLog -Level WARN -Message '已有一个监控实例正在运行，本次启动已退出。'
        exit 0
    }
}

$intervalSeconds = [Math]::Max(5, [int]$script:Config.interval_seconds)
Write-MonitorLog -Message "监控已启动，检查间隔 ${intervalSeconds} 秒。"

while ($true) {
    $state = Read-State
    $check = Test-FplAvailability
    $now = Get-Date
    $nowText = $now.ToString('yyyy-MM-dd HH:mm:ss zzz')
    $previousStatus = [string]$state.last_status
    $notifiedForCycle = [bool]$state.notified_for_cycle

    Write-MonitorLog -Message "状态=$($check.status)；$($check.detail)；首页=$($check.homepage_http)；接口=$($check.api_http)"

    if ($check.status -eq 'updating') {
        $notifiedForCycle = $false
    }
    elseif ($check.status -eq 'available' -and -not $notifiedForCycle) {
        try {
            Send-CompletionEmail -DetectionTime $nowText
            if ($DryRun) {
                Write-MonitorLog -Message 'DryRun：未写入通知状态。'
            }
            else {
                $notifiedForCycle = $true
                $state.last_notification_at = $nowText
                Write-MonitorLog -Message "更新完成提醒已发送到 $($script:Config.recipient_email)。"
            }
        }
        catch {
            Write-MonitorLog -Level ERROR -Message "邮件发送失败，下次检查将重试：$($_.Exception.Message)"
        }
    }

    $state.last_status = [string]$check.status
    $state.notified_for_cycle = $notifiedForCycle
    $state.last_checked_at = $nowText
    if (-not $DryRun) {
        Save-State -State $state
    }

    if ($Once) {
        break
    }
    Start-Sleep -Seconds $intervalSeconds
}






