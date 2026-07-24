# FPL 本地秒级监控

这是一个不依赖 Codex 定时任务的 Windows 本地监控程序。程序启动后每 10 秒检查：

- `https://fantasy.premierleague.com/`
- `https://fantasy.premierleague.com/api/bootstrap-static/`

只有官网不再显示维护页面，并且核心接口返回完整 FPL 数据时，才会发送邮件到
`2497929547@qq.com`。同一轮恢复只提醒一次；以后再次检测到维护状态，会自动开始新一轮监控。

## 使用前准备

1. 手机安装 QQ 邮箱 App，并允许系统通知。
2. Gmail 账号开启两步验证。
3. 在 Google 账号中生成“应用专用密码”。这不是 Gmail 登录密码。
4. 不要把应用专用密码发送到聊天或写进代码。

## 配置

在 PowerShell 中运行：

```powershell
Set-Location -LiteralPath 'D:\l\78\fpl\fpl-monitor'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\setup.ps1'
```

按提示输入 Gmail 发件地址、收件地址和应用专用密码。密码会通过 Windows DPAPI
加密到 `smtp-password.dpapi`，只能由当前 Windows 用户在这台电脑上解密。

## 测试检测逻辑

以下命令只检查一次，不会发送邮件：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\fpl-monitor.ps1' -Once -DryRun
```

日志中应显示 `updating`、`available` 或 `error`：

- `updating`：官网正在维护。
- `available`：官网与核心接口均正常。
- `error`：网络错误、限流或响应异常，不会误报恢复。

## 安装并启动后台任务

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\install-task.ps1'
```

Windows 登录后，监控会在后台启动一次，脚本内部每 10 秒检查。程序优先使用任务计划
程序；如果当前账户无权注册任务，则自动改用不需要管理员权限的用户启动项。日志位于
`fpl-monitor.log`。

查看任务计划程序模式：

```powershell
Get-ScheduledTask -TaskName 'FPL Local Monitor'
```

如果使用了启动项模式，可在任务管理器中看到隐藏运行的 `powershell.exe`，并在以下目录
看到 `FPL Local Monitor.lnk`：

```powershell
[Environment]::GetFolderPath('Startup')
```

## 停止并删除后台任务

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\uninstall-task.ps1'
```

这只删除 Windows 任务，不删除脚本、日志、状态或加密密码文件。

## 修改检查间隔

编辑 `config.json` 中的：

```json
"interval_seconds": 10
```

程序最低允许 5 秒。修改后重启 Windows 任务：

```powershell
Stop-ScheduledTask -TaskName 'FPL Local Monitor'
Start-ScheduledTask -TaskName 'FPL Local Monitor'
```

## 重要说明

- “不依赖 Codex”表示程序可独立在本机后台运行；访问官网和发送邮件仍需要网络。
- 默认是登录后运行。电脑关机、休眠或用户未登录期间无法检查。
- 10 秒检查一次可能遇到 FPL 限流；遇到 `403`、`429`、超时或异常响应时程序只记录错误，不会误报。
- 如果 Gmail 拒绝 SMTP 登录，请确认使用的是应用专用密码，并且账号已启用两步验证。
