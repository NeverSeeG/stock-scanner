#!/bin/bash
# ============================================
# BOLL+ENE 股票扫描器 — 服务器一键部署脚本
# 功能：安装依赖 → 构建前端 → 配置 Nginx → 注册 systemd → 启动
#
# 使用方式：
#   sudo bash deploy.sh
#
# 部署后服务会自动以守护进程方式运行，
# 关闭 SSH 终端不会停止，服务器重启后自动拉起。
# ============================================

set -e

PROJECT_DIR="/opt/stock-scanner"
NODE_BIN="$(which node)"
NPM_BIN="$(which npm)"

# 颜色
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info()  { echo -e "${GREEN}[INFO]${NC}  $1"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC}  $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }
log_step()  { echo -e "${BLUE}[STEP]${NC}  $1"; }

# ---- 检查 root 权限 ----
if [ "$EUID" -ne 0 ]; then
    log_error "请使用 sudo 运行此脚本"
    exit 1
fi

echo ""
echo "  ╔══════════════════════════════════════════╗"
echo "  ║   股票扫描器 — 服务器一键部署           ║"
echo "  ╚══════════════════════════════════════════╝"
echo ""

# ---- Step 1: 检查环境 ----
log_step "Step 1/8: 检查运行环境..."
if [ ! -f "$NODE_BIN" ]; then
    log_error "Node.js 未安装，请先执行 1.2 节安装 Node.js"
    exit 1
fi
log_info "Node: $($NODE_BIN -v)"
log_info "npm:  $($NPM_BIN -v)"

# ---- Step 2: 安装依赖 ----
log_step "Step 2/8: 安装 Node.js 依赖..."
cd "$PROJECT_DIR"
$NPM_BIN install --production 2>&1 | tail -3
log_info "依赖安装完成"

# ---- Step 3: 构建前端 ----
log_step "Step 3/8: 构建前端产物..."
if [ -d "dist" ]; then
    log_warn "dist 目录已存在，跳过构建。如需重新构建请手动执行: npm run build"
else
    # vite build 需要 devDependencies
    $NPM_BIN install 2>&1 | tail -3
    $NODE_BIN node_modules/.bin/vite build 2>&1 | tail -5
    log_info "前端构建完成"
fi

# ---- Step 4: 安装 Nginx ----
log_step "Step 4/8: 安装 Nginx..."
if command -v nginx &> /dev/null; then
    log_info "Nginx 已安装: $(nginx -v 2>&1)"
else
    log_info "正在安装 Nginx..."
    if command -v apt-get &> /dev/null; then
        apt-get update -qq && apt-get install -y -qq nginx
    elif command -v yum &> /dev/null; then
        yum install -y nginx
    else
        log_error "未识别的包管理器，请手动安装 Nginx"
        exit 1
    fi
    log_info "Nginx 安装完成"
fi

# ---- Step 5: 配置 Nginx ----
log_step "Step 5/8: 配置 Nginx 站点..."

# 判断 Nginx 配置目录结构（Ubuntu 用 sites-available，CentOS 用 conf.d）
if [ -d "/etc/nginx/sites-available" ]; then
    # Ubuntu/Debian 风格
    cp "$PROJECT_DIR/nginx/stock-scanner.conf" /etc/nginx/sites-available/stock-scanner
    ln -sf /etc/nginx/sites-available/stock-scanner /etc/nginx/sites-enabled/stock-scanner
    rm -f /etc/nginx/sites-enabled/default
    log_info "Nginx 站点配置完成 (Ubuntu/Debian 风格)"
elif [ -d "/etc/nginx/conf.d" ]; then
    # CentOS/RHEL 风格
    cp "$PROJECT_DIR/nginx/stock-scanner.conf" /etc/nginx/conf.d/stock-scanner.conf
    log_info "Nginx 站点配置完成 (CentOS/RHEL 风格)"
else
    log_error "未找到 Nginx 配置目录"
    exit 1
fi

# 测试配置
nginx -t
log_info "Nginx 配置测试通过"

# ---- Step 6: 创建 systemd 服务 ----
log_step "Step 6/8: 创建 systemd 后台服务..."

