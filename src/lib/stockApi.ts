/**
 * 行情数据获取工具（前端直连版）
 * 使用 stock-sdk 获取 K 线，腾讯行情接口获取实时行情
 *
 * 接口说明:
 *   - 实时行情: https://qt.gtimg.cn/q=sh600519,sz000001
 *   - K 线数据: 通过 stock-sdk getHistoryKline() 获取（内置腾讯+东方财富双数据源）
 *   - 股票搜索: https://smartbox.gtimg.cn/s3/?q=关键词
 *   - 股票列表: 后端 /api/stocks（使用 stock-sdk getAllAShareQuotes）
 */

import type { KlineBar, StockQuote } from '@/types'

/**
 * 批量获取实时行情
 * 腾讯接口返回 GBK 编码，必须用 ArrayBuffer + TextDecoder('gbk') 解码，否则中文乱码
 * 每批最多约 100 个代码
 */
export async function fetchQuotes(symbols: string[]): Promise<StockQuote[]> {
  if (symbols.length === 0) return []

  // 腾讯代码格式：sh600519,sh000001,...
  const qParam = symbols.join(',')
  const url = `https://qt.gtimg.cn/q=${qParam}`

  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(30000) })
    if (!resp.ok) {
      console.warn(`行情接口 HTTP ${resp.status}`)
      return []
    }
    // 必须用 ArrayBuffer 读取原始字节，再用 GBK 解码（腾讯接口是 GBK 编码）
    const buf = await resp.arrayBuffer()
    const text = new TextDecoder('gbk').decode(buf)
    return parseTencentQuotes(text, symbols)
  } catch (e) {
    console.warn('行情获取失败:', e)
    return []
  }
}

/**
 * 解析腾讯行情返回格式（波浪号分隔，GBK 解码后的文本）
 * 字段来自 stock-sdk 源码映射:
 *   t[0]=marketId, t[1]=name, t[2]=code, t[3]=price,
 *   t[4]=prevClose, t[5]=open, t[6]=volume(手),
 *   t[31]=change, t[32]=changePercent, t[33]=high, t[34]=low,
 *   t[37]=amount(万元), t[38]=turnoverRate(%), t[43]=amplitude,
 *   t[44]=totalMarketCap(亿), t[45]=circulatingMarketCap(亿)
 */
function parseTencentQuotes(text: string, _requestedSymbols: string[]): StockQuote[] {
  const lines = text.split('\n').filter(l => l.trim().startsWith('v_'))
  const results: StockQuote[] = []

  for (const line of lines) {
    const m = line.match(/v_([a-z0-9]+)="([^"]+)"/)
    if (!m) continue
    const code = m[1]          // sh600519
    const t = m[2].split('~')

    const name = t[1] || ''
    const price = parseFloat(t[3]) || 0
    const prevClose = parseFloat(t[4]) || 0
    const open = parseFloat(t[5]) || 0
    const volume = (parseInt(t[6]) || 0) * 100        // 手→股
    const change = parseFloat(t[31]) || 0
    const changePercent = parseFloat(t[32]) || 0
    const high = parseFloat(t[33]) || 0
    const low = parseFloat(t[34]) || 0
    const amount = (parseFloat(t[37]) || 0) * 10000   // 万元→元
    const turnover = parseFloat(t[38]) || 0
    const amplitude = parseFloat(t[43]) || (prevClose > 0 ? ((high - low) / prevClose) * 100 : 0)
    const marketCap = parseFloat(t[44]) || 0          // 总市值（亿元）

    results.push({
      code,
      name,
      price,
      change,
      changePercent,
      volume,
      amount,
      high,
      low,
      open,
      prevClose,
      turnover,
      amplitude,
      marketCap,
      timestamp: Date.now(),
    })
  }
  return results.filter(q => q.price > 0)
}

// ============================================================
// 2. K 线数据（后端代理 → 腾讯 fqkline 接口）
// ============================================================

/**
 * 获取日 K 线数据（前复权）
 * 走后端 /api/kline 代理，后端直连腾讯 web.ifzq.gtimg.cn
 * （东方财富 push2his.eastmoney.com 在当前网络环境不可达）
 */
