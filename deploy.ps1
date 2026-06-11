# ============================================
# 股票扫描器 — Windows 一键部署脚本
# 功能：安装依赖 → 构建 → 注册 Windows 服务 → 启动
#
# 使用方式（以管理员身份运行 PowerShell）：
#   .\deploy.ps1
#
# 部署后服务以 Windows 服务方式运行，
# 关闭所有窗口不会停止，系统重启后自动拉起。
# ============================================

param(
    [int]$Port = 80
)

$ErrorActionPreference = "Stop"
$ProjectDir = $PSScriptRoot

Write-Host ""
Write-Host "  ╔══════════════════════════════════════════╗" -ForegroundColor Cyan
Write-Host "  ║   股票扫描器 — Windows 一键部署         ║" -ForegroundColor Cyan
Write-Host "  ╚══════════════════════════════════════════╝" -ForegroundColor Cyan
Write-Host ""

# ---- 检查管理员权限 ----
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole] "Administrator")
if (-not $isAdmin) {
    Write-Host "[ERROR] 请以管理员身份运行 PowerShell！" -ForegroundColor Red
    Write-Host "  右键 PowerShell → 以管理员身份运行" -ForegroundColor Yellow
    exit 1
}

# ---- Step 1: 检查 Node.js ----
Write-Host "[STEP] 1/6: 检查 Node.js..." -ForegroundColor Blue
try {
    $nodeVersion = & node -v 2>&1
    Write-Host "[INFO]  Node: $nodeVersion" -ForegroundColor Green
} catch {
    Write-Host "[ERROR] Node.js 未安装！" -ForegroundColor Red
    Write-Host "  请去 https://nodejs.org/ 下载 LTS 22.x 安装包" -ForegroundColor Yellow
    exit 1
}

# ---- Step 2: 安装依赖 ----
Write-Host "[STEP] 2/6: 安装 Node.js 依赖..." -ForegroundColor Blue
Set-Location $ProjectDir
npm install 2>&1 | Select-Object -Last 3
Write-Host "[INFO]  依赖安装完成" -ForegroundColor Green

# ---- Step 3: 构建前端 ----
Write-Host "[STEP] 3/6: 构建前端产物..." -ForegroundColor Blue
if (Test-Path "$ProjectDir\dist") {
    Write-Host "[WARN]  dist 目录已存在，跳过构建" -ForegroundColor Yellow
} else {
    npm run build 2>&1 | Select-Object -Last 5
    Write-Host "[INFO]  前端构建完成" -ForegroundColor Green
}

# ---- Step 4: 确保数据目录 ----
Write-Host "[STEP] 4/6: 准备数据目录..." -ForegroundColor Blue
$dataDir = "$ProjectDir\server\data"
if (-not (Test-Path $dataDir)) {
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
}
$tradesFile = "$dataDir\trades.json"
if (-not (Test-Path $tradesFile)) {
    "[]" | Set-Content -Path $tradesFile -Encoding UTF8
}
Write-Host "[INFO]  数据目录就绪: $dataDir" -ForegroundColor Green

# ---- Step 5: 检查/安装 NSSM ----
Write-Host "[STEP] 5/6: 检查 NSSM..." -ForegroundColor Blue
$nssmPath = Get-Command nssm -ErrorAction SilentlyContinue
if (-not $nssmPath) {
    Write-Host "[WARN]  NSSM 未安装，正在通过 winget 安装..." -ForegroundColor Yellow
    try {
        winget install nssm --accept-package-agreements --accept-source-agreements 2>&1 | Out-Null
        Write-Host "[INFO]  NSSM 安装完成" -ForegroundColor Green
    } catch {
        Write-Host "[ERROR] winget 安装失败，请手动下载 NSSM：" -ForegroundColor Red
        Write-Host "  https://nssm.cc/download" -ForegroundColor Yellow
        Write-Host "  下载后把 nssm.exe 放到 C:\Windows\System32\" -ForegroundColor Yellow
        exit 1
    }
} else {
    Write-Host "[INFO]  NSSM 已安装: $nssmPath" -ForegroundColor Green
}

# ---- Step 6: 注册并启动 Windows 服务 ----
Write-Host "[STEP] 6/6: 注册 Windows 服务..." -ForegroundColor Blue

# 先停止旧服务（如果存在）
$svc = Get-Service -Name "StockScanner" -ErrorAction SilentlyContinue
if ($svc) {
    Write-Host "[WARN]  检测到旧服务，正在停止并删除..." -ForegroundColor Yellow
    Stop-Service "StockScanner" -Force -ErrorAction SilentlyContinue
    & nssm remove StockScanner confirm 2>&1 | Out-Null
    Start-Sleep -Seconds 1
}

