#!/bin/bash
# ============================================
# BOLL+ENE 股票策略扫描器 — 启动脚本
# 同时启动后端数据服务 (3001) 和前端 Vite (5173)
# 支持 macOS / Linux
# ============================================

set -e

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_DIR="$PROJECT_DIR/server/data"
TRADES_FILE="$DATA_DIR/trades.json"
LOG_DIR="$PROJECT_DIR/logs"

# ---- 颜色输出 ----
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

log_info()  { echo -e "${GREEN}[INFO]${NC}  $1"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC}  $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }
log_step()  { echo -e "${BLUE}[STEP]${NC}  $1"; }
log_tip()   { echo -e "${CYAN}[TIP]${NC}   $1"; }

cleanup() {
    echo ""
    log_info "正在关闭服务..."
    if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; fi
    if [ -n "$VITE_PID" ]; then kill "$VITE_PID" 2>/dev/null; fi
    # 确保子进程都被清理
    pkill -P $$ 2>/dev/null || true
    log_info "服务已关闭"
    exit 0
}

trap cleanup SIGINT SIGTERM

echo ""
echo "  ╔════════════════════════════════════════╗"
echo "  ║   📊 股票策略扫描器 v2.0               ║"
echo "  ║   BOLL+ENE · 三板递增量 · AI分析       ║"
echo "  ╚════════════════════════════════════════╝"
echo ""

# ======== Step 1: 查找可用的 Node.js ========
log_step "检测 Node.js 运行环境..."

find_node() {
    # 优先级: 项目内 workbuddy 二进制 > 系统 volta > 系统 PATH
    local candidates=(
        "$PROJECT_DIR/../.workbuddy/binaries/node/versions/22.12.0/bin/node"
        "$HOME/.workbuddy/binaries/node/versions/22.12.0/bin/node"
        "$HOME/.volta/bin/node"
        "/usr/local/bin/node"
        "/opt/homebrew/bin/node"
    )
    for candidate in "${candidates[@]}"; do
        if [ -x "$candidate" ]; then
            local v=$("$candidate" -v 2>/dev/null || echo "unknown")
            local major=$(echo "$v" | cut -d. -f1 | tr -d 'v')
            if [ "$major" -ge 18 ] 2>/dev/null; then
                echo "$candidate"
                return 0
            fi
        fi
    done
    # 最后尝试系统 PATH 中的 node
    if command -v node &>/dev/null; then
        local v=$(node -v)
        local major=$(echo "$v" | cut -d. -f1 | tr -d 'v')
        if [ "$major" -ge 18 ] 2>/dev/null; then
            echo "node"
            return 0
        fi
    fi
    return 1
}

NODE_BIN=$(find_node)
if [ -z "$NODE_BIN" ]; then
    log_error "未找到 Node.js >= 18"
    log_tip "请安装 Node.js 22.x: nvm install 22.12.0 && nvm use 22.12.0"
    log_tip "或: brew install node@22"
    exit 1
fi
NODE_VERSION=$("$NODE_BIN" -v)
log_info "Node: $NODE_VERSION ($NODE_BIN)"

# Vite 7 要求 Node >= 20.19，检查并警告
NODE_MAJOR=$(echo "$NODE_VERSION" | cut -d. -f1 | tr -d 'v')
NODE_MINOR=$(echo "$NODE_VERSION" | cut -d. -f2)
if [ "$NODE_MAJOR" -lt 20 ] || { [ "$NODE_MAJOR" -eq 20 ] && [ "$NODE_MINOR" -lt 19 ]; }; then
    log_warn "Vite 7 要求 Node >= 20.19，当前版本 $NODE_VERSION 可能无法启动"
    log_tip "建议升级: nvm install 22.12.0 && nvm use 22.12.0"
fi

# ======== Step 2: macOS Gatekeeper 修复 ========
if [[ "$OSTYPE" == "darwin"* ]]; then
    log_step "检查 macOS Gatekeeper 隔离标记..."
    QUARANTINED=$(find "$PROJECT_DIR/node_modules" \
        \( -name "*.node" -o -name "esbuild" \) -type f \
        -exec sh -c 'xattr -l "$1" 2>/dev/null | grep -q com.apple.quarantine && echo "$1"' _ {} \; 2>/dev/null)
    if [ -n "$QUARANTINED" ]; then
        log_warn "发现 $(echo "$QUARANTINED" | wc -l | tr -d ' ') 个文件带有隔离标记，正在清除..."
        find "$PROJECT_DIR/node_modules" \( -name "*.node" -o -name "esbuild" \) -type f \
            -exec xattr -d com.apple.quarantine {} \; 2>/dev/null || true
        log_info "已清除 Gatekeeper 隔离标记"
    else
        log_info "无可疑隔离标记"
    fi
