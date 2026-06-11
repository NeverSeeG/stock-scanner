/**
 * Stock Scanner 后端数据服务
 *
 * 使用 stock-sdk (https://stock-sdk.linkdiary.cn) 提供以下能力：
 *   1. 全市场 A 股列表（按市场筛选，缓存 1 小时）
 *   2. 批量实时行情
 *   3. 历史 K 线（日线，前复权）
 *   4. 股票搜索
 *   5. 持仓交易记录持久化（JSON 文件）
 *   6. 健康检查
 *
 * 运行: node server/server.mjs
 * 默认端口: 3001
 */

import http from 'http'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { StockSDK } from 'stock-sdk'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 数据持久化目录：
//   优先级 1: STOCK_DATA_DIR 环境变量（Electron 打包版自动传入）
//   优先级 2: Electron 用户数据目录（开发环境与打包版共享数据）
//   优先级 3: 服务端同级 data/ 目录（兜底）
const USER_DATA_BASE = process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'stock-scanner')
  : path.join(os.homedir(), 'Library', 'Application Support', 'stock-scanner')
const DATA_DIR = process.env.STOCK_DATA_DIR || path.join(USER_DATA_BASE, 'data')
const TRADES_FILE = path.join(DATA_DIR, 'trades.json')
const THREE_BOARD_TRADES_FILE = path.join(DATA_DIR, 'three_board_trades.json')
const PORT = parseInt(process.env.PORT || '3001', 10)
const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || ''
const AI_MODEL = process.env.AI_MODEL || 'qwen-plus'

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
const stockListCache = new Map() // key: market, value: { ts, list }

// ---- 算法四板概率（与前端 threeBoard.ts 保持一致） ----
function calcAlgoFourBoardProb(volRatio) {
  let prob = 43.2
  if (volRatio >= 1.5) prob = 55
  else if (volRatio >= 1.3) prob = 52
  else if (volRatio >= 1.2) prob = 47
  else prob = 38
  return prob
}

// ---- 文件存储工具 ----
function readTrades(filePath) {
  try {
    if (!fs.existsSync(filePath)) return []
    const raw = fs.readFileSync(filePath, 'utf-8')
    const data = JSON.parse(raw)
    return Array.isArray(data) ? data : []
  } catch (e) {
    console.error('[存储] 读取失败:', e.message)
    return []
  }
}

function writeTrades(filePath, trades) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true })
    }
    const tmpFile = filePath + '.tmp'
    fs.writeFileSync(tmpFile, JSON.stringify(trades, null, 2), 'utf-8')
    fs.renameSync(tmpFile, filePath)
    return true
  } catch (e) {
    console.error('[存储] 写入失败:', e.message)
    return false
  }
}

function getTradesFile(strategy) {
  return strategy === 'three-board' ? THREE_BOARD_TRADES_FILE : TRADES_FILE
}