# 获取 Node.js 路径
$nodePath = (Get-Command node).Source
$serverScript = "$ProjectDir\server\server-windows.mjs"

Write-Host "[INFO]  Node: $nodePath" -ForegroundColor Gray
Write-Host "[INFO]  脚本: $serverScript" -ForegroundColor Gray

# 注册服务
& nssm install StockScanner $nodePath $serverScript
& nssm set StockScanner AppDirectory $ProjectDir
& nssm set StockScanner DisplayName "Stock Scanner Service"
& nssm set StockScanner Description "股票策略扫描器后端服务"
& nssm set StockScanner Start SERVICE_AUTO_START
& nssm set StockScanner AppRestartDelay 3000
& nssm set StockScanner AppStdout "$ProjectDir\logs\server.log"
& nssm set StockScanner AppStderr "$ProjectDir\logs\server-error.log"

# 创建日志目录
$logDir = "$ProjectDir\logs"
if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

Write-Host "[INFO]  Windows 服务注册完成" -ForegroundColor Green

# 设置端口环境变量
if ($Port -ne 80) {
    & nssm set StockScanner AppEnvironmentExtra "PORT=$Port"
}

# 启动服务
Write-Host "[INFO]  正在启动服务..." -ForegroundColor Green
Start-Service "StockScanner" -ErrorAction Stop

# 等待服务就绪
Start-Sleep -Seconds 2
$svcStatus = (Get-Service "StockScanner").Status
if ($svcStatus -eq "Running") {
    Write-Host "[INFO]  服务已启动" -ForegroundColor Green
} else {
    Write-Host "[ERROR] 服务启动失败，状态: $svcStatus" -ForegroundColor Red
    Write-Host "  查看日志: Get-Content $logDir\server-error.log -Tail 20" -ForegroundColor Yellow
    exit 1
}

# ---- 防火墙 ----
Write-Host "[INFO]  配置防火墙..." -ForegroundColor Green
try {
    $fwRule = Get-NetFirewallRule -DisplayName "Stock Scanner HTTP" -ErrorAction SilentlyContinue
    if (-not $fwRule) {
        New-NetFirewallRule -DisplayName "Stock Scanner HTTP" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
        Write-Host "[INFO]  防火墙规则已添加（端口 $Port）" -ForegroundColor Green
    }
} catch {
    Write-Host "[WARN]  防火墙配置失败（可能不影响使用）" -ForegroundColor Yellow
}

# ---- 完成 ----
$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch "Loopback" -and $_.PrefixOrigin -ne "WellKnown" } | Select-Object -First 1).IPAddress
if (-not $ip) { $ip = "localhost" }

Write-Host ""
Write-Host "  ╔══════════════════════════════════════════╗" -ForegroundColor Cyan
Write-Host "  ║   ✅ 部署成功！                          ║" -ForegroundColor Cyan
Write-Host "  ╠══════════════════════════════════════════╣" -ForegroundColor Cyan
Write-Host "  ║                                          ║" -ForegroundColor Cyan
Write-Host "  ║   访问地址:  http://$ip`:$Port              ║" -ForegroundColor Cyan
Write-Host "  ║   健康检查:  http://localhost:$Port/api/health ║" -ForegroundColor Cyan
Write-Host "  ║                                          ║" -ForegroundColor Cyan
Write-Host "  ╠══════════════════════════════════════════╣" -ForegroundColor Cyan
Write-Host "  ║   管理命令:                              ║" -ForegroundColor Cyan
Write-Host "  ║   nssm status StockScanner   状态        ║" -ForegroundColor Cyan
Write-Host "  ║   nssm restart StockScanner  重启        ║" -ForegroundColor Cyan
Write-Host "  ║   nssm stop StockScanner     停止        ║" -ForegroundColor Cyan
Write-Host "  ║                                          ║" -ForegroundColor Cyan
Write-Host "  ║   也可在 services.msc 中管理             ║" -ForegroundColor Cyan
Write-Host "  ║   ⚡ 关闭窗口后服务不会停止              ║" -ForegroundColor Cyan
Write-Host "  ║   ⚡ 系统重启后自动拉起                  ║" -ForegroundColor Cyan
Write-Host "  ╚══════════════════════════════════════════╝" -ForegroundColor Cyan
Write-Host ""

# 打开浏览器
Start-Process "http://localhost:$Port"
