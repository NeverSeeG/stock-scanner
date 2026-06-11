/**
 * 全市场 A 股列表获取
 * 通过后端 Node 服务 (port 3001) 获取 — 后端使用 stock-sdk.getAllAShareQuotes() 拿完整列表（含名称）
 * 行情/K线/搜索 等接口直连腾讯/东方财富，股票列表仍走后端（避免浏览器 Referer 限制）
 *
 * API: GET /api/stocks?market=all|sh|sz
 */

import type { StockItem, MarketFilter } from '@/types'

const API_BASE = 'http://localhost:3001'

// 内存缓存（前端侧，避免同一次会话重复请求）
const memCache = new Map<string, { ts: number; list: StockItem[] }>()
const MEM_CACHE_TTL = 10 * 60 * 1000 // 10分钟

/**
 * 获取全部 A 股列表（按市场筛选，自动剔除 ST/退市）
 */
export async function fetchAllAStocks(
  market: MarketFilter = 'all',
  maxCount = 6000,
  signal?: AbortSignal
): Promise<StockItem[]> {
  // 1. 检查前端内存缓存
  const cacheKey = `stocks_${market}`
  const cached = memCache.get(cacheKey)
  if (cached && Date.now() - cached.ts < MEM_CACHE_TTL) {
    console.log(`[全市场] 命中内存缓存 (${market}): ${cached.list.length} 只`)
    return cached.list.slice(0, maxCount)
  }

  const marketLabel = market === 'sh' ? '上证' : market === 'sz' ? '深证' : '全市场'
  console.log(`[${marketLabel}] 开始从后端获取股票列表...`)

  try {
    const resp = await fetch(`${API_BASE}/api/stocks?market=${market}`, {
      signal: signal || AbortSignal.timeout(60000),  // 首次拉全量行情可能需要较长时间
    })
    const data = await resp.json()
    const stocks: StockItem[] = (data.stocks || [])
      .filter((s: StockItem) => !!s.code)
      .filter((s: StockItem) => {
        // 剔除688开头的科创板股票（涨跌幅20%，与主板策略不兼容）
        const codeNum = s.code.replace(/^(sh|sz|bj)/, '')
        return !codeNum.startsWith('688')
      })

    const final = stocks.slice(0, maxCount)

    // 写入前端内存缓存
    memCache.set(cacheKey, { ts: Date.now(), list: final })

    console.log(`[${marketLabel}] 加载完成: ${final.length} 只`)
    return final
  } catch (e: any) {
    if (e.name === 'AbortError') {
      console.log(`[${marketLabel}] 请求已取消`)
      return []
    }
    console.warn(`获取${marketLabel}股票列表失败:`, e)
    return []
  }
}

/**
 * 将全量股票池分成扫描批次
 * 每批 30 只
 */
export function splitScanBatches(stocks: StockItem[], batchSize = 30): StockItem[][] {
  const batches: StockItem[][] = []
  for (let i = 0; i < stocks.length; i += batchSize) {
    batches.push(stocks.slice(i, i + batchSize))
  }
  return batches
}
