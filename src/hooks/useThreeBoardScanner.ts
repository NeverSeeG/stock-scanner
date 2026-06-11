/**
 * 「三板递增量」策略扫描 Hook
 *
 * 复用现有的行情/K线 API 和股票池加载逻辑，
 * 独立管理三板策略的信号、交易记录、持仓监控。
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import { fetchQuotes, fetchKlines, searchStocks } from '@/lib/stockApi'
import { fetchAllAStocks } from '@/lib/allStocks'
import { analyzeThreeBoard, predictFourBoardAI, type ThreeBoardSignal } from '@/lib/threeBoard'
import type { StockItem } from '@/types'

// ---- 三板策略交易记录（独立于 BOLL+ENE） ----
export interface TBRecord {
  id: string
  code: string
  name: string
  buyPrice: number
  buyTime: number
  currentPrice: number
  stopLossPrice: number
  targetPrice1: number
  targetPrice2: number
  shares: number        // 买入股数（默认1000）
  profitPercent: number
  peakPrice: number
  daysHeld: number
  maxHoldingDays: number
  status: 'holding' | 'sold'
  sellPrice?: number
  sellTime?: number
  sellReason?: string
  signalScore: number  // 买入时的信号评分
  volRatio: number     // 买入时的 V3/V1
}

const HOLDING_MONITOR_INTERVAL = 30000  // 持仓监控 30 秒

// ---- 持久化 ----
const TB_STORAGE_KEY = 'three_board_trades'
const TB_API_BASE = 'http://localhost:3001/api/trades/three-board'

async function loadTradesFromServer(): Promise<{ data: TBRecord[]; fromServer: boolean }> {
  try {
    const resp = await fetch(TB_API_BASE)
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = await resp.json()
    return { data: Array.isArray(data) ? data : [], fromServer: true }
  } catch {
    // fallback to localStorage
    try {
      const raw = localStorage.getItem(TB_STORAGE_KEY)
      return { data: raw ? JSON.parse(raw) : [], fromServer: false }
    } catch { return { data: [], fromServer: false } }
  }
}

function saveTradesLocal(trades: TBRecord[]) {
  try {
    localStorage.setItem(TB_STORAGE_KEY, JSON.stringify(trades))
  } catch { /* ignore */ }
}

async function saveTradesToServer(trades: TBRecord[]): Promise<void> {
  saveTradesLocal(trades)
  try {
    await fetch(TB_API_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trades),
    })
  } catch { /* server unavailable, localStorage fallback */ }
}