// ---- HTTP 服务器 ----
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

  // ---- 读取请求体 ----
  function readBody() {
    return new Promise((resolve) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        try {
          resolve(body ? JSON.parse(body) : null)
        } catch {
          resolve(null)
        }
      })
    })
  }

  // ---- JSON 响应工具 ----
  function json(data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }

  // ==================== 行情/K线 API（通过 stock-sdk） ====================

  // GET /api/stocks?market=all|sh|sz — 获取全市场 A 股列表
  if (pathname === '/api/stocks' && req.method === 'GET') {
    const market = url.searchParams.get('market') || 'all'
    const cacheKey = `stocks_${market}`
    const CACHE_TTL = 60 * 60 * 1000 // 1小时

    // 检查缓存
    const cached = stockListCache.get(cacheKey)
    if (cached && Date.now() - cached.ts < CACHE_TTL) {
      console.log(`[stocks] 缓存命中 (${market}): ${cached.list.length} 只`)
      return json({ stocks: cached.list, cached: true })
    }

    try {
      // 用 getAllAShareQuotes 一次性获取全部 A 股（含名称）
      const allQuotes = await sdk.getAllAShareQuotes()
      if (!allQuotes || !Array.isArray(allQuotes)) {
        throw new Error('getAllAShareQuotes 返回数据格式异常')
      }

      // marketId: 1x=沪, 0x=深, 6x=北
      const MARKET_MAP = { '1': 'sh', '0': 'sz', '6': 'bj' }

      let stocks = allQuotes
        .filter(q => {
          if (!q.code || !q.name) return false
          const name = q.name || ''
          // 过滤 ST、退市、停牌
          if (/ST|退|停/.test(name)) return false
          return true
        })
        .map(q => {
          // marketId 如 "11"→沪, "02"→深, "62"→北交所
          const mid = String(q.marketId || '')
          const prefix = mid.startsWith('1') ? 'sh' : mid.startsWith('0') ? 'sz' : 'bj'
          return { code: `${prefix}${q.code}`, name: q.name }
        })

      // 按市场过滤
      if (market === 'sh') stocks = stocks.filter(s => s.code.startsWith('sh'))
      else if (market === 'sz') stocks = stocks.filter(s => s.code.startsWith('sz'))

      stockListCache.set(cacheKey, { ts: Date.now(), list: stocks })
      console.log(`[stocks] 已获取 (${market}): ${stocks.length} 只`)
      return json({ stocks, cached: false })
    } catch (e) {
      console.error(`[stocks] 获取失败 (${market}):`, e.message)
      // 降级：返回缓存（即使过期）
      if (cached) {
        return json({ stocks: cached.list, cached: true, stale: true })
      }
      return json({ error: e.message, stocks: [] }, 500)
    }
  }

  // GET /api/quotes?symbols=sh600519,sz000001 — 批量实时行情
  if (pathname === '/api/quotes' && req.method === 'GET') {
    const symbolsParam = url.searchParams.get('symbols') || ''
    if (!symbolsParam) return json({ quotes: [] })

    const symbols = symbolsParam.split(',').map(s => s.trim()).filter(Boolean)
    if (symbols.length === 0) return json({ quotes: [] })

    // 带重试的行情获取
    const MAX_RETRIES = 2
    let lastError = null

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        // stock-sdk getSimpleQuotes 需要带 sh/sz 前缀
        const rawQuotes = await sdk.getSimpleQuotes(symbols)

        if (!rawQuotes || !Array.isArray(rawQuotes)) {
          throw new Error('stock-sdk 返回数据格式异常')
        }

        const quotes = rawQuotes.map(q => ({
          code: (q.marketType === 'GP-A' || q.marketType === 'ZS')
            ? (q.code.startsWith('6') ? 'sh' : 'sz') + q.code
            : q.code,
          name: (q.name || '').trim(),
          price: Number(q.price) || 0,
          change: Number(q.change) || 0,
          changePercent: Number(q.changePercent) || 0,
          volume: (Number(q.volume) || 0) * 100,   // 手 → 股
          turnover: (Number(q.amount) || 0) * 10000, // 万 → 元
          high: 0,
          low: 0,
          open: 0,
          prevClose: 0,
          timestamp: Date.now(),
        }))

        console.log(`[quotes] 成功: ${quotes.length}/${symbols.length} 条`)
        return json({ quotes })
      } catch (e) {
        lastError = e
        if (attempt < MAX_RETRIES) {
          console.warn(`[quotes] 第${attempt + 1}次失败，${(attempt + 1) * 1000}ms 后重试:`, e.message)
          await new Promise(r => setTimeout(r, (attempt + 1) * 1000))
        }
      }
    }

    console.error('[quotes] 全部重试失败:', lastError?.message)
    return json({ error: lastError?.message || '未知错误', quotes: [] }, 500)
  }

  // GET /api/kline?symbol=sh600519&limit=80 — 历史 K 线（日线，前复权）
  // 使用腾讯 fqkline 接口，绕过东方财富网络不通的问题
  if (pathname === '/api/kline' && req.method === 'GET') {
    const symbol = url.searchParams.get('symbol') || ''
    const limit = parseInt(url.searchParams.get('limit') || '80', 10)

    if (!symbol) return json({ klines: [] })

    try {
      // 腾讯复权 K 线接口: https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh600010,day,,,80,qfq
      const klineUrl = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,${limit},qfq`

      const resp = await fetch(klineUrl)
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`)
      }
      const data = await resp.json()

      // 解析腾讯 K 线格式
      const stockData = data?.data?.[symbol]
      const qfqDay = stockData?.qfqday || stockData?.day || []

      const klines = qfqDay.map(row => {
        // 格式: ["日期","开盘","收盘","最高","最低","成交量"]
        const [date, open, close, high, low, volume] = row
        return {
          date,
          open: parseFloat(open) || 0,
          close: parseFloat(close) || 0,
          high: parseFloat(high) || 0,
          low: parseFloat(low) || 0,
          volume: parseFloat(volume) || 0,
        }
      }).filter(k => k.close > 0)

      return json({ klines })
    } catch (e) {
      console.error(`[kline] 获取失败 (${symbol}):`, e.message)
      return json({ error: e.message, klines: [] }, 500)
    }
  }

  // GET /api/search?keyword=平安银行 — 股票搜索
  // 优先用 smartbox（拼音/代码搜索），中文关键词回退到本地列表匹配
  if (pathname === '/api/search' && req.method === 'GET') {
    const keyword = url.searchParams.get('keyword') || ''
    if (!keyword.trim()) return json({ results: [] })

    try {
      const https = await import('https')

      // 判断是否纯 ASCII（拼音/代码）还是中文
      const isAscii = /^[\x00-\x7F]+$/.test(keyword)

      if (isAscii) {
        // 拼音或代码搜索：走 smartbox
        const smartboxUrl = `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(keyword)}&t=gp`
        const fetchResult = await new Promise((resolve, reject) => {
          https.get(smartboxUrl, {
            timeout: 8000,
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              'Referer': 'https://finance.qq.com/',
            },
          }, (res) => {
            const chunks = []
            res.on('data', c => chunks.push(c))
            res.on('end', () => resolve(Buffer.concat(chunks)))
            res.on('error', reject)
          }).on('error', reject).on('timeout', function() { this.destroy(); reject(new Error('timeout')) })
        })

        const rawText = new TextDecoder('gbk').decode(fetchResult)
        const m = rawText.match(/v_hint="([^"]*)"/)
        if (!m || m[1] === 'N') return json({ results: [] })

        const decoded = m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16))
        )
        const items = decoded.split('^').filter(Boolean)
        const results = items.map(item => {
          const parts = item.split('~')
          const code = parts[1] || ''
          const name = parts[2] || ''
          const mkt = code.startsWith('6') ? 'sh' : code.startsWith('8') || code.startsWith('4') ? 'bj' : 'sz'
          return { code: `${mkt}${code}`, name, market: mkt }
        }).filter(r => r.code.length > 2)

        return json({ results })
      } else {
        // 中文关键词：本地 A 股列表模糊匹配
        const allQuotes = await sdk.getAllAShareQuotes()
        const stocks = allQuotes?.data || allQuotes || []
        const results = []
        for (const stock of stocks) {
          const code = String(stock.code || '')
          const name = String(stock.name || '')
          if (name && name.includes(keyword)) {
            const mkt = code.startsWith('6') ? 'sh' : code.startsWith('8') || code.startsWith('4') ? 'bj' : 'sz'
            results.push({ code: `${mkt}${code}`, name, market: mkt })
            if (results.length >= 20) break
          }
        }
        return json({ results })
      }
    } catch (e) {
      console.error('[search] 搜索失败:', e.message)
      return json({ error: e.message, results: [] }, 500)
    }
  }

  // ==================== 持仓数据 API ====================

  // GET /api/trades — 获取所有交易记录
  if (pathname === '/api/trades' && req.method === 'GET') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const filePath = getTradesFile(strategy)
    const trades = readTrades(filePath)
    const now = Date.now()
    const updated = trades.map(t => ({
      ...t,
      daysHeld: t.status === 'holding'
        ? Math.floor((now - t.buyTime) / (1000 * 60 * 60 * 24))
        : t.daysHeld,
    }))
    return json(updated)
  }

  // POST /api/trades — 全量替换交易记录
  if (pathname === '/api/trades' && req.method === 'POST') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const filePath = getTradesFile(strategy)
    readBody().then(body => {
      if (!body || !Array.isArray(body)) {
        return json({ error: '请求体必须为数组' }, 400)
      }
      const ok = writeTrades(filePath, body)
      if (ok) {
        console.log(`[存储] 已保存 ${body.length} 条交易记录 (${strategy})`)
        return json({ success: true, count: body.length })
      }
      return json({ error: '写入失败' }, 500)
    })
    return
  }

  // PUT /api/trades/:id — 更新单条记录
  if (pathname.startsWith('/api/trades/') && req.method === 'PUT') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const filePath = getTradesFile(strategy)
    const id = pathname.replace('/api/trades/', '')
    if (!id) return json({ error: '缺少 ID' }, 400)

    readBody().then(body => {
      if (!body) return json({ error: '请求体为空' }, 400)
      const trades = readTrades(filePath)
      const idx = trades.findIndex(t => t.id === id)
      if (idx === -1) return json({ error: '记录不存在' }, 404)
      trades[idx] = { ...trades[idx], ...body }
      const ok = writeTrades(filePath, trades)
      if (ok) return json({ success: true, trade: trades[idx] })
      return json({ error: '写入失败' }, 500)
    })
    return
  }

  // DELETE /api/trades/:id — 删除单条记录
  if (pathname.startsWith('/api/trades/') && req.method === 'DELETE') {
    const strategy = url.searchParams.get('strategy') || 'boll-ene'
    const filePath = getTradesFile(strategy)
    const id = pathname.replace('/api/trades/', '')
    if (!id) return json({ error: '缺少 ID' }, 400)
    const trades = readTrades(filePath)
    const filtered = trades.filter(t => t.id !== id)
    if (filtered.length === trades.length) return json({ error: '记录不存在' }, 404)
    const ok = writeTrades(filePath, filtered)
    if (ok) return json({ success: true })
    return json({ error: '写入失败' }, 500)
  }

  // ==================== 三板递增量持仓 API ====================

  // GET /api/trades/three-board — 三板递增量持仓
  if (pathname === '/api/trades/three-board' && req.method === 'GET') {
    const trades = readTrades(THREE_BOARD_TRADES_FILE)
    const now = Date.now()
    const updated = trades.map(t => ({
      ...t,
      daysHeld: t.status === 'holding'
        ? Math.floor((now - t.buyTime) / (1000 * 60 * 60 * 24))
        : t.daysHeld,
    }))
    return json(updated)
  }

  if (pathname === '/api/trades/three-board' && req.method === 'POST') {
    readBody().then(body => {
      if (!body || !Array.isArray(body)) {
        return json({ error: '请求体必须为数组' }, 400)
      }
      const ok = writeTrades(THREE_BOARD_TRADES_FILE, body)
      if (ok) {
        console.log(`[存储] 已保存 ${body.length} 条三板交易记录`)
        return json({ success: true, count: body.length })
      }
      return json({ error: '写入失败' }, 500)
    })
    return
  }

  // ==================== 健康检查 ====================

  if (pathname === '/api/health') {
    return json({ status: 'ok', timestamp: Date.now(), sdk: 'stock-sdk@1.10.0' })
  }

  // GET /api/profile/:code — 获取股票行业/概念信息
  if (pathname.startsWith('/api/profile/') && req.method === 'GET') {
    const code = pathname.replace('/api/profile/', '')
    if (!code) return json({ error: '缺少股票代码' }, 400)

    try {
      // 使用腾讯股票简况接口获取行业信息
      const profileUrl = `https://ifzq.gtimg.cn/appstock/app/stockinfo/jiankuang?code=${code}`
      const resp = await fetch(profileUrl)
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)

      // 腾讯接口返回 GBK 编码
      const buf = await resp.arrayBuffer()
      const text = new TextDecoder('gbk').decode(buf)
      const data = JSON.parse(text)

      // 提取行业（plate）和概念（concept）
      const gsjj = data?.data?.gsjj || {}
      const plates = gsjj.plate || []
      const concepts = gsjj.concept || []

      // 行业：取一级行业名称
      const industry = plates.length > 0
        ? plates.filter(p => p.level === '1').map(p => p.name).join('、') || plates[0]?.name || ''
        : ''
      // 概念：取前3个概念名称
      const concept = concepts.length > 0
        ? concepts.slice(0, 3).map(c => c.name).join('、')
        : ''

      return json({ code, industry, concept })
    } catch (e) {
      // 静默失败，返回空
      return json({ code, industry: '', concept: '' })
    }
  }

  // ==================== 卖出信号上下文 API ====================
  // POST /api/sell/context — 获取大盘指数、板块行情、资金流向等卖出决策辅助数据
  if (pathname === '/api/sell/context' && req.method === 'POST') {
    const body = await readBody()
    const codes = body?.codes || []
    if (!codes.length) return json({ error: '缺少 codes 参数' }, 400)

    try {
      // 1. 大盘指数行情（上证、深证、创业板）
      const indexCodes = ['sh000001', 'sz399001', 'sz399006']
      const indexNames = { sh000001: '上证指数', sz399001: '深证成指', sz399006: '创业板指' }
      let indexQuotes = []
      try {
        indexQuotes = await sdk.getSimpleQuotes(indexCodes)
      } catch (e) { console.warn('[卖出上下文] 指数行情获取失败:', e.message) }

      const indexData = {}
      for (const q of indexQuotes) {
        indexData[q.code] = {
          name: indexNames[q.code] || q.name,
          price: q.price,
          changePercent: q.changePercent,
          change: q.change,
        }
      }

      // 2. 个股资金流向
      let fundFlows = []
      try {
        fundFlows = await sdk.getFundFlow(codes)
      } catch (e) { console.warn('[卖出上下文] 资金流向获取失败:', e.message) }

      const fundFlowMap = {}
      for (const f of fundFlows) {
        fundFlowMap[f.code] = {
          mainNet: f.mainNet,
          mainNetRatio: f.mainNetRatio,
          retailNet: f.retailNet,
          retailNetRatio: f.retailNetRatio,
          totalFlow: f.totalFlow,
        }
      }

      // 3. 大盘资金流（最新一天）
      let marketFundFlow = null
      try {
        const mff = await sdk.getMarketFundFlow()
        if (mff && mff.length > 0) {
          const latest = mff[mff.length - 1]
          marketFundFlow = {
            date: latest.date,
            shChangePercent: latest.shChangePercent,
            szChangePercent: latest.szChangePercent,
            mainNetInflow: latest.mainNetInflow,
            mainNetInflowPercent: latest.mainNetInflowPercent,
            superLargeNetInflow: latest.superLargeNetInflow,
            largeNetInflow: latest.largeNetInflow,
          }
        }
      } catch (e) { console.warn('[卖出上下文] 大盘资金流获取失败:', e.message) }

      // 4. 板块资金流排名（当天）
      let sectorRank = []
      try {
        sectorRank = (await sdk.getSectorFundFlowRank({ period: 'today', boardType: 'industry' }))
          .slice(0, 20)
          .map(s => ({
            code: s.code,
            name: s.name,
            changePercent: s.changePercent,
            mainNetInflow: s.mainNetInflow,
            mainNetInflowPercent: s.mainNetInflowPercent,
          }))
      } catch (e) { console.warn('[卖出上下文] 板块资金流获取失败:', e.message) }

      // 5. 计算市场情绪指标
      // 5a. 指数趋势评分：基于涨跌幅
      let marketScore = 50
      if (indexQuotes.length >= 3) {
        const sh = indexQuotes.find(q => q.code === 'sh000001')
        const sz = indexQuotes.find(q => q.code === 'sz399001')
        const cy = indexQuotes.find(q => q.code === 'sz399006')
        const avgChange = [sh, sz, cy].filter(Boolean).reduce((sum, q) => sum + (q.changePercent || 0), 0) / 3
        // 平均涨幅映射到0-100
        marketScore = Math.max(0, Math.min(100, 50 + avgChange * 10))
      }

      // 5b. 资金情绪：大盘主力净流入占比
      let fundSentiment = 50
      if (marketFundFlow?.mainNetInflowPercent != null) {
        fundSentiment = Math.max(0, Math.min(100, 50 + marketFundFlow.mainNetInflowPercent * 5))
      }

      return json({
        indexData,
        fundFlowMap,
        marketFundFlow,
        sectorRank,
        sentiment: {
          marketScore: Math.round(marketScore),
          fundSentiment: Math.round(fundSentiment),
        },
      })
    } catch (e) {
      console.error('[卖出上下文] 整体失败:', e.message)
      return json({ error: e.message }, 500)
    }
  }

  // ==================== AI 智能分析 API ====================
  // POST /api/ai/analyze — 获取K线+分时数据，计算技术指标，投喂阿里云百炼
  if (pathname === '/api/ai/analyze' && req.method === 'POST') {
    const body = await readBody()
    if (!body || !body.symbol || !body.name) {
      return json({ error: '缺少 symbol/name 参数' }, 400)
    }

    const { symbol, name, price } = body

    // 设置 SSE 响应头
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    })

    const sendEvent = (event, data) => {
      res.write(`event: ${event}\n`)
      res.write(`data: ${JSON.stringify(data)}\n\n`)
    }

    try {
      sendEvent('status', { msg: `正在获取 ${name}(${symbol}) 的K线数据...` })

      // ---- 1. 获取历史K线（120根） ----
      const klineUrl = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,120,qfq`
      const klineResp = await fetch(klineUrl)
      if (!klineResp.ok) throw new Error(`K线接口 HTTP ${klineResp.status}`)
      const klineData = await klineResp.json()

      const stockData = klineData?.data?.[symbol]
      const qfqDay = stockData?.qfqday || stockData?.day || []
      const bars = qfqDay.map(row => {
        const [date, open, close, high, low, volume] = row
        return {
          date,
          open: parseFloat(open) || 0,
          close: parseFloat(close) || 0,
          high: parseFloat(high) || 0,
          low: parseFloat(low) || 0,
          volume: parseFloat(volume) || 0,
        }
      }).filter(k => k.close > 0)

      if (bars.length < 20) {
        sendEvent('error', { msg: `K线数据不足（仅${bars.length}根），无法进行技术分析` })
        res.end()
        return
      }

      // 替换最后一根K线收盘价为实时价格
      const liveBars = [...bars]
      if (price > 0) {
        liveBars[liveBars.length - 1] = { ...liveBars[liveBars.length - 1], close: price }
      }

      sendEvent('status', { msg: `已获取${bars.length}根K线，正在计算技术指标...` })

      // ---- 2. 计算技术指标 ----
      const closes = liveBars.map(b => b.close)
      const highs = liveBars.map(b => b.high)
      const lows = liveBars.map(b => b.low)
      const volumes = liveBars.map(b => b.volume)

      // SMA
      const sma = (arr, period) => {
        const result = []
        for (let i = 0; i < arr.length; i++) {
          if (i < period - 1) { result.push(null); continue }
          let sum = 0
          for (let j = i - period + 1; j <= i; j++) sum += arr[j]
          result.push(sum / period)
        }
        return result
      }

      const ma5 = sma(closes, 5)
      const ma10 = sma(closes, 10)
      const ma20 = sma(closes, 20)
      const ma60 = sma(closes, 60)

      // 成交量均线
      const vol5 = sma(volumes, 5)
      const vol20 = sma(volumes, 20)

      // BOLL(20,2)
      const bollUpper = [], bollMiddle = [], bollLower = [], bandwidth = []
      for (let i = 0; i < closes.length; i++) {
        if (i < 19) {
          bollUpper.push(null); bollMiddle.push(null); bollLower.push(null); bandwidth.push(null)
        } else {
          const slice = closes.slice(i - 19, i + 1)
          const mean = ma20[i]
          const variance = slice.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / 20
          const std = Math.sqrt(variance)
          bollUpper.push(mean + 2 * std)
          bollMiddle.push(mean)
          bollLower.push(mean - 2 * std)
          bandwidth.push(std === 0 ? 0 : ((bollUpper[i] - bollLower[i]) / mean) * 100)
        }
      }

      // RSI(14)
      const rsi14 = []
      if (closes.length >= 15) {
        let avgGain = 0, avgLoss = 0
        for (let i = 1; i <= 14; i++) {
          const diff = closes[i] - closes[i - 1]
          if (diff > 0) avgGain += diff; else avgLoss += Math.abs(diff)
        }
        avgGain /= 14; avgLoss /= 14
        rsi14[14] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)

        for (let i = 15; i < closes.length; i++) {
          const diff = closes[i] - closes[i - 1]
          const gain = diff > 0 ? diff : 0
          const loss = diff < 0 ? Math.abs(diff) : 0
          avgGain = (avgGain * 13 + gain) / 14
          avgLoss = (avgLoss * 13 + loss) / 14
          rsi14[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)
        }
      }

      // MACD(12,26,9)
      const ema = (arr, period) => {
        const result = []
        const k = 2 / (period + 1)
        for (let i = 0; i < arr.length; i++) {
          if (i === 0) { result.push(arr[0]); continue }
          result.push(arr[i] * k + result[i - 1] * (1 - k))
        }
        return result
      }
      const ema12 = ema(closes, 12)
      const ema26 = ema(closes, 26)
      const dif = ema12.map((v, i) => v - ema26[i])
      const dea = ema(dif, 9)
      const macd = dif.map((v, i) => (v - dea[i]) * 2)

      // ENE(10, 11%, 9%)
      const ma10Arr = ma10
      const eneUpper = ma10Arr.map(m => m === null ? null : m * 1.11)
      const eneMiddle = ma10Arr
      const eneLower = ma10Arr.map(m => m === null ? null : m * 0.91)

      // 60日均线斜率
      const lastMA60 = ma60[ma60.length - 1]
      const prevMA60 = ma60[ma60.length - 6]
      const ma60Slope = (lastMA60 && prevMA60 && prevMA60 !== 0) ? ((lastMA60 - prevMA60) / prevMA60) * 100 : 0

      // 最近20日振幅
      let avgAmplitude = 0, ampCount = 0
      for (let i = Math.max(0, liveBars.length - 20); i < liveBars.length; i++) {
        const bar = liveBars[i]
        const prevClose = liveBars[i - 1]?.close || bar.open
        if (prevClose > 0) {
          const amp = ((bar.high - bar.low) / prevClose) * 100
          if (amp > 0 && amp < 30) { avgAmplitude += amp; ampCount++ }
        }
      }
      avgAmplitude = ampCount > 0 ? avgAmplitude / ampCount : 0

      const last = liveBars.length - 1

      // ---- 3. 获取分时数据 ----
      sendEvent('status', { msg: '正在获取当日分时走势...' })

      let minuteSummary = '分时数据不可用'
      try {
        const minuteUrl = `https://ifzq.gtimg.cn/appstock/app/minute/query?_var=min_data&code=${symbol}`
        const minResp = await fetch(minuteUrl)
        const minText = await minResp.text()
        // JSONP 解析: var min_data=...
        const jsonMatch = minText.match(/min_data\s*=\s*({[\s\S]*})/)
        if (jsonMatch) {
          const minData = JSON.parse(jsonMatch[1])
          const codeData = minData?.data?.[symbol] || minData?.data?.[symbol.toUpperCase()]
          if (codeData) {
            const lines = codeData.data || []
            if (lines && lines.length > 0) {
              // 分时数据行: "时间 价格 成交量 均价"
              const firstPrice = parseFloat(lines[0]?.split(' ')[1]) || price || 0
              const lastPrice = parseFloat(lines[lines.length - 1]?.split(' ')[1]) || price || 0
              const highPrice = Math.max(...lines.map(l => parseFloat(l.split(' ')[1]) || 0))
              const lowPrice = Math.min(...lines.map(l => parseFloat(l.split(' ')[1]) || 0))
              const dayChange = ((lastPrice - firstPrice) / firstPrice * 100)
              const preClose = codeData.preClose || codeData.qt?.preClose || (firstPrice - (lastPrice - firstPrice))
              minuteSummary = `今日开盘 ${firstPrice.toFixed(2)}，最高 ${highPrice.toFixed(2)}，最低 ${lowPrice.toFixed(2)}，` +
                `最新 ${lastPrice.toFixed(2)}，日内涨幅 ${dayChange >= 0 ? '+' : ''}${dayChange.toFixed(2)}%，` +
                `昨收 ${(preClose || firstPrice).toFixed(2)}，` +
                `分时数据点数 ${lines.length}`
            }
          }
        }
      } catch (e) {
        minuteSummary = `分时数据获取失败: ${e.message}`
      }

      // ---- 4. 构建近10日K线摘要（发送给AI） ----
      const recentBars = liveBars.slice(-10).map(b => ({
        date: b.date,
        open: b.open.toFixed(2),
        high: b.high.toFixed(2),
        low: b.low.toFixed(2),
        close: b.close.toFixed(2),
        volume: b.volume,
      }))

      const lastIdx = liveBars.length - 1
      const indicators = {
        ma5: ma5[lastIdx]?.toFixed(2) || 'N/A',
        ma10: ma10[lastIdx]?.toFixed(2) || 'N/A',
        ma20: ma20[lastIdx]?.toFixed(2) || 'N/A',
        ma60: lastMA60?.toFixed(2) || 'N/A',
        ma60Slope: ma60Slope.toFixed(2) + '%',
        bollUpper: bollUpper[lastIdx]?.toFixed(2) || 'N/A',
        bollMiddle: bollMiddle[lastIdx]?.toFixed(2) || 'N/A',
        bollLower: bollLower[lastIdx]?.toFixed(2) || 'N/A',
        bandwidth: bandwidth[lastIdx]?.toFixed(1) + '%' || 'N/A',
        rsi14: rsi14[lastIdx]?.toFixed(1) || 'N/A',
        dif: dif[lastIdx]?.toFixed(3) || 'N/A',
        dea: dea[lastIdx]?.toFixed(3) || 'N/A',
        macd: macd[lastIdx]?.toFixed(3) || 'N/A',
        eneUpper: eneUpper[lastIdx]?.toFixed(2) || 'N/A',
        eneMiddle: eneMiddle[lastIdx]?.toFixed(2) || 'N/A',
        eneLower: eneLower[lastIdx]?.toFixed(2) || 'N/A',
        vol5: vol5[lastIdx]?.toFixed(0) || 'N/A',
        vol20: vol20[lastIdx]?.toFixed(0) || 'N/A',
        todayVolume: volumes[lastIdx] || 0,
        avgAmplitude: avgAmplitude.toFixed(1) + '%',
        totalBars: bars.length,
      }

      sendEvent('status', { msg: '技术指标计算完成，正在请求AI分析...' })

      // ---- 5. 构建 Prompt 并调用阿里云百炼 ----
      const systemPrompt = `你是一位资深的技术分析师，擅长A股市场的技术分析、趋势判断和交易策略制定。请对以下股票进行全面、专业、客观的分析。

请严格按以下结构输出（用Markdown格式），并确保每部分都有实质内容：

## 📈 趋势判断
- 短期趋势（5-10日）：...
- 中期趋势（20-60日）：...
- 长期趋势（60日以上）：...

## 🎯 关键价位
- 压力位1: 价格 + 理由
- 压力位2: 价格 + 理由
- 支撑位1: 价格 + 理由
- 支撑位2: 价格 + 理由

## 📊 成交量分析
- 近期量能趋势
- 资金动向判断
- 量价配合情况

## 🔧 技术指标综合研判
- RSI分析（超买/超卖）
- MACD分析（金叉/死叉/背离）
- BOLL位置判断
- ENE通道分析

## 💭 情绪面判断
- 基于价格行为的市场情绪
- 多空力量对比

## ⚖️ 综合建议
- 操作建议（买入/持有/卖出/观望，必须明确一个）
- 如果建议买入：建议买入价格区间、止损位
- 如果建议卖出：建议卖出价格区间
- 如果建议持有/观望：需要等待什么信号

## ⚠️ 风险提示
- 主要风险因素
- 需要关注的关键事件

最后，请在开头用一行给出：
**综合评分: XX/100分 | 建议: [买入/持有/卖出/观望]**`

      const userPrompt = `请分析以下股票：

股票信息：
- 名称：${name}
- 代码：${symbol}
- 当前价格：${price > 0 ? price.toFixed(2) : '未知'}

近10个交易日K线数据：
${JSON.stringify(recentBars, null, 2)}

技术指标（基于${indicators.totalBars}根K线计算）：
- MA5: ${indicators.ma5} | MA10: ${indicators.ma10} | MA20: ${indicators.ma20} | MA60: ${indicators.ma60}
- MA60斜率: ${indicators.ma60Slope}（正值上行/负值下行）
- BOLL(20,2): 上轨${indicators.bollUpper} / 中轨${indicators.bollMiddle} / 下轨${indicators.bollLower} / 带宽${indicators.bandwidth}
- RSI(14): ${indicators.rsi14}（>70超买，<30超卖）
- MACD(12,26,9): DIF ${indicators.dif} / DEA ${indicators.dea} / MACD柱 ${indicators.macd}
- ENE(10,11%,9%): 上轨${indicators.eneUpper} / 中轨${indicators.eneMiddle} / 下轨${indicators.eneLower}
- 5日均量: ${indicators.vol5} | 20日均量: ${indicators.vol20} | 今日成交量: ${indicators.todayVolume}
- 近20日平均振幅: ${indicators.avgAmplitude}

当日分时走势概要：
${minuteSummary}`

      // 调用阿里云百炼 API (SSE)
      const dashscopeUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
      const llmPayload = {
        model: body.model || AI_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        stream: true,
        temperature: 0.7,
        max_tokens: 4096,
      }

      const llmResp = await fetch(dashscopeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${DASHSCOPE_API_KEY || 'sk-9903305a781e45e2826f153ac16ef817'}`,
        },
        body: JSON.stringify(llmPayload),
      })

      if (!llmResp.ok) {
        const errText = await llmResp.text()
        throw new Error(`阿里云百炼 API HTTP ${llmResp.status}: ${errText.slice(0, 200)}`)
      }

      // ---- 6. 流式转发 AI 响应 ----
      sendEvent('status', { msg: 'AI正在分析...' })

      const reader = llmResp.body.getReader()
      const decoder = new TextDecoder()
      let fullContent = ''
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.slice(6).trim()
            if (dataStr === '[DONE]') continue

            try {
              const parsed = JSON.parse(dataStr)
              const delta = parsed?.choices?.[0]?.delta?.content
              if (delta) {
                fullContent += delta
                sendEvent('content', { text: delta })
              }
            } catch {
              // 跳过非JSON行
            }
          }
        }
      }

      // ---- 7. 尝试从 AI 输出中提取评分和建议 ----
      const scoreMatch = fullContent.match(/综合评分[：:]\s*(\d+)\s*\/?\s*(\d+)?\s*分/)
      const score = scoreMatch ? parseInt(scoreMatch[1]) : 0

      const recMatch = fullContent.match(/建议[：:]\s*(买入|持有|卖出|观望)/)
      const recommendation = recMatch ? recMatch[1] : '观望'

      // 提取关键价位（使用 matchAll polyfill 兼容 Node.js）
      const keyLevels = []
      const resistanceRe = /压力位(\d)[：:]\s*(\d+\.?\d*)/g
      let m
      while ((m = resistanceRe.exec(fullContent)) !== null) {
        keyLevels.push({ label: `压力位${m[1]}`, price: parseFloat(m[2]), type: 'resistance' })
      }
      const supportRe = /支撑位(\d)[：:]\s*(\d+\.?\d*)/g
      while ((m = supportRe.exec(fullContent)) !== null) {
        keyLevels.push({ label: `支撑位${m[1]}`, price: parseFloat(m[2]), type: 'support' })
      }

      const recColorMap = {
        '买入': '#f85149',
        '卖出': '#3fb950',
        '持有': '#58a6ff',
        '观望': '#d29922',
      }

      sendEvent('done', {
        analysis: fullContent,
        score,
        recommendation,
        recommendationColor: recColorMap[recommendation] || '#8b949e',
        keyLevels,
      })

      console.log(`[AI分析] ${name}(${symbol}) 完成, 评分${score}, 建议${recommendation}`)
    } catch (e) {
      console.error('[AI分析] 错误:', e.message)
      sendEvent('error', { msg: e.message || 'AI分析服务异常' })
    } finally {
      res.end()
    }
    return
  }

  // ==================== 快速AI评分 API ====================
  // POST /api/ai/score-signal — 快速评分单个信号（用于综合得分计算）
  if (pathname === '/api/ai/score-signal' && req.method === 'POST') {
    const body = await readBody()
    if (!body || !body.code || !body.name) {
      return json({ error: '缺少 code/name 参数' }, 400)
    }

    const { code, name, price, rsi, volumeRatio, strategyScore, reason } = body

    if (!DASHSCOPE_API_KEY) {
      return json({ score: Math.round(strategyScore || 50), recommendation: '观望', reason: 'AI未配置' })
    }

    try {
      const prompt = `作为A股技术分析师，对信号评分(0-100)并给出建议。返回JSON：{"score":<0-100>,"recommendation":"<买入/持有/卖出/观望>","reason":"<20字>"}

股票：${name}(${code}) 价${price} RSI(${rsi}) 量比${volumeRatio}x 策略分${strategyScore}
触发：${reason}
评分标准：90-100强买 70-89明显买入 50-69中性偏多 30-49中性偏弱 0-29弱`

      const { fetch } = await import('node-fetch')
      const llmResp = await fetch(
        'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${DASHSCOPE_API_KEY}`,
          },
          body: JSON.stringify({
            model: 'qwen-plus',
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 100,
          }),
          signal: AbortSignal.timeout(15000),
        }
      )

      const llmResult = await llmResp.json()
      const text = llmResult?.choices?.[0]?.message?.content || ''
      const jsonMatch = text.match(/\{[\s\S]*\}/)
      let parsed = {}
      if (jsonMatch) { try { parsed = JSON.parse(jsonMatch[0]) } catch {} }

      const aiScore = Math.max(0, Math.min(100, parseInt(parsed.score) || Math.round(strategyScore || 50)))
      const validRecs = ['买入', '持有', '卖出', '观望']
      const aiRec = validRecs.includes(parsed.recommendation) ? parsed.recommendation : '观望'

      return json({ score: aiScore, recommendation: aiRec, reason: (parsed.reason || '').slice(0, 50) })
    } catch (e) {
      console.error(`[AI评分] ${name}(${code}) 失败:`, e.message)
      return json({ score: Math.round(strategyScore || 50), recommendation: '观望', reason: 'AI服务异常' })
    }
  }

  // ==================== 三板四板 AI 预测 API ====================
  // POST /api/three-board/predict-4th-board — 将三板递增量数据投喂百炼，预测四板概率
  if (pathname === '/api/three-board/predict-4th-board' && req.method === 'POST') {
    const body = await readBody()
    if (!body || !body.code || !body.name) {
      return json({ error: '缺少 code/name 参数' }, 400)
    }

    const {
      code, name, boardDates, boardPrices, volumes,
      volRatio, v2v1Ratio, marketCap, score, scoreBreakdown,
      currentPrice, recentBars,
    } = body

    if (!DASHSCOPE_API_KEY) {
      // 没有配置 AI Key 时，返回仅算法概率
      const algoProb = calcAlgoFourBoardProb(volRatio)
      return json({
        success: true,
        aiProb: null,
        aiReason: '未配置 AI Key，仅使用算法概率',
        algorithmProb: algoProb,
        combinedProb: algoProb,
        aiUnavailable: true,
      })
    }

    try {
      // ---- 构建专用 Prompt ----
      const systemPrompt = `你是一位A股连板策略量化专家，专注于分析连续涨停板后次日继续涨停的概率。
你的任务是根据提供的三板量能数据、技术指标和市场数据，预测该股票第四板（次日继续涨停）的概率。

请严格基于数据进行分析，不要凭空猜测。给出一个 0-100 的概率值。

分析维度：
1. 量能结构（V3>V1>V2 是否满足，V3/V1 倍率，V2/V1 缩量程度）
2. 市值规模（大盘股连板难度、小盘股庄股风险）
3. 板块效应和涨停板质量（封板时间、开板情况）
4. 算法评分参考

请按以下格式输出：

**四板概率: XX%**

## 核心判断
（一句话核心判断）

## 量能分析
- V3/V1 倍率评价
- V2缩量质量
- 量价配合判断

## 风险提示
- 主要风险点（至少2条）

## 综合理由
- 为什么给出这个概率
`

      const scoreLines = (scoreBreakdown || []).map(s => `  - ${s}`).join('\n')
      const volLines = (volumes || []).map((v, i) => {
        const vYi = v > 0 ? (v / 1e8).toFixed(2) : '--'
        const label = ['第一板', '第二板', '第三板'][i] || `第${i+1}板`
        return `  - ${label}成交量: ${vYi}亿`
      }).join('\n')

      const barsLines = (recentBars || []).slice(-15).map(b => {
        const volYi = b.volume > 0 ? (b.volume / 1e8).toFixed(2) : '--'
        return `  ${b.date} 开${b.open?.toFixed?.(2) || b.open} 收${b.close?.toFixed?.(2) || b.close} 高${b.high?.toFixed?.(2) || b.high} 低${b.low?.toFixed?.(2) || b.low} 量${volYi}亿`
      }).join('\n')

      const userPrompt = `请分析以下股票的四板（次日继续涨停）概率：

## 股票信息
- 名称：${name}
- 代码：${code}
- 当前价格：${(currentPrice || 0).toFixed(2)}

## 三板详情
- 连板区间：${(boardDates || [])[0] || '?'} → ${(boardDates || [])[2] || '?'}
- 三板收盘价：${(boardPrices || []).map(p => p.toFixed(2)).join(' / ')}
${volLines}

## 量能结构
- V3/V1 倍率：${volRatio?.toFixed(2) || '--'}
- V2/V1 倍率：${v2v1Ratio?.toFixed(3) || '--'}
- 量能模式：${volRatio >= 1.2 ? 'V3明显放量 ✓' : volRatio > 1 ? 'V3微幅放量' : '量能不足 ✗'}
${v2v1Ratio <= 0.75 ? '- V2深度缩量（浮筹清洗充分）' : v2v1Ratio <= 0.85 ? '- V2明显缩量' : '- V2缩量不明显'}

## 基本面
- 市值规模：${marketCap || '未知'}亿${marketCap >= 500 ? '（大盘龙头，连板难度高）' : marketCap >= 100 ? '（中盘弹性股，连板适中）' : ''}

## 算法评分
- 综合评分：${score || 0}/100
${scoreLines}

## 近期K线数据（含三板的上下文）
${barsLines || '无K线数据'}

请按格式输出预测结果。`

      // ---- 调用百炼 ----
      const dashscopeUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
      const llmPayload = {
        model: AI_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        stream: false,
        temperature: 0.5,
        max_tokens: 1024,
      }

      const llmResp = await fetch(dashscopeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${DASHSCOPE_API_KEY}`,
        },
        body: JSON.stringify(llmPayload),
      })

      if (!llmResp.ok) {
        const errText = await llmResp.text()
        console.error('[三板四板预测] LLM 调用失败:', llmResp.status, errText.slice(0, 300))
        const algoProb = calcAlgoFourBoardProb(volRatio)
        return json({
          success: true,
          aiProb: null,
          aiReason: `AI 服务调用失败 (${llmResp.status})，使用算法概率`,
          algorithmProb: algoProb,
          combinedProb: algoProb,
          aiUnavailable: true,
        })
      }

      const llmData = await llmResp.json()
      const content = llmData?.choices?.[0]?.message?.content || ''

      // ---- 解析 AI 返回的概率 ----
      const probMatch = content.match(/四板概率[：:]\s*(\d+\.?\d*)\s*%/i)
        || content.match(/\*\*四板概率\*\*[：:]\s*(\d+\.?\d*)\s*%/i)
        || content.match(/概率[：:]\s*(\d+\.?\d*)\s*%/i)
      const aiProb = probMatch ? parseFloat(probMatch[1]) : null

      // 提取核心判断
      const coreMatch = content.match(/##\s*核心判断\s*\n\s*(.+)/i)
      const coreJudgment = coreMatch ? coreMatch[1].trim() : ''

      // 算法概率（复用同样的计算）
      const algoProb = calcAlgoFourBoardProb(volRatio)

      // 综合概率：算法权重 40% + AI 权重 60%（AI 更可信时）
      // 如果 AI 没给出有效概率，100% 用算法
      let combinedProb = algoProb
      let aiReason = ''
      if (aiProb !== null && aiProb >= 0 && aiProb <= 100) {
        // AI 概率和算法概率差距太大时降低 AI 权重
        const diff = Math.abs(aiProb - algoProb)
        const aiWeight = diff > 40 ? 0.3 : diff > 25 ? 0.4 : 0.55
        combinedProb = Math.round((algoProb * (1 - aiWeight) + aiProb * aiWeight) * 10) / 10
        aiReason = `${coreJudgment || 'AI 综合评估'}`
      } else {
        aiReason = 'AI 未返回有效概率'
      }

      console.log(`[三板四板预测] ${name}(${code}) 算法:${algoProb}% AI:${aiProb}% 综合:${combinedProb}%`)

      return json({
        success: true,
        aiProb,
        aiReason,
        aiFull: content.slice(0, 800),
        algorithmProb: algoProb,
        combinedProb,
        aiUnavailable: false,
      })
    } catch (e) {
      console.error('[三板四板预测] 异常:', e.message)
      const algoProb = calcAlgoFourBoardProb(volRatio)
      return json({
        success: true,
        aiProb: null,
        aiReason: `AI 服务异常: ${e.message}`,
        algorithmProb: algoProb,
        combinedProb: algoProb,
        aiUnavailable: true,
      })
    }
  }

  // ---- 静态文件服务（生产环境：从 dist/ 提供前端页面） ----
  if (!pathname.startsWith('/api/')) {
    const distDir = path.join(__dirname, '..', 'dist')
    try {
      // 确定文件路径：根路径 / → /index.html，无扩展名 → SPA 路由 → /index.html
      let relFile = pathname === '/' ? '/index.html' : pathname
      if (!path.extname(relFile)) {
        relFile = '/index.html'
      }
      const fullPath = path.join(distDir, relFile)

      // 安全检查：确保不越出 dist 目录
      if (!fullPath.startsWith(distDir)) {
        return json({ error: 'Forbidden' }, 403)
      }

      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath)
        const mimeMap = {
          '.html': 'text/html; charset=utf-8',
          '.js':   'application/javascript',
          '.mjs':  'application/javascript',
          '.css':  'text/css',
          '.json': 'application/json',
          '.png':  'image/png',
          '.jpg':  'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gif':  'image/gif',
          '.svg':  'image/svg+xml',
          '.ico':  'image/x-icon',
          '.woff': 'font/woff',
          '.woff2':'font/woff2',
          '.ttf':  'font/ttf',
        }
        const ext = path.extname(fullPath).toLowerCase()
        const mime = mimeMap[ext] || 'application/octet-stream'
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=3600' })
        res.end(content)
        return
      }

      // SPA fallback：文件不存在 → 返回 index.html
      const indexPath = path.join(distDir, 'index.html')
      if (fs.existsSync(indexPath)) {
        const content = fs.readFileSync(indexPath)
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(content)
        return
      }
    } catch (e) {
      console.error('[静态文件] 服务错误:', e.message)
    }
  }

  // 404
  json({ error: 'Not Found' }, 404)
})

server.listen(PORT, () => {
  const distDir = path.join(__dirname, '..', 'dist')
  const hasStatic = fs.existsSync(path.join(distDir, 'index.html'))
  console.log(`📊 Stock Scanner 数据服务已启动: http://localhost:${PORT}`)
  console.log(`   SDK: stock-sdk (https://stock-sdk.linkdiary.cn)`)
  console.log(`   静态文件: ${hasStatic ? 'dist/ （生产模式）' : '未构建（开发模式，请用 Vite）'}`)
  console.log(`   API: /api/stocks | /api/quotes | /api/kline | /api/search | /api/trades | /api/sell/context | /api/three-board/predict-4th-board`)
  console.log(`   AI: ${DASHSCOPE_API_KEY ? '已配置 (' + AI_MODEL + ')' : '未配置（请设置 DASHSCOPE_API_KEY 环境变量）'}`)
  console.log(`   数据文件: ${TRADES_FILE}`)
})
