/**
 * Windows 一体化服务
 * 一个进程同时做两件事：
 *   1. 托管前端静态文件 (dist/)
 *   2. 提供后端数据 API（行情/K线/股票列表/搜索/持仓）
 *
 * 数据源: stock-sdk (https://stock-sdk.linkdiary.cn)
 *
 * 运行: node server/server-windows.mjs
 * 默认端口: 80（需要管理员权限，也可通过 PORT 环境变量修改）
 */

import http from 'http'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { StockSDK } from 'stock-sdk'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_DIR = path.resolve(__dirname, '..')
const DIST_DIR = path.join(PROJECT_DIR, 'dist')
// 数据持久化目录（与 macOS 版一致，优先 Electron 用户数据目录）
const USER_DATA_BASE = process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'stock-scanner')
  : path.join(os.homedir(), 'Library', 'Application Support', 'stock-scanner')
const DATA_DIR = process.env.STOCK_DATA_DIR || path.join(USER_DATA_BASE, 'data')
const TRADES_FILE = path.join(DATA_DIR, 'trades.json')
const THREE_BOARD_TRADES_FILE = path.join(DATA_DIR, 'three_board_trades.json')
const PORT = parseInt(process.env.PORT || '80', 10)

// ---- 初始化 stock-sdk ----
const sdk = new StockSDK({
  timeout: 25000,
  providerPolicies: {
    eastmoney: {
      timeout: 25000,
      rateLimit: { requestsPerSecond: 3, maxBurst: 3 },
    },
    tencent: {
      rateLimit: { requestsPerSecond: 8, maxBurst: 16 },
    },
  },
})

// ---- 内存缓存（股票列表） ----
const stockListCache = new Map()

// ===================== MIME 类型 =====================
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
}

// ===================== 持仓数据工具 =====================
function readTrades(filePath) {
  try {
    if (!fs.existsSync(filePath)) return []
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
  } catch { return [] }
}

function writeTrades(filePath, trades) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
    const tmp = filePath + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(trades, null, 2), 'utf-8')
    fs.renameSync(tmp, filePath)
    return true
  } catch { return false }
}

function getTradesFile(strategy) {
  return strategy === 'three-board' ? THREE_BOARD_TRADES_FILE : TRADES_FILE
}

// ===================== 静态文件服务 =====================
function serveStatic(req, res, filePath) {
  const ext = path.extname(filePath)
  const mime = MIME[ext] || 'application/octet-stream'

  try {
    const content = fs.readFileSync(filePath)
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    })
    res.end(content)
  } catch {
    // SPA fallback
    try {
      const html = fs.readFileSync(path.join(DIST_DIR, 'index.html'))
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
    } catch {
      res.writeHead(404)
      res.end('Not Found')
    }
  }
}