// ---- Hook ----
export function useThreeBoardScanner() {
  // 股票池
  const [stockPool, setStockPool] = useState<StockItem[]>([])
  const [poolLoaded, setPoolLoaded] = useState(false)
  const [poolLoading, setPoolLoading] = useState(false)
  const [market, setMarket] = useState<'all' | 'sh' | 'sz'>('all')

  // 扫描状态
  const [isScanning, setIsScanning] = useState(false)
  const [scannedCount, setScannedCount] = useState(0)
  const [totalStocks, setTotalStocks] = useState(0)
  const [signals, setSignals] = useState<ThreeBoardSignal[]>([])

  // 交易记录
  const [trades, setTrades] = useState<TBRecord[]>([])
  const [tradesLoaded, setTradesLoaded] = useState(false)

  // 日志
  const [scanLog, setScanLog] = useState<string[]>([])

  // 单股查询
  const [lookupSignal, setLookupSignal] = useState<ThreeBoardSignal | null>(null)
  const [lookupLoading, setLookupLoading] = useState(false)

  // 扫描阶段
  const [scanPhase, setScanPhase] = useState<1 | 2>(1)

  // 扫描结果通知
  const [scanResult, setScanResult] = useState<{ totalScanned: number; matchedCount: number } | null>(null)

  // Refs
  const abortRef = useRef<AbortController | null>(null)
  const holdingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const tradesRef = useRef(trades)
  tradesRef.current = trades

  const addLog = useCallback((msg: string) => {
    setScanLog(prev => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev.slice(0, 199)])
  }, [])

  // 跟踪初始加载来源：防止服务器不可用时用空 localStorage 覆盖服务端数据
  const initialLoadFromServer = useRef(false)

  // 初始化加载交易记录
  useEffect(() => {
    loadTradesFromServer().then(({ data: saved, fromServer }) => {
      initialLoadFromServer.current = fromServer
      setTrades(saved)
      setTradesLoaded(true)
      if (saved.length > 0) {
        addLog(`📂 已加载 ${saved.length} 条三板策略交易记录`)
      } else if (!fromServer) {
        addLog(`⚠️ 无法连接服务器，使用本地缓存（可能为空）`)
      }
    })
  }, [])

  // 持久化交易记录
  useEffect(() => {
    if (!tradesLoaded) return
    // 关键防护：如果初始加载时服务器不可用且数据为空，禁止保存（防止覆盖服务端真实数据）
    if (!initialLoadFromServer.current && trades.length === 0) {
      addLog(`⛔ 阻止空数据覆盖：初始加载来源于本地缓存且为空，跳过服务端保存`)
      return
    }
    saveTradesToServer(trades)
  }, [trades, tradesLoaded])

  // ---- 加载股票池 ----
  const loadStockPool = useCallback(async () => {
    if (poolLoading) return
    setPoolLoading(true)
    addLog('📥 正在加载股票池...')

    // 取消之前的请求
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller

    try {
      const stocks = await fetchAllAStocks(market, 6000, controller.signal)
      if (controller.signal.aborted) return

      // 过滤 ST/退市
      const filtered = stocks.filter(s => !s.name.includes('ST') && !s.name.includes('退'))
      setStockPool(filtered)
      setPoolLoaded(true)
      setTotalStocks(filtered.length)
      addLog(`✅ 股票池加载完成: ${filtered.length.toLocaleString()} 只`)
    } catch (err: any) {
      if (err?.name === 'AbortError') return
      addLog(`❌ 加载股票池失败: ${err.message}`)
    } finally {
      if (!controller.signal.aborted) setPoolLoading(false)
    }
  }, [market, poolLoading])

  // 切换市场时自动重新加载
  const switchMarket = useCallback((m: 'all' | 'sh' | 'sz') => {
    if (abortRef.current) abortRef.current.abort()
    setMarket(m)
    setPoolLoaded(false)
    setStockPool([])
    setSignals([])
    setTotalStocks(0)
  }, [])

  // ---- 扫描全市场（两阶段：行情快筛 → K线精筛） ----
  const runScan = useCallback(async () => {
    if (!poolLoaded || isScanning || stockPool.length === 0) {
      addLog('⚠️ 请先加载股票池')
      return
    }

    setIsScanning(true)
    setScanPhase(1)
    setScannedCount(0)
    setSignals([])
    addLog(`🔍 开始三板策略扫描 (${stockPool.length.toLocaleString()} 只)`)
    addLog(`📋 条件: 连续3板封板 + V3>V1>V2 + 市值≥100亿`)

    let found: ThreeBoardSignal[] = []

    try {
      // ====================
      // Phase 1: 行情快筛
      // ====================
      addLog(`⚡ 阶段1/2: 行情快筛 (涨幅≥9.5%)`)
      setScanPhase(1)

      interface Candidate { code: string; name: string }
      const candidates: Candidate[] = []
      const quoteMap = new Map<string, import('@/types').StockQuote>()
      const batchSize = 50

      for (let i = 0; i < stockPool.length; i += batchSize) {
        const batch = stockPool.slice(i, i + batchSize)
        const codeList = batch.map(s => s.code)
        try {
          const quotes = await fetchQuotes(codeList)
          for (const q of quotes) {
            quoteMap.set(q.code, q)
            // 过滤 ST/退市，仅保留涨幅 ≥9.5%（接近涨停）
            if (!q.name.includes('ST') && !q.name.includes('退') && q.changePercent >= 9.5) {
              candidates.push({ code: q.code, name: q.name })
            }
          }
        } catch { /* skip failed batch */ }

        setScannedCount(Math.min(i + batchSize, stockPool.length))
        if (i + batchSize < stockPool.length) {
          await new Promise(r => setTimeout(r, 50))
        }
      }

      addLog(`📊 行情快筛完成: ${candidates.length} 只候选 (涨幅≥9.5%)`)

      if (candidates.length === 0) {
        addLog(`ℹ️ 今日无涨停候选，扫描结束`)
        setIsScanning(false)
        return
      }

      // ====================
      // Phase 2: K线精筛
      // ====================
      addLog(`🔬 阶段2/2: K线精筛 (验证三板连续+量能V3>V1>V2+市值)`)
      setScanPhase(2)
      setScannedCount(0)

      const KLINE_CONCURRENCY = 5 // 并行请求数个后端，避免打崩
      const totalCandidates = candidates.length
      let analyzed = 0

      for (let i = 0; i < totalCandidates; i += KLINE_CONCURRENCY) {
        const batch = candidates.slice(i, i + KLINE_CONCURRENCY)

        const results = await Promise.allSettled(
          batch.map(async ({ code, name }) => {
            try {
              // 拉 K 线
              const bars = await fetchKlines(code, 60)
              if (bars.length < 3) return null

              // 行情数据已有，从 Phase 1 的 quoteMap 取
              const quote = quoteMap.get(code)
              if (!quote) return null

              // 跑三板策略引擎（传入行情里的市值，单位亿）
              const signal = analyzeThreeBoard(bars, quote, code, name, quote.marketCap ?? 0)
              return signal
            } catch {
              return null
            }
          }),
        )

        for (const r of results) {
          if (r.status === 'fulfilled' && r.value) {
            found.push(r.value)
          }
        }

        analyzed += batch.length
        setScannedCount(analyzed)

        if (i + KLINE_CONCURRENCY < totalCandidates) {
          await new Promise(r => setTimeout(r, 300))
        }
      }

      // 排序：质量分高的排前面
      found.sort((a, b) => b.score - a.score)
      setSignals(found)

      // ---- AI 四板预测（异步，仅对前3只高分信号调用） ----
      if (found.length > 0) {
        addLog(`🤖 正在请求 AI 分析前 ${Math.min(3, found.length)} 只的四板概率...`)
      }
      const aiTargets = found.slice(0, 3)
      for (const sig of aiTargets) {
        try {
          // 获取该股票更多K线数据用于上下文
          const aiBars = await fetchKlines(sig.code, 60)
          const prediction = await predictFourBoardAI(sig, aiBars)
          // 更新信号
          setSignals(prev => prev.map(s => {
            if (s.code === sig.code) {
              return {
                ...s,
                fourBoardAiProb: prediction.aiProb,
                fourBoardAiReason: prediction.aiReason,
                combinedProb: prediction.combinedProb,
              }
            }
            return s
          }))
          if (prediction.aiProb !== null) {
            addLog(`🤖 ${sig.name}: AI预测四板概率 ${prediction.aiProb}% → 综合 ${prediction.combinedProb}%`)
          } else {
            addLog(`🤖 ${sig.name}: AI分析完成，使用算法概率 ${prediction.combinedProb}%`)
          }
        } catch (aiErr: any) {
          addLog(`⚠️ ${sig.name}: AI预测失败，使用算法概率`)
        }
        // 避免 API 限流
        await new Promise(r => setTimeout(r, 800))
      }

      const detailMsgs: string[] = []
      const highScore = found.filter(s => s.score >= 70)
      if (highScore.length > 0) detailMsgs.push(`高分(≥70): ${highScore.length} 只`)
      if (found.length > 0) detailMsgs.push(`最高分: ${Math.round(found[0].score)}`)
      addLog(`✅ K线精筛完成: 命中 ${found.length} 只${detailMsgs.length > 0 ? ' (' + detailMsgs.join(', ') + ')' : ''}`)

      if (found.length > 0) {
        const top = found.slice(0, 3).map(s =>
          `${s.name}(${s.score}分 V3/V1=${s.volRatio.toFixed(2)})`
        ).join(' | ')
        addLog(`🏆 TOP3: ${top}`)
      } else {
        addLog(`ℹ️ 无股票满足三板递增量策略（V3>V1>V2 量能结构不匹配或市值不足）`)
      }
    } catch (e: any) {
      addLog(`❌ 扫描异常中断: ${e?.message || e}`)
      console.error('[三板扫描] 未捕获异常:', e)
    } finally {
      setScanResult({
        totalScanned: stockPool.length,
        matchedCount: found.length,
      })
      setIsScanning(false)
    }
  }, [poolLoaded, isScanning, stockPool])

  // ---- 持仓监控 ----
  const checkHoldings = useCallback(async () => {
    const holdingTrades = tradesRef.current.filter(t => t.status === 'holding')
    if (holdingTrades.length === 0) return

    try {
      const codeList = holdingTrades.map(t => t.code)
      const quotes = await fetchQuotes(codeList)
      const quoteMap = new Map(quotes.map(q => [q.code, q]))

      let hasChanges = false
      const updated = tradesRef.current.map(t => {
        if (t.status !== 'holding') return t
        const quote = quoteMap.get(t.code)
        if (!quote) return t

        const profitPercent = ((quote.price - t.buyPrice) / t.buyPrice) * 100
        const daysHeld = Math.floor((Date.now() - t.buyTime) / (1000 * 60 * 60 * 24))
        const peakPrice = Math.max(t.peakPrice, quote.price)

        // 检查止损
        let newStatus: 'holding' | 'sold' = 'holding'
        let sellPrice: number | undefined
        let sellReason: string | undefined

        if (quote.price <= t.stopLossPrice) {
          newStatus = 'sold'
          sellPrice = quote.price
          sellReason = '止损 -8%'
        } else if (profitPercent >= 20) {
          newStatus = 'sold'
          sellPrice = quote.price
          sellReason = '达到第二止盈 +20%'
        } else if (daysHeld >= t.maxHoldingDays) {
          newStatus = 'sold'
          sellPrice = quote.price
          sellReason = `持仓期满 ${t.maxHoldingDays}天`
        }

        if (newStatus !== t.status || profitPercent !== t.profitPercent) hasChanges = true

        return {
          ...t,
          currentPrice: quote.price,
          profitPercent: Math.round(profitPercent * 100) / 100,
          daysHeld,
          peakPrice,
          status: newStatus,
          sellPrice,
          sellReason,
          sellTime: newStatus === 'sold' ? Date.now() : t.sellTime,
        }
      })

      if (hasChanges) {
        setTrades(updated)
        const soldTrades = updated.filter(t => t.status === 'sold' && t.sellReason)
        for (const t of soldTrades) {
          const pAmount = (t.sellPrice! - t.buyPrice) * (t.shares || 1000)
          const amtStr = pAmount >= 0 ? `+¥${pAmount.toFixed(0)}` : `-¥${Math.abs(pAmount).toFixed(0)}`
          addLog(`📢 ${t.name}(${t.code}): ${t.sellReason} 卖出价 ¥${t.sellPrice?.toFixed(2)} 盈亏=${amtStr} (${(t.profitPercent > 0 ? '+' : '') + t.profitPercent.toFixed(2)}%)`)
        }
      }
    } catch (err: any) {
      // 静默处理
    }
  }, [])

  // 持仓监控自动启停
  const hasHolding = trades.some(t => t.status === 'holding')

  useEffect(() => {
    if (hasHolding) {
      holdingTimerRef.current = setInterval(checkHoldings, HOLDING_MONITOR_INTERVAL)
    }
    return () => {
      if (holdingTimerRef.current) {
        clearInterval(holdingTimerRef.current)
        holdingTimerRef.current = null
      }
    }
  }, [hasHolding, checkHoldings])

  // ---- 单股查询 ----
  const lookupStock = useCallback(async (keyword: string) => {
    if (!keyword.trim()) return
    setLookupLoading(true)
    setLookupSignal(null)

    try {
      // 搜索股票
      const results = await searchStocks(keyword)
      if (results.length === 0) {
        addLog(`⚠️ 未找到股票: ${keyword}`)
        setLookupLoading(false)
        return
      }

      const stock = results[0]
      // 获取行情
      const quotes = await fetchQuotes([stock.code])
      const quote = quotes[0]
      if (!quote) {
        addLog(`⚠️ 无法获取 ${stock.name} 行情`)
        setLookupLoading(false)
        return
      }

      // 获取 K 线
      const bars = await fetchKlines(stock.code, 60)
      if (bars.length < 3) {
        addLog(`⚠️ ${stock.name} K线数据不足`)
        setLookupLoading(false)
        return
      }

      // 分析（传入行情里的市值）
      const signal = analyzeThreeBoard(bars, quote, stock.code, stock.name, quote.marketCap ?? 0)
      if (signal) {
        setLookupSignal(signal)
        addLog(`✅ ${stock.name}: ${signal.volStructure}`)

        // AI 四板预测（异步）
        try {
          addLog(`🤖 正在请求 AI 分析 ${stock.name} 的四板概率...`)
          const prediction = await predictFourBoardAI(signal, bars)
          const updated = {
            ...signal,
            fourBoardAiProb: prediction.aiProb,
            fourBoardAiReason: prediction.aiReason,
            combinedProb: prediction.combinedProb,
          }
          setLookupSignal(updated)
          if (prediction.aiProb !== null) {
            addLog(`🤖 ${stock.name}: AI预测四板概率 ${prediction.aiProb}% → 综合 ${prediction.combinedProb}%`)
          }
        } catch {
          addLog(`⚠️ ${stock.name}: AI预测超时，使用算法概率`)
        }
      } else {
        setLookupSignal(null)
        addLog(`ℹ️ ${stock.name}: 不满足三板递增量策略条件`)
      }
    } catch (err: any) {
      addLog(`❌ 查询失败: ${err.message}`)
    } finally {
      setLookupLoading(false)
    }
  }, [])

  // ---- 交易操作 ----
  const handleBuy = useCallback((signal: ThreeBoardSignal) => {
    const record: TBRecord = {
      id: `tb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      code: signal.code,
      name: signal.name,
      buyPrice: signal.suggestBuyPrice,
      buyTime: Date.now(),
      currentPrice: signal.suggestBuyPrice,
      stopLossPrice: signal.stopLossPrice,
      targetPrice1: signal.targetPrice1,
      targetPrice2: signal.targetPrice2,
      shares: 1000,
      profitPercent: 0,
      peakPrice: signal.suggestBuyPrice,
      daysHeld: 0,
      maxHoldingDays: signal.maxHoldingDays,
      status: 'holding',
      signalScore: signal.score,
      volRatio: signal.volRatio,
    }
    setTrades(prev => [...prev, record])
    addLog(`📈 记录买入: ${signal.name} ¥${signal.suggestBuyPrice.toFixed(2)} 1000股 评分${signal.score}`)
  }, [])

  const handleSell = useCallback((tradeId: string, reason: string) => {
    setTrades(prev => prev.map(t => {
      if (t.id !== tradeId) return t
      const profitAmount = (t.currentPrice - t.buyPrice) * (t.shares || 1000)
      const amountStr = profitAmount >= 0 ? `+¥${profitAmount.toFixed(0)}` : `-¥${Math.abs(profitAmount).toFixed(0)}`
      addLog(`📤 ${reason}: ${t.name} 盈亏=${amountStr} (${(t.profitPercent > 0 ? '+' : '') + t.profitPercent.toFixed(2)}%)`)
      return {
        ...t,
        status: 'sold' as const,
        sellPrice: t.currentPrice,
        sellTime: Date.now(),
        sellReason: reason,
      }
    }))
  }, [])

  return {
    // 股票池
    stockPool,
    poolLoaded,
    poolLoading,
    market,
    switchMarket,
    loadStockPool,
    // 扫描
    isScanning,
    scanPhase,
    scannedCount,
    totalStocks,
    signals,
    runScan,
    // 交易
    trades,
    hasHolding,
    handleBuy,
    handleSell,
    // 单股查询
    lookupStock,
    lookupSignal,
    lookupLoading,
    // 扫描结果
    scanResult,
    // 日志
    scanLog,
    addLog,
  }
}