fi

# ======== Step 3: 创建必要目录 ========
log_step "准备数据目录..."
mkdir -p "$DATA_DIR"
mkdir -p "$LOG_DIR"

if [ ! -f "$TRADES_FILE" ]; then
    echo "[]" > "$TRADES_FILE"
    log_info "已创建空数据文件: trades.json"
fi
if [ ! -f "$DATA_DIR/three_board_trades.json" ]; then
    echo "[]" > "$DATA_DIR/three_board_trades.json"
    log_info "已创建空数据文件: three_board_trades.json"
fi

# ======== Step 4: 确保依赖已安装 ========
if [ ! -d "$PROJECT_DIR/node_modules" ]; then
    log_error "node_modules 未找到，请先运行: cd $PROJECT_DIR && npm install"
    exit 1
fi

# ======== Step 5: 清理旧端口 ========
log_step "清理旧端口..."
PORTS=(3001 5173)
for port in "${PORTS[@]}"; do
    OLD_PID=$(lsof -ti:"$port" 2>/dev/null || true)
    if [ -n "$OLD_PID" ]; then
        kill -9 $OLD_PID 2>/dev/null || true
        log_warn "已关闭端口 $port 上的旧进程 (PID: $OLD_PID)"
    fi
done
sleep 1

# ======== Step 6: 启动后端数据服务 ========
log_step "启动后端数据服务 (端口 3001)..."
cd "$PROJECT_DIR"
NODE_OPTIONS="" "$NODE_BIN" server/server.mjs > "$LOG_DIR/server.log" 2>&1 &
SERVER_PID=$!
sleep 2

if kill -0 "$SERVER_PID" 2>/dev/null; then
    log_info "后端服务已启动 (PID: $SERVER_PID)"
else
    log_error "后端服务启动失败"
    log_tip "查看日志: cat $LOG_DIR/server.log"
    cat "$LOG_DIR/server.log" 2>/dev/null || true
    exit 1
fi

# 验证后端健康
HEALTH=$(curl -s http://localhost:3001/api/health 2>/dev/null || echo "")
if [ -n "$HEALTH" ]; then
    log_info "后端健康检查通过: $HEALTH"
else
    log_warn "后端健康检查无响应（可能还在初始化），继续启动前端..."
fi

# ======== Step 7: 启动前端 Vite ========
log_step "启动前端开发服务器 (端口 5173)..."
NODE_OPTIONS="" "$NODE_BIN" node_modules/.bin/vite --host > "$LOG_DIR/vite.log" 2>&1 &
VITE_PID=$!
sleep 3

if kill -0 "$VITE_PID" 2>/dev/null; then
    log_info "前端服务已启动 (PID: $VITE_PID)"
else
    log_error "前端服务启动失败"
    log_tip "查看日志: cat $LOG_DIR/vite.log"
    cat "$LOG_DIR/vite.log" 2>/dev/null || true
    cleanup
    exit 1
fi

# ======== Step 8: 启动成功 ========
echo ""
echo "  ╔════════════════════════════════════════╗"
echo "  ║   ✅ 所有服务启动成功                  ║"
echo "  ╠════════════════════════════════════════╣"
echo "  ║   📡 后端 API:   http://localhost:3001 ║"
echo "  ║   🌐 前端页面:   http://localhost:5173 ║"
echo "  ╠════════════════════════════════════════╣"
echo "  ║   日志: $LOG_DIR"
echo "  ║   数据: $DATA_DIR"
echo "  ╚════════════════════════════════════════╝"
echo ""

# ======== 显示端口信息 ========
log_tip "Vite 已配置 /api/* 代理到后端 :3001，开发时无需跨域"
log_tip "按 Ctrl+C 关闭所有服务"
echo ""

# 等待任意子进程退出（保持前台运行）
wait
