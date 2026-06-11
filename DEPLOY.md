# BOLL+ENE 策略选股扫描仪 — 部署文档

## 项目概述

基于 React + TypeScript + Vite 的 A 股量化选股应用，集成 BOLL（布林带）+ ENE 双策略 + 三板递增量策略技术分析，支持全市场两阶段扫描、单股查询、持仓实时监控、**AI 智能分析（阿里云百炼）**。

- **技术栈**: React 19 + TypeScript 5.9 + Vite 7 + Tailwind CSS 3 + shadcn/ui
- **数据源**: [stock-sdk](https://stock-sdk.linkdiary.cn) (v1.10.0) — 统一封装腾讯/东方财富行情数据
- **AI 引擎**: 阿里云百炼 qwen-plus — 综合技术面/情绪面/成交分析
- **Node 版本**: >= 22.12.0（Vite 7 要求 >= 20.19）
- **数据持久化**: Node.js 后端服务 + 本地 JSON 文件存储

---

## 目录

- [1. 环境准备](#1-环境准备)
- [2. 一键部署（Linux）](#2-一键部署linux)
- [3. 服务架构](#3-服务架构)
- [4. systemd 服务配置](#4-systemd-服务配置)
- [5. Nginx 配置](#5-nginx-配置)
- [6. 环境变量配置](#6-环境变量配置)
- [7. 服务管理](#7-服务管理)
- [8. 更新部署](#8-更新部署)
- [9. 防火墙配置](#9-防火墙配置)
- [10. 故障排查](#10-故障排查)
- [11. macOS 本地开发](#11-macos-本地开发)
- [12. Electron 桌面应用](#12-electron-桌面应用)
- [13. Windows 部署](#13-windows-部署)
- [14. 项目结构](#14-项目结构)

---

## 1. 环境准备

### 1.1 服务器要求

| 项目 | 要求 |
|------|------|
| Node.js | >= 22.0（**必须**，Vite 7 要求 >= 20.19，推荐 22.12.0） |
| 包管理器 | npm（随 Node 自带） |
| 操作系统 | Linux（推荐 Ubuntu 20.04+）或 Windows Server 2019+ |
| 进程守护 | Linux: systemd / Windows: NSSM |
| 网络 | 可访问阿里云百炼 API（AI 分析功能需要） |

> **Windows 用户请直接跳到第 12 节「Windows 部署」。**
> **macOS 本地开发请跳到第 11 节。**

### 1.2 安装 Node.js

```bash
# 方式一：nvm（推荐）
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install 22.12.0
nvm use 22.12.0

# 方式二：直接安装
# Ubuntu
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

# CentOS
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo yum install -y nodejs
```

验证安装：
```bash
node -v   # 应输出 v22.x.x
npm -v    # 应输出 10.x.x
```

### 1.3 安装 Nginx

```bash
# Ubuntu
sudo apt-get install -y nginx

# CentOS
sudo yum install -y nginx
```

---

## 2. 一键部署（Linux）

### 2.1 上传项目到服务器

```bash
# 在本地打包（排除 node_modules 和 dist）
cd /path/to/app
tar -czf deploy.tar.gz \
  --exclude='node_modules' \
  --exclude='dist' \
  --exclude='logs' \
  --exclude='.git' \
  --exclude='.env' \
  .

# 上传到服务器
scp deploy.tar.gz user@your-server:/opt/
```

### 2.2 在服务器上解压

```bash
ssh user@your-server
sudo mkdir -p /opt/stock-scanner
sudo chown $USER:$USER /opt/stock-scanner
cd /opt/stock-scanner
tar -xzf /opt/deploy.tar.gz
```

### 2.3 配置环境变量

```bash
# 复制并编辑环境变量
cp .env.example .env
nano .env   # 填入阿里云百炼 API Key（AI 分析功能需要）
```

### 2.4 一键部署

```bash
cd /opt/stock-scanner
sudo bash deploy.sh
```

脚本自动完成：
```
① 安装 Node.js 依赖（npm install）
② 构建前端产物（npm run build）
③ 安装 Nginx + 配置站点
④ 创建 systemd 服务（stock-data）
⑤ 启动服务 + 设置开机自启
⑥ 开放防火墙端口
⑦ 健康检查验证
```

部署成功后，服务以后台守护进程方式运行，**关闭终端窗口不会停止**。

---

## 3. 服务架构

```
                    浏览器
                      │
                      ▼
               Nginx (:80)
                │         │
      ┌─────────┘         └──────────┐
      ▼                              ▼
  dist/ 静态文件            反向代理转发
  (index.html)             /api/* → stock-data (:3001)
                                      │
                            ┌─────────┼─────────┐
                            ▼         ▼         ▼
                        行情数据   K线数据   股票列表
                        (stock-sdk 统一封装)
                            │            │
                    server/data/    阿里云百炼
                    trades.json     (AI 分析)
```

| 服务 | 端口 | systemd 服务名 | 说明 |
|------|------|---------------|------|
| stock-data | 3001 | `stock-data.service` | Node 后端：行情/K线/搜索/持仓/AI分析 |
| Nginx | 80 | `nginx.service` | 静态文件 + API 反向代理 |

### 3.1 后端 API 清单

| 端点 | 方法 | 说明 |
|------|------|------|
| `/api/health` | GET | 健康检查 |
| `/api/stocks?market=all\|sh\|sz` | GET | 全市场 A 股列表（缓存 1h） |
| `/api/quotes?symbols=sh600519,sz000001` | GET | 批量实时行情 |
| `/api/kline?symbol=sh600519&limit=80` | GET | 历史 K 线（日线，前复权） |
| `/api/search?keyword=平安银行` | GET | 股票搜索（拼音/代码/中文） |
| `/api/trades?strategy=boll-ene` | GET/POST | BOLL+ENE 交易记录 |
| `/api/trades/:id?strategy=boll-ene` | PUT/DELETE | 单条交易记录 |
| `/api/trades/three-board` | GET/POST | 三板递增量交易记录 |
| `/api/ai/analyze` | POST | **AI 智能分析（SSE 流式）** |

### 3.2 AI 分析功能

AI 分析使用阿里云百炼 `qwen-plus` 模型，通过 SSE 流式返回：

- 综合评分（0-100 分）和建议（买入/卖出/持有/观望）
- 短中长期趋势判断
- 压力位和支撑位
- 成交量分析
- RSI、MACD、BOLL、ENE 等技术指标综合研判
- 情绪面判断
- 风险提示

**需要配置 `DASHSCOPE_API_KEY` 环境变量才能使用**。

---

## 4. systemd 服务配置

### 4.1 后端数据服务 `/etc/systemd/system/stock-data.service`

```ini
[Unit]
Description=Stock Scanner Data Service (stock-sdk)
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
Environment=DASHSCOPE_API_KEY=your-api-key-here
Environment=AI_MODEL=qwen-plus

# 安全加固
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

### 4.2 启动服务

```bash
sudo systemctl daemon-reload
sudo systemctl enable stock-data
sudo systemctl start stock-data
sudo systemctl status stock-data
```

---

## 5. Nginx 配置

### 5.1 站点配置 `/etc/nginx/sites-available/stock-scanner`

```nginx
server {
    listen 80;
    server_name your-domain.com;  # 或 _ 表示匹配所有

    root /opt/stock-scanner/dist;
    index index.html;

    # 前端 SPA 路由
    location / {
        try_files $uri $uri/ /index.html;
    }

    # 静态资源长缓存（1年）
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # 后端 API 代理（所有 /api/* 请求）
    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # AI 分析使用 SSE 流式响应，需要禁用缓冲和延长超时
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 120s;
        proxy_connect_timeout 10s;
    }

    # Gzip 压缩
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;
    gzip_min_length 256;
}
```

### 5.2 启用站点

```bash
sudo ln -sf /etc/nginx/sites-available/stock-scanner /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

---

## 6. 环境变量配置

| 变量 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `PORT` | 否 | `3001` | 后端服务端口 |
| `STOCK_DATA_DIR` | 否 | `server/data/` | 持仓数据存储目录（Electron 自动设置） |
| `DASHSCOPE_API_KEY` | AI 分析需要 | （空） | 阿里云百炼 API Key |
| `AI_MODEL` | 否 | `qwen-plus` | AI 模型（qwen-turbo / qwen-plus / qwen-max） |
| `NODE_ENV` | 否 | - | 运行环境 |

### 获取阿里云百炼 API Key

1. 访问 [阿里云百炼控制台](https://dashscope.console.aliyun.com/apiKey)
2. 登录后创建 API Key
3. 复制 Key 到 `.env` 文件的 `DASHSCOPE_API_KEY` 字段

### 配置方式

**开发环境**（创建 `.env` 文件）：
```bash
cp .env.example .env
# 编辑 .env 填入实际值
```

**systemd 服务**（在 service 文件中添加）：
```ini
Environment=DASHSCOPE_API_KEY=your-key
Environment=AI_MODEL=qwen-plus
```

---

## 7. 服务管理

```bash
# 后端数据服务
sudo systemctl start stock-data        # 启动
sudo systemctl stop stock-data         # 停止
sudo systemctl restart stock-data      # 重启
sudo systemctl status stock-data       # 状态
sudo journalctl -u stock-data -f       # 实时日志

# Nginx
sudo systemctl reload nginx            # 重载配置
sudo systemctl restart nginx           # 重启
```

---

## 8. 更新部署

```bash
cd /opt/stock-scanner

# 拉取最新代码
git pull

# 安装新依赖
npm install

# 重新构建
npm run build

# 更新环境变量（如有新增）
# cp .env.example .env   # 对比新增的变量

# 重启服务
sudo systemctl restart stock-data
```

---

## 9. 防火墙配置

```bash
# Ubuntu (ufw)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable

# CentOS (firewalld)
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
```

---

## 10. 故障排查

### 服务启动失败
```bash
# 查看日志
sudo journalctl -u stock-data -n 50 --no-pager

# 手动测试
cd /opt/stock-scanner
node server/server.mjs
```

### 端口被占用
```bash
sudo lsof -i :3001
sudo kill -9 <PID>
```

### stock-sdk 无法获取数据
- 检查服务器网络是否能访问外网（腾讯行情、东方财富、阿里云百炼）
- 查看后端日志：`sudo journalctl -u stock-data -f`
- 验证健康检查：`curl http://localhost:3001/api/health`

### AI 分析功能不可用
- 检查 `DASHSCOPE_API_KEY` 环境变量是否正确设置
- 启动日志会显示 AI 配置状态
- 验证 API Key：`curl -H "Authorization: Bearer YOUR_KEY" https://dashscope.aliyuncs.com/compatible-mode/v1/models`

### Node 版本过低
```bash
# Vite 7 要求 Node >= 20.19
node -v
# 如果版本过低，升级
nvm install 22.12.0
nvm use 22.12.0
```

### Electron 二进制下载失败
```bash
# 症状：npm install 后 electron:dev 报 "Electron failed to install correctly"
# 原因：GitHub 下载被墙
# 解决：使用国内镜像
rm -rf node_modules/electron
export ELECTRON_MIRROR="https://registry.npmmirror.com/-/binary/electron/"
npm install
```

### 持仓数据丢失
```bash
# 症状：Electron / PM2 切换后持仓不一样或不完整
# 原因：两个模式数据目录不同（参考 12.6 节）

# 查看 Electron 数据
cat ~/Library/Application\ Support/stock-scanner/data/trades.json | python3 -c "import sys,json; print(len(json.load(sys.stdin)))"

# 查看本地开发数据
cat /Users/lei/coding/app/server/data/trades.json | python3 -c "import sys,json; print(len(json.load(sys.stdin)))"

# 同步：把多的一方复制到少的一方
cp <源> <目标>
```

### PM2 root 进程占用端口
```bash
# 症状：端口 3001 被 root 进程占用，pm2 save 报 dump.pm2.bak 权限错误
# 解决
sudo kill -9 <ROOT_PID>                         # 杀掉 root PM2
sudo rm ~/.pm2/dump.pm2.bak                     # 清理 root 残留备份
sudo chown -R lei:staff /Users/lei/coding/app   # 修复文件属主
```

---

## 11. macOS 本地开发

macOS 下提供三种使用方式，按便捷程度排序：

| 方式 | 入口 | 适合 |
|------|------|------|
| **Electron 桌面应用** | 双击图标 | 日常使用，最简单 |
| **start.sh 一键启动** | `./start.sh` | 后台运行，开机自启 |
| **手动启动** | `npm run dev` + `npm run server` | 调试开发 |

### 11.1 方式一：Electron 桌面应用（推荐日常使用）

参考 [第 12 节 Electron 桌面应用](#12-electron-桌面应用macos)。

### 11.2 方式二：start.sh 一键启动

```bash
cd app
./start.sh          # 启动（PM2 后台，重启自动恢复）
./start.sh status   # 查看状态
./start.sh logs     # 实时日志
./start.sh restart  # 重启
./start.sh stop     # 停止
./start.sh dev      # 开发模式（前台，Ctrl+C 关闭）
```

### 11.3 方式三：手动启动

```bash
# 终端1: 启动后端
npm run server      # → http://localhost:3001

# 终端2: 启动前端
npm run dev         # → http://localhost:5173
```

> 前端已配置 `/api/*` 代理到后端 :3001，开发时无需跨域。

### 11.4 macOS Gatekeeper 问题

项目目录移动到新位置后，原生二进制（esbuild、rollup 等）可能被 Gatekeeper 拦截，报错类似：
```
"esbuild" 无法打开，因为无法验证开发者
```

**修复方法**（`start.sh` 已自动处理）：
```bash
# 在 app 目录下执行
find node_modules \( -name "*.node" -o -name "esbuild" \) -type f \
  -exec xattr -d com.apple.quarantine {} \; 2>/dev/null
```

### 11.5 NODE_OPTIONS 冲突

如果遇到 `--use-system-ca is not allowed in NODE_OPTIONS` 错误：
```bash
NODE_OPTIONS="" npm run dev
NODE_OPTIONS="" npm run server
```
（`start.sh` 和 `package.json` 已内置 `NODE_OPTIONS=""`）

---

## 12. Electron 桌面应用

将股票扫描器包装成独立桌面应用，双击图标即可使用，无需手动开终端。**同时支持 macOS 和 Windows。**

### 12.1 架构

```
┌────────────── Electron 主进程 ──────────────┐
│  main.js                                     │
│  ├─ fork server.mjs (后端 :3001)              │
│  ├─ 静态文件 + API 代理合并服务器 (:3000)        │
│  └─ BrowserWindow → localhost:3000           │
│                                               │
│  数据持久化:                                    │
│  ~/Library/Application Support/stock-scanner/ │
│  └─ data/trades.json                         │
└───────────────────────────────────────────────┘
```

- **前端**：Vite build 产物，由 Node http 服务器托管
- **后端**：`server.mjs` 作为子进程 fork 启动
- **数据**：存到 `~/Library/Application Support/stock-scanner/data/`，不受 App 只读限制
- **代理**：前端静态服务代理 `/api/*` 到后端 `:3001`

### 12.2 前置条件

- macOS 10.15+，Apple Silicon (M 系列)
- Node.js >= 22.12.0
- **国内网络需要设置 Electron 镜像**（否则二进制下载失败）

```bash
# 一次性设置（建议加到 ~/.zshrc）
export ELECTRON_MIRROR="https://registry.npmmirror.com/-/binary/electron/"
```

### 12.3 安装与首次启动

```bash
cd /Users/lei/coding/app

# 1. 安装依赖（含 Electron）
npm install

# 2. 构建前端
npm run build

# 3. 启动 Electron（开发模式）
npm run electron:dev
```

首次运行会自动：
- 创建数据目录 `~/Library/Application Support/stock-scanner/data/`
- 迁移 `server/data/trades.json` → 用户数据目录
- 启动后端 + 前端合并服务 + 打开窗口

### 12.4 打包

#### macOS 打包

```bash
# 打包 macOS 安装包（.zip 格式，解压拖到 /Applications 即用）
npm run electron:build
```

产物在 `release/` 目录：
| 文件 | 适用 |
|------|------|
| `股票策略扫描器-1.0.0-arm64-mac.zip` | Apple Silicon (M 系列) |
| `股票策略扫描器-1.0.0-mac.zip` | Intel Mac |

> 注：因国内镜像不包含 dmg-builder 组件，暂不支持 .dmg 格式。.zip 解压后拖入应用程序文件夹即可，功能一致。

#### Windows 打包

```bash
# 打包 Windows 安装程序（.exe NSIS 安装程序，x64）
npm run electron:build:win
```

产物在 `release/` 目录：
| 文件 | 说明 |
|------|------|
| `股票策略扫描器 Setup 1.0.0.exe` | 双击安装，可选安装目录 |

> 从 macOS 交叉编译 Windows .exe 由 electron-builder 原生支持，无需 Wine 或虚拟机。
> 
> Windows 用户装上后无需任何额外配置——Chromium + Node.js 运行时已内置在 .exe 中。

### 12.5 Electron 相关 npm 脚本

| 命令 | 说明 |
|------|------|
| `npm run electron:dev` | 开发模式启动 Electron（macOS） |
| `npm run electron:build` | 构建 + 打包 macOS .zip |
| `npm run electron:build:win` | 构建 + 打包 Windows .exe |
| `npm run electron:dir` | 构建 + 仅打包目录（不压缩，调试用） |

### 12.6 数据迁移注意事项

Electron 模式下的关键文件路径：

| 场景 | trades.json 位置 |
|------|-----------------|
| Electron 应用 | `~/Library/Application Support/stock-scanner/data/trades.json` |
| 本地开发（PM2 / 手动） | `/Users/lei/coding/app/server/data/trades.json` |
| 沙箱开发（WorkBuddy） | `/Users/lei/coding/app/server/data/trades.json` |

> **从一个模式切换到另一个模式时，需要手动同步 trades.json！** 两边数据不会自动对齐。

同步命令：
```bash
# 从 Electron 导出到本地开发
cp ~/Library/Application\ Support/stock-scanner/data/trades.json /Users/lei/coding/app/server/data/trades.json

# 从本地开发导入到 Electron
cp /Users/lei/coding/app/server/data/trades.json ~/Library/Application\ Support/stock-scanner/data/trades.json
```

### 12.7 常见问题

**Q: `npm run electron:dev` 报 `Electron failed to install correctly`？**

A: Electron 二进制文件未下载（国内网络问题）。解决方案：
```bash
cd /Users/lei/coding/app
rm -rf node_modules/electron
export ELECTRON_MIRROR="https://registry.npmmirror.com/-/binary/electron/"
npm install
```

**Q: Electron 窗口打开后持仓为空、数据不对？**

A: 数据目录不一致。检查：
```bash
cat ~/Library/Application\ Support/stock-scanner/data/trades.json | python3 -c "import sys,json; print(len(json.load(sys.stdin)))"
```
如果条数不对，参考 12.6 节手动同步。

**Q: 日志出现 `[卖出上下文] 板块资金流获取失败: fetch failed`？**

A: 这是 `server.mjs` 中 stock-sdk 调用外部板块资金流 API 失败，属于非关键功能，不影响买入/卖出/持仓等核心逻辑。

**Q: 启动后显示「无法访问此网站」？**

A: 前端构建产物不存在。先执行 `npm run build`，再 `npm run electron:dev`。

---

## 13. Windows 部署

Windows 提供两种使用方式：

| 方式 | 入口 | 适合 |
|------|------|------|
| **Electron .exe** | 双击安装 | **日常使用，最推荐** |
| **NSSM + Node 服务** | 命令行部署 | 服务器 / 无人值守 |

> **Electron .exe 方式**：在 macOS 上执行 `npm run electron:build:win` 打包出 `.exe`，拷到 Windows 上双击安装即可。参考 [第 12 节 Electron 桌面应用](#12-electron-桌面应用)。

以下是 NSSM 部署方式（Windows 服务器场景）：

### 12.1 方案

```
                    浏览器
                      │
                      ▼
           Node 一体化服务 (:80)
           │           │           │
     dist/ 静态文件   API 代理    持仓数据
     (index.html)   (stock-sdk)   (trades.json)
```

Windows 上一个 Node 进程同时托管静态文件 + 提供 API + 持久化数据。

### 12.2 部署步骤

#### Step 1: 安装 Node.js
去 [nodejs.org](https://nodejs.org/) 下载 Windows 安装包（LTS 22.x），双击安装，勾选「Add to PATH」。

#### Step 2: 安装 NSSM
```powershell
winget install nssm
# 或手动下载: https://nssm.cc/download
```

#### Step 3: 上传项目
把项目文件夹复制到服务器，如 `C:\stock-scanner\`。

#### Step 4: 配置环境变量
```powershell
# 设置 AI 分析 API Key（可选）
[System.Environment]::SetEnvironmentVariable('DASHSCOPE_API_KEY', 'your-key', 'Machine')
```

#### Step 5: 安装依赖 + 构建
```powershell
cd C:\stock-scanner
npm install
npm run build
```

#### Step 6: 用 NSSM 注册 Windows 服务
以**管理员身份**打开 PowerShell：
```powershell
nssm install StockScanner "C:\Program Files\nodejs\node.exe" "C:\stock-scanner\server\server-windows.mjs"
nssm set StockScanner AppDirectory "C:\stock-scanner"
nssm set StockScanner DisplayName "Stock Scanner Service"
nssm set StockScanner Description "股票策略扫描器数据服务"
nssm set StockScanner AppRestartDelay 3000
nssm start StockScanner
```

#### Step 7: 验证
```powershell
nssm status StockScanner
start http://localhost
```

### 12.3 Windows 服务管理

```powershell
nssm start StockScanner       # 启动
nssm stop StockScanner        # 停止
nssm restart StockScanner     # 重启
nssm status StockScanner      # 状态
nssm remove StockScanner      # 删除（需先 stop）
```

也可在 `services.msc` 中管理。

---

## 14. 项目结构

```
app/
├── src/
│   ├── hooks/
│   │   ├── useScanner.ts           # BOLL+ENE 扫描逻辑
│   │   ├── useThreeBoardScanner.ts # 三板递增量扫描逻辑
│   │   └── useAIAnalysis.ts        # AI 智能分析 hook
│   ├── lib/
│   │   ├── stockApi.ts             # 行情 API 封装（走后端 3001）
│   │   ├── allStocks.ts            # 全市场股票列表获取
│   │   ├── strategy.ts             # BOLL+ENE 策略引擎
│   │   └── threeBoard.ts           # 三板递增量策略引擎
│   ├── components/
│   │   ├── AIAnalysisPanel.tsx     # AI 分析面板
│   │   └── ThreeBoardPanel.tsx     # 三板递增量面板
│   └── types/index.ts             # 类型定义
├── electron/
│   ├── main.js                     # Electron 主进程
│   └── preload.js                  # 预加载脚本（contextBridge）
├── server/
│   ├── server.mjs                  # 后端服务（行情/K线/搜索/持仓/AI分析）
│   ├── server-windows.mjs          # Windows 一体化服务
│   └── data/                       # 持仓数据文件
├── dist/                           # 前端构建产物
├── release/                        # Electron 打包产物（.zip / .exe）
├── logs/                           # PM2 运行日志
├── start.sh                        # macOS/Linux 一键启动（PM2 / 开发模式）
├── deploy.sh                       # Linux 服务器一键部署
├── deploy.ps1                      # Windows 服务器一键部署
├── ecosystem.config.cjs            # PM2 进程配置
├── .env.example                    # 环境变量模板
├── .gitignore                      # Git 忽略规则
├── vite.config.ts                  # Vite 配置（含开发代理）
├── package.json                    # 依赖与脚本
├── DEPLOY.md                       # 本文档
└── README.md                       # 项目说明
```

---

## 快速参考

### npm 脚本

| 命令 | 说明 |
|------|------|
| `npm run dev` | 启动 Vite 前端开发服务器 |
| `npm run server` | 单独启动后端服务 |
| `npm start` | 同时启动前后端 |
| `npm run build` | 生产构建（TypeScript + Vite） |
| `npm run electron:dev` | Electron 开发模式启动 |
| `npm run electron:build` | Electron 打包 macOS .zip |
| `npm run electron:build:win` | Electron 打包 Windows .exe |
| `npm run electron:dir` | Electron 打包目录（调试用） |

### 打包命令速查

| 命令 | 产物 |
|------|------|
| `npm run electron:build` | `release/股票策略扫描器-1.0.0-arm64-mac.zip` + x64 版 |
| `npm run electron:build:win` | `release/股票策略扫描器 Setup 1.0.0.exe` |
| `bash start.sh` | macOS 本地一键启动（PM2 后台） |
| `sudo bash deploy.sh` | Linux 服务器一键部署 |

### 默认端口

| 服务 | 端口 | 说明 |
|------|------|------|
| Vite Dev Server | 5173 | React 前端开发 |
| Backend API | 3001 | 行情/K线/搜索/持仓/AI分析 |
| Nginx (生产) | 80 | 静态文件 + API 代理 |