export async function fetchKlines(symbol: string, limit = 80, retries = 2): Promise<KlineBar[]> {
  const API = 'http://localhost:3001/api/kline'

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const url = `${API}?symbol=${encodeURIComponent(symbol)}&limit=${limit}`
      const resp = await fetch(url, { signal: AbortSignal.timeout(30000) })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data = await resp.json()
      return (data.klines || []).filter((b: KlineBar) => b.close > 0)
    } catch (e) {
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)))
      } else {
        console.warn(`K线获取失败(${symbol}):`, (e as Error).message)
        return []
      }
    }
  }
  return []
}

// ============================================================
// 3. 股票搜索（腾讯 smartbox）
// ============================================================

export interface SearchResult {
  code: string
  name: string
  market: 'sh' | 'sz' | 'bj'
}

export async function searchStocks(keyword: string): Promise<SearchResult[]> {
  if (!keyword.trim()) return []

  // 方案1：走后端代理（支持中文搜索）
  try {
    const url = `http://localhost:3001/api/search?keyword=${encodeURIComponent(keyword)}`
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = await resp.json()
    return (data.results || []).map((it: any) => ({
      code: it.code,
      name: it.name,
      market: it.market,
    }))
  } catch (e) {
    console.warn('后端搜索失败，尝试前端直连:', e)
  }

  // 方案2：前端直连 smartbox（仅 ASCII 关键词有效）
  try {
    const isAscii = /^[\x00-\x7F]+$/.test(keyword)
    if (isAscii) {
      const url = `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(keyword)}&t=gp`
      const resp = await fetch(url, { signal: AbortSignal.timeout(8000) })
      const buf = await resp.arrayBuffer()
      const rawText = new TextDecoder('gbk').decode(buf)
      const m = rawText.match(/v_hint="([^"]*)"/)
      if (m && m[1] !== 'N') {
        const decoded = m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16))
        )
        const items = decoded.split('^').filter(Boolean)
        const results = items.map(item => {
          const parts = item.split('~')
          const code = parts[1] || ''
          const name = parts[2] || ''
          const mkt = code.startsWith('6') ? 'sh' : code.startsWith('8') || code.startsWith('4') ? 'bj' : 'sz'
          return { code: `${mkt}${code}`, name, market: mkt } as SearchResult
        }).filter(r => r.code.length > 2)
        if (results.length > 0) return results
      }
    }
  } catch (e2) {
    console.warn('前端直连搜索也失败:', e2)
  }

  return []
}

// ============================================================
// 4. 股票列表（腾讯行情接口，获取沪深全部代码）
// ============================================================

/**
 * 获取上证 + 深证全部股票代码列表
 * 通过东方财富 API 获取更完整的列表
 */
export async function fetchStockList(market: 'sh' | 'sz' | 'all' = 'all'): Promise<{ code: string; name: string }[]> {
  const results: { code: string; name: string }[] = []

  try {
    // 使用东方财富获取沪深 A 股列表
    const url = 'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=5000&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23&fields=f12,f14'
    const resp = await fetch(url, { signal: AbortSignal.timeout(30000) })
    const data = await resp.json()
    const stocks = data?.data?.diff || []
    for (const s of stocks) {
      const code = s.f12 as string
      const name = s.f14 as string
      const m = code.startsWith('6') ? 'sh' : 'sz'
      results.push({ code: `${m}${code}`, name })
    }
  } catch (e) {
    console.warn('获取股票列表失败:', e)
  }

  // 按市场过滤
  if (market === 'sh') return results.filter(s => s.code.startsWith('sh'))
  if (market === 'sz') return results.filter(s => s.code.startsWith('sz'))
  return results
}

// ============================================================
// 工具函数
// ============================================================

export function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ============================================================
// 卖出上下文数据
// ============================================================

const API_BASE = '/api'

/** 获取卖出决策辅助数据（大盘、板块、资金流） */
export async function fetchSellContext(codes: string[]) {
  try {
    const resp = await fetch(`${API_BASE}/sell/context`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codes }),
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    return await resp.json()
  } catch (e) {
    console.warn('[SellContext] 获取失败:', e)
    return null
  }
}