cat > /etc/systemd/system/stock-data.service << 'SYSTEMD_EOF'
[Unit]
Description=Stock Scanner Data Service
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/stock-scanner
ExecStart=/usr/bin/node /opt/stock-scanner/server/server.mjs
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PORT=3001

[Install]
WantedBy=multi-user.target
SYSTEMD_EOF

# 如果 www-data 用户不存在，尝试使用当前登录用户
if ! id www-data &>/dev/null; then
    REAL_USER=$(logname 2>/dev/null || echo "$SUDO_USER")
    if [ -n "$REAL_USER" ]; then
        log_warn "www-data 用户不存在，使用 $REAL_USER"
        sed -i "s/User=www-data/User=$REAL_USER/" /etc/systemd/system/stock-data.service
    fi
fi

# 确保数据目录存在且有写入权限
mkdir -p "$PROJECT_DIR/server/data"
# 只在文件不存在时创建空文件，绝不覆盖已有数据
if [ ! -f "$PROJECT_DIR/server/data/trades.json" ]; then
    echo "[]" > "$PROJECT_DIR/server/data/trades.json"
    log_info "已创建空数据文件: trades.json"
else
    log_warn "trades.json 已存在，保留现有数据（不覆盖）"
fi
if [ ! -f "$PROJECT_DIR/server/data/three_board_trades.json" ]; then
    echo "[]" > "$PROJECT_DIR/server/data/three_board_trades.json"
fi
chmod 755 "$PROJECT_DIR/server/data"
chmod 644 "$PROJECT_DIR/server/data/trades.json"

log_info "systemd 服务配置完成"

# ---- Step 7: 启动服务 ----
log_step "Step 7/8: 启动所有服务..."

systemctl daemon-reload

# 启动后端数据服务
systemctl enable stock-data
systemctl start stock-data
log_info "stock-data 服务已启动"

# 启动 Nginx
systemctl enable nginx
systemctl restart nginx
log_info "Nginx 已启动"

sleep 1

# ---- Step 8: 验证 ----
log_step "Step 8/8: 验证部署..."

HEALTHY=true

# 检查后端
if curl -sf http://localhost:3001/api/health > /dev/null 2>&1; then
    log_info "✅ 后端数据服务正常"
else
    log_error "❌ 后端数据服务异常"
    HEALTHY=false
fi

# 检查前端
if curl -sf http://localhost/ > /dev/null 2>&1; then
    log_info "✅ 前端页面正常"
else
    log_error "❌ 前端页面异常"
    HEALTHY=false
fi

# ---- 完成 ----
echo ""
echo "  ╔══════════════════════════════════════════╗"
if [ "$HEALTHY" = true ]; then
    echo "  ║   ✅ 部署成功！所有服务运行中           ║"
else
    echo "  ║   ⚠️  部分服务异常，请检查日志          ║"
fi
echo "  ╠══════════════════════════════════════════╣"
echo "  ║                                          ║"
echo "  ║   访问地址:  http://$(hostname -I 2>/dev/null | awk '{print $1}' || echo 'YOUR_IP')   ║"
echo "  ║   后端健康:  http://localhost:3001/api/health  ║"
echo "  ║                                          ║"
echo "  ╠══════════════════════════════════════════╣"
echo "  ║   管理命令:                              ║"
echo "  ║   systemctl status stock-data  状态      ║"
echo "  ║   systemctl restart stock-data 重启      ║"
echo "  ║   journalctl -u stock-data -f   日志     ║"
echo "  ║                                          ║"
echo "  ║   ⚡ 关闭终端后服务不会停止              ║"
echo "  ║   ⚡ 服务器重启后自动拉起                ║"
echo "  ╚══════════════════════════════════════════╝"
echo ""

if [ "$HEALTHY" = false ]; then
    log_warn "异常排查:"
    echo "  journalctl -u stock-data -n 50    # 后端日志"
    echo "  journalctl -u nginx -n 20         # Nginx 日志"
    echo "  nginx -t                          # Nginx 配置测试"
fi
