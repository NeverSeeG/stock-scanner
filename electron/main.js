/**
 * Electron 主进程 — 牛牛 A股策略扫描器
 *
 * 职责：
 *   1. 启动后端 API 服务 (server/server.mjs)
 *   2. 启动静态文件 + API 代理合并服务器
 *   3. 创建主窗口加载前端页面
 *   4. 管理应用生命周期
 */

import { app, BrowserWindow } from 'electron'
import { fork } from 'child_process'
import path from 'path'
import fs from 'fs'
import http from 'http'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.join(__dirname, '..')

// ===== 配置 =====
const BACKEND_PORT = 3001
const FRONTEND_PORT = 3000
const IS_DEV = !app.isPackaged
const IS_MAC = process.platform === 'darwin'

// ===== 数据目录（持久化） =====
const USER_DATA_DIR = app.getPath('userData')
const DATA_DIR = path.join(USER_DATA_DIR, 'data')

// 首次启动时迁移数据
function migrateDataIfNeeded() {
  const bundledDataDir = IS_DEV
    ? path.join(ROOT_DIR, 'server', 'data')
    : path.join(process.resourcesPath, 'app', 'server', 'data')

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
  }

  const files = ['trades.json', 'three_board_trades.json']
  for (const file of files) {
    const src = path.join(bundledDataDir, file)
    const dest = path.join(DATA_DIR, file)
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      try {
        fs.copyFileSync(src, dest)
        console.log(`[数据迁移] ${file} → ${dest}`)
      } catch (e) {
        console.error(`[数据迁移] 失败: ${file}`, e.message)
      }
    }
  }
}

// ===== 启动后端 API 服务 =====
let backendProcess = null

function startBackend() {
  const serverScript = IS_DEV
    ? path.join(ROOT_DIR, 'server', 'server.mjs')
    : path.join(process.resourcesPath, 'app', 'server', 'server.mjs')

  console.log(`[后端] 启动: ${serverScript}`)

  // 清理可能残留的端口占用
  function killPort(port) {
    try {
      const { execSync } = require('child_process')
      execSync(`lsof -ti :${port} | xargs kill -9 2>/dev/null`, { stdio: 'ignore' })
    } catch (e) { /* ignore */ }
  }
  killPort(BACKEND_PORT)

  backendProcess = fork(serverScript, [], {
    env: {
      ...process.env,
      PORT: String(BACKEND_PORT),
      STOCK_DATA_DIR: DATA_DIR,
      // 清除代理设置，避免干扰本地连接
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      http_proxy: '',
      https_proxy: '',
    },
    silent: false,
    stdio: 'pipe',
  })

  backendProcess.stdout?.on('data', (data) => {
    console.log(`[后端] ${data.toString().trim()}`)
  })

  backendProcess.stderr?.on('data', (data) => {
    console.error(`[后端-错误] ${data.toString().trim()}`)
  })

  backendProcess.on('exit', (code, signal) => {
    console.log(`[后端] 进程退出, code=${code}, signal=${signal}`)
    if (code !== 0 && signal === null) {
      console.log('[后端] 将在 3 秒后尝试重启...')
      setTimeout(() => {
        if (!app.isQuitting) startBackend()
      }, 3000)
    }
  })

  backendProcess.on('error', (err) => {
    console.error('[后端] 启动失败:', err.message)
  })
}

// ===== 启动静态文件 + API 代理合并服务器 =====
let frontendServer = null

function startFrontendServer() {
  const distDir = IS_DEV
    ? path.join(ROOT_DIR, 'dist')
    : path.join(process.resourcesPath, 'app', 'dist')

  // MIME 类型映射
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  }

  frontendServer = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${FRONTEND_PORT}`)

    // API 代理 → 后端
    if (url.pathname.startsWith('/api/')) {
      const proxyReq = http.request({
        hostname: 'localhost',
        port: BACKEND_PORT,
        path: url.pathname + url.search,
        method: req.method,
        headers: { ...req.headers, host: `localhost:${BACKEND_PORT}` },
      }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode, proxyRes.headers)
        proxyRes.pipe(res)
      })

      proxyReq.on('error', (err) => {
        console.error('[代理] 后端不可达:', err.message)
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: '后端服务暂不可用，请稍后重试' }))
      })

      req.pipe(proxyReq)
      return
    }

    // 静态文件服务
    let filePath = path.join(distDir, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))

    // 安全检查：防止目录遍历
    if (!filePath.startsWith(distDir)) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        // SPA fallback
        filePath = path.join(distDir, 'index.html')
        fs.readFile(filePath, (err2, data2) => {
          if (err2) {
            res.writeHead(404)
            res.end('Not Found')
            return
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(data2)
        })
        return
      }
      const ext = path.extname(filePath)
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
      res.end(data)
    })
  })

  frontendServer.listen(FRONTEND_PORT, '127.0.0.1', () => {
    console.log(`[前端] 静态服务已启动: http://localhost:${FRONTEND_PORT}`)
  })
}

// ===== 创建主窗口 =====
let mainWindow = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    title: '牛牛',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  })

  const loadURL = `http://localhost:${FRONTEND_PORT}`

  const checkAndLoad = (retries = 20) => {
    http.get(loadURL, (res) => {
      if (res.statusCode === 200) {
        console.log(`[窗口] 加载: ${loadURL}`)
        mainWindow.loadURL(loadURL)
      }
    }).on('error', () => {
      if (retries > 0) {
        setTimeout(() => checkAndLoad(retries - 1), 500)
      } else {
        console.error('[窗口] 前端服务超时')
        mainWindow.loadURL(`data:text/html,<h1>前端服务启动失败，请重启应用</h1>`)
      }
    })
  }

  setTimeout(() => checkAndLoad(), 1500)

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// ===== 应用生命周期 =====
app.isQuitting = false

app.whenReady().then(() => {
  migrateDataIfNeeded()
  startBackend()
  startFrontendServer()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (!IS_MAC) {
    app.quit()
  }
})

app.on('before-quit', () => {
  app.isQuitting = true
  if (backendProcess) {
    console.log('[后端] 正在关闭...')
    backendProcess.kill()
  }
  if (frontendServer) {
    frontendServer.close()
  }
})