// ===================== HTTP 服务器 =====================
const server = http.createServer(async (req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  const url = new URL(req.url, `http://localhost:${PORT}`)
  const pathname = url.pathname

  function readBody() {
    return new Promise((resolve) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        try { resolve(body ? JSON.parse(body) : null) }
        catch { resolve(null) }
      })
    })
  }

  function json(data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }

  // ==================== 数据 API ====================

  // GET /api/stocks?market=all|sh|sz
  if (pathname === '/api/stocks' && req.method === 'GET') {
    const market = url.searchParams.get('market') || 'all'
    const cacheKey = `stocks_${market}`
    const CACHE_TTL = 60 * 60 * 1000

    const cached = stockListCache.get(cacheKey)
    if (cached && Date.now() - cached.ts < CACHE_TTL) {
      return json({ stocks: cached.list, cached: true })
    }

    try {
      let codes = []
      if (market === 'sh') {
        codes = [...await sdk.getAShareCodeList({ market: 'sh' }), ...await sdk.getAShareCodeList({ market: 'kc' })]
      } else if (market === 'sz') {
        codes = [...await sdk.getAShareCodeList({ market: 'sz' }), ...await sdk.getAShareCodeList({ market: 'cy' })]
      } else {
        codes = await sdk.getAShareCodeList()
      }
      const stocks = codes.map(code => ({ code, name: '' }))
      stockListCache.set(cacheKey, { ts: Date.now(), list: stocks })
      return json({ stocks, cached: false })
    } catch (e) {
      if (cached) return json({ stocks: cached.list, cached: true, stale: true })
      return json({ error: e.message, stocks: [] }, 500)
    }
  }

  // GET /api/quotes?symbols=sh600519,sz000001
  if (pathname === '/api/quotes' && req.method === 'GET') {
    const symbols = (url.searchParams.get('symbols') || '').split(',').filter(Boolean)
    if (!symbols.length) return json({ quotes: [] })

    const MAX_RETRIES = 2
    let lastError = null
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const rawQuotes = await sdk.getSimpleQuotes(symbols)
        if (!rawQuotes || !Array.isArray(rawQuotes)) throw new Error('数据格式异常')
        const quotes = rawQuotes.map(q => ({
          code: (q.marketType === 'GP-A' || q.marketType === 'ZS')
            ? (q.code.startsWith('6') ? 'sh' : 'sz') + q.code
            : q.code,
          name: (q.name || '').trim(),
          price: Number(q.price) || 0,
          change: Number(q.change) || 0,
          changePercent: Number(q.changePercent) || 0,
          volume: (Number(q.volume) || 0) * 100,
          turnover: (Number(q.amount) || 0) * 10000,
          high: 0, low: 0, open: 0, prevClose: 0,
          timestamp: Date.now(),
        }))
        return json({ quotes })
      } catch (e) {
        lastError = e
        if (attempt < MAX_RETRIES) {
          await new Promise(r => setTimeout(r, (attempt + 1) * 1000))
        }
      }
    }
    return json({ error: lastError?.message || '未知错误', quotes: [] }, 500)
  }

  // GET /api/kline?symbol=sh600519&limit=80
  if (pathname === '/api/kline' && req.method === 'GET') {
    const symbol = url.searchParams.get('symbol') || ''
    const limit = parseInt(url.searchParams.get('limit') || '80', 10)
    if (!symbol) return json({ klines: [] })

    const MAX_RETRIES = 1
    let lastError = null
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const code = symbol.replace(/^(sh|sz)/, '')
        const rawKlines = await sdk.getHistoryKline(code, { period: 'daily', adjust: 'qfq' })
        if (!rawKlines || !Array.isArray(rawKlines)) throw new Error('数据格式异常')
        const sliced = rawKlines.slice(-limit)
        const klines = sliced.map(k => ({
          date: k.date,
          open: Number(k.open) || 0,
          close: Number(k.close) || 0,
          high: Number(k.high) || 0,
          low: Number(k.low) || 0,
          volume: Number(k.volume) || 0,
        }))
        return json({ klines })
      } catch (e) {
        lastError = e
        if (attempt < MAX_RETRIES) {
          await new Promise(r => setTimeout(r, 1000))
        }
      }
    }
    return json({ error: lastError?.message || '未知错误', klines: [] }, 500)
  }

  // GET /api/search?keyword=平安银行
  if (pathname === '/api/search' && req.method === 'GET') {
    const keyword = url.searchParams.get('keyword') || ''
    if (!keyword.trim()) return json({ results: [] })
    try {
      const codes = await sdk.getAShareCodeList()
      const lower = keyword.toLowerCase()
      const matched = codes.filter(c => c.toLowerCase().includes(lower)).slice(0, 20)
        .map(c => ({
          code: (c.startsWith('sh') || c.startsWith('sz') ? c : (c.startsWith('6') ? 'sh' : 'sz') + c),
          name: '', market: c.startsWith('6') ? 'sh' : 'sz',
        }))
      return json({ results: matched })
    } catch (e) {
      return json({ error: e.message, results: [] }, 500)
    }
  }

  // ---- 持仓数据 API ----
  if (pathname === '/api/trades' && req.method === 'GET') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const trades = readTrades(getTradesFile(strategy))
    const now = Date.now()
    return json(trades.map(t => ({
      ...t,
      daysHeld: t.status === 'holding' ? Math.floor((now - t.buyTime) / (1000 * 60 * 60 * 24)) : t.daysHeld,
    })))
  }

  if (pathname === '/api/trades' && req.method === 'POST') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    return readBody().then(body => {
      if (!Array.isArray(body)) return json({ error: '请求体必须为数组' }, 400)
      const ok = writeTrades(getTradesFile(strategy), body)
      return ok ? json({ success: true, count: body.length }) : json({ error: '写入失败' }, 500)
    })
  }

  if (pathname.startsWith('/api/trades/') && req.method === 'PUT') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const id = pathname.replace('/api/trades/', '')
    return readBody().then(body => {
      const trades = readTrades(getTradesFile(strategy))
      const idx = trades.findIndex(t => t.id === id)
      if (idx === -1) return json({ error: '记录不存在' }, 404)
      trades[idx] = { ...trades[idx], ...body }
      return writeTrades(getTradesFile(strategy), trades) ? json({ success: true }) : json({ error: '写入失败' }, 500)
    })
  }

  if (pathname.startsWith('/api/trades/') && req.method === 'DELETE') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const id = pathname.replace('/api/trades/', '')
    const trades = readTrades(getTradesFile(strategy))
    const filtered = trades.filter(t => t.id !== id)
    return writeTrades(getTradesFile(strategy), filtered) ? json({ success: true }) : json({ error: '写入失败' }, 500)
  }

  // 三板递增量持仓
  if (pathname === '/api/trades/three-board' && req.method === 'GET') {
    const trades = readTrades(THREE_BOARD_TRADES_FILE)
    const now = Date.now()
    return json(trades.map(t => ({
      ...t,
      daysHeld: t.status === 'holding' ? Math.floor((now - t.buyTime) / (1000 * 60 * 60 * 24)) : t.daysHeld,
    })))
  }
  if (pathname === '/api/trades/three-board' && req.method === 'POST') {
    return readBody().then(body => {
      if (!Array.isArray(body)) return json({ error: '请求体必须为数组' }, 400)
      return writeTrades(THREE_BOARD_TRADES_FILE, body) ? json({ success: true }) : json({ error: '写入失败' }, 500)
    })
  }

  if (pathname === '/api/health') {
    return json({ status: 'ok', timestamp: Date.now(), sdk: 'stock-sdk@1.10.0' })
  }

  // ---- 静态文件 ----
  let filePath = pathname === '/' ? '/index.html' : pathname
  filePath = path.normalize(filePath).replace(/^(\.\.[\/\\])+/, '')
  const fullPath = path.join(DIST_DIR, filePath)
  if (!fullPath.startsWith(DIST_DIR)) { res.writeHead(403); return res.end('Forbidden') }
  serveStatic(req, res, fullPath)
})

server.listen(PORT, () => {
  console.log('═'.repeat(55))
  console.log('  📈 股票策略扫描器 — Windows 一体化服务')
  console.log('═'.repeat(55))
  console.log(`  🌐 HTTP 服务:  http://localhost:${PORT}`)
  console.log(`  📁 静态文件:  ${DIST_DIR}`)
  console.log(`  📊 SDK: stock-sdk@1.10.0`)
  console.log(`  🕐 启动时间:  ${new Date().toLocaleString('zh-CN')}`)
  console.log('═'.repeat(55))
  console.log('  按 Ctrl+C 停止服务')
})
