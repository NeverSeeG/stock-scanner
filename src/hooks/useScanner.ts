import { useEffect, useRef, useState, useCallback } from 'react'
import {
  calcBoll, calcENE, calcRSI, calcMA60Slope, calcMA20Slope, getTrendLabel,
  calcAvgAmplitude, calcMA5Volume, selectENEParams, calcSignalScore, checkBuySignal,
  calcPriceTargets, checkSellConditions, calcSellScore,
} from '@/lib/strategy'
import { fetchQuotes, fetchKlines, searchStocks, fetchSellContext } from '@/lib/stockApi'
import { fetchAllAStocks } from '@/lib/allStocks'
import type { StrategySignal, TradeRecord, ScanStatus, SellAlert, StockItem, StockQuote, MarketFilter, LookupResult, SellContextData } from '@/types'

const KLINE_CACHE_TTL = 10 * 60 * 1000 // K线缓存 10 分钟（仅单股查询使用）
const HOLDING_MONITOR_INTERVAL = 30000 // 持仓监控 30 秒

// ---- 持久化存储（优先使用后端 API，fallback 到 localStorage） ----
const STORAGE_KEY = 'boll_ene_trades'
const API_BASE = 'http://localhost:3001/api/trades'

async function loadTradesFromServer(): Promise<{ data: TradeRecord[]; fromServer: boolean }> {
  try {
    const resp = await fetch(API_BASE)
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = await resp.json()
    if (!Array.isArray(data)) return { data: [], fromServer: true }
    return { data: data.map((t: TradeRecord) => ({
      ...t,
      currentPrice: t.currentPrice || t.buyPrice,
      profitPercent: t.profitPercent || 0,
      peakPrice: t.peakPrice || t.buyPrice,
      daysHeld: t.status === 'holding'
        ? Math.floor((Date.now() - t.buyTime) / (1000 * 60 * 60 * 24))
        : t.daysHeld,
    })), fromServer: true }
  } catch {
    // 后端不可用时 fallback 到 localStorage
    return { data: loadTradesFromLocal(), fromServer: false }
  }
}

async function saveTradesToServer(trades: TradeRecord[]): Promise<boolean> {
  try {
    const resp = await fetch(API_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trades),
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    // 同时备份到 localStorage
    saveTradesToLocal(trades)
    return true
  } catch {
    // 后端不可用时 fallback 到 localStorage
    saveTradesToLocal(trades)
    return false
  }
}

function loadTradesFromLocal(): TradeRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const data = JSON.parse(raw)
    if (!Array.isArray(data)) return []
    return data.map((t: TradeRecord) => ({
      ...t,
      currentPrice: t.currentPrice || t.buyPrice,
      profitPercent: t.profitPercent || 0,
      peakPrice: t.peakPrice || t.buyPrice,
      daysHeld: t.status === 'holding'
        ? Math.floor((Date.now() - t.buyTime) / (1000 * 60 * 60 * 24))
        : t.daysHeld,
    }))
  } catch {
    return []
  }
}

function saveTradesToLocal(trades: TradeRecord[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trades))
  } catch (e) {
    console.warn('localStorage 备份失败:', e)
  }
}

function generateId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

/**
 * 行情级快速筛选 + 简化评分（仅行情数据，不请求 K 线）
 *
 * 过滤规则：
 * - 价格 <= 0 或 > 500（过滤异常价格）
 * - 振幅 < 1%（僵尸股）
 * - 涨跌幅极端（>9.5%涨停或 <-9.5%跌停，排除追高/抄底）
 * - 成交量极小（流动性不足）
 *
 * 评分规则（基于行情数据）：
 * - 振幅 3-7% 最理想（+30分）
 * - 涨跌幅 -3% ~ +2%（回调/低位）最理想（+25分）
 * - 换手率 2-10% 活跃（+15分）
 * - 成交量 > 50万手 流动性好（+10分）
 * - 涨跌幅正向（趋势向好）（+10分）
 * - 基础分 10 分
 */
function quickFilter(quote: StockQuote): { pass: boolean; reason?: string; score?: number } {
  if (quote.price <= 0 || quote.price > 500) {
    return { pass: false, reason: '价格异常' }
  }

  // 计算日内振幅
  let amplitude = 0
  if (quote.high > 0 && quote.low > 0 && quote.prevClose > 0) {
    amplitude = ((quote.high - quote.low) / quote.prevClose) * 100
    if (amplitude < 1.0) {
      return { pass: false, reason: `振幅过低(${amplitude.toFixed(1)}%)` }
    }
  }

  // 过滤涨停/跌停（没机会买入/买入风险大）
  if (Math.abs(quote.changePercent) > 9.5) {
    return { pass: false, reason: '涨跌停板' }
  }

  // 过滤成交量极小（没流动性）
  if (quote.volume < 10000) {
    return { pass: false, reason: '流动性不足' }
  }

  // ---- 简化评分（仅基于行情数据） ----
  let score = 0  // 基础分 0，只有真正符合条件的才能拿分

  // 振幅评分：3-7% 最理想
  if (amplitude >= 3 && amplitude <= 7) score += 30
  else if (amplitude >= 2 && amplitude <= 10) score += 20
  else if (amplitude >= 1) score += 10

  // 涨跌幅评分：轻微回调或低位最理想
  const cp = quote.changePercent
  if (cp >= -3 && cp <= 2) score += 30
  else if (cp >= -5 && cp <= 5) score += 20
  else if (cp > 5) score += 5

  // 换手率评分
  if (quote.turnover && quote.turnover > 0) {
    if (quote.turnover >= 2 && quote.turnover <= 10) score += 20
    else if (quote.turnover >= 1 && quote.turnover <= 20) score += 10
  }

  // 成交量评分
  if (quote.volume >= 500000) score += 15
  else if (quote.volume >= 100000) score += 5

  // 涨跌幅正向加分
  if (cp > 0) score += 5

  return { pass: true, score }
}

export function useScanner() {
  const [scanStatus, setScanStatus] = useState<ScanStatus>({
    isScanning: false,
    lastScanTime: 0,
    scannedCount: 0,
    totalStocks: 0,
    signals: [],
    scanPhase: 1,
  })
  const [trades, setTrades] = useState<TradeRecord[]>([])
  const [tradesLoaded, setTradesLoaded] = useState(false)
  const [scanLog, setScanLog] = useState<string[]>([])
  const [sellAlerts, setSellAlerts] = useState<SellAlert[]>([])
  const [allStocks, setAllStocks] = useState<StockItem[]>([])
  const [stockPoolLoaded, setStockPoolLoaded] = useState(false)
  const [market, setMarket] = useState<MarketFilter>('all')
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [scanResult, setScanResult] = useState<{ totalScanned: number; matchedCount: number } | null>(null)
  const [allQuotes, setAllQuotes] = useState<StockQuote[]>([])

  const holdingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const initialLoadFromServer = useRef(false)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const klineCache = useRef<Map<string, { bars: any[], ts: number }>>(new Map())  // 仅用于单股查询
  const tradesRef = useRef<TradeRecord[]>([])
  tradesRef.current = trades

  const addLog = useCallback((msg: string) => {
    setScanLog(prev => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev].slice(0, 200))
  }, [])

  // ---- 手动加载股票池 ----
  const loadStockPool = useCallback(async (targetMarket?: MarketFilter) => {
    const m = targetMarket ?? market

    // 取消之前的加载请求
    if (abortRef.current) {
      abortRef.current.abort()
    }
    const controller = new AbortController()
    abortRef.current = controller

    const marketLabel = m === 'sh' ? '上证' : m === 'sz' ? '深证' : '全市场'
    setStockPoolLoaded(false)
    setAllStocks([])
    addLog(`正在加载${marketLabel} A 股列表（已剔除 ST/退市）...`)
    try {
      const stocks = await fetchAllAStocks(m, 5000, controller.signal)
      if (controller.signal.aborted) return // 已被取消
      if (stocks.length > 0) {
        setAllStocks(stocks)
        setStockPoolLoaded(true)
        addLog(`✅ 已加载${marketLabel} ${stocks.length} 只股票（已剔除 ST/退市）`)
        setScanStatus(prev => ({ ...prev, totalStocks: stocks.length }))
      } else {
        addLog(`⚠️ ${marketLabel}加载失败，请检查网络后重试`)
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        addLog(`🛑 ${marketLabel}加载已取消（切换市场）`)
        return
      }
      addLog(`⚠️ ${marketLabel}加载失败，请检查网络后重试`)
      console.warn(e)
    }
  }, [market, addLog])

  // ---- 切换市场时清除 K 线缓存，并重新加载 ----
  const switchMarket = useCallback((newMarket: MarketFilter) => {
    if (newMarket === market) return
    // 清除 K 线缓存（不同市场股票不同）
    klineCache.current.clear()
    // 清除信号 + 标记未加载
    setScanStatus(prev => ({ ...prev, signals: [], isScanning: false, scanPhase: 1 }))
    setStockPoolLoaded(false)
    setAllStocks([])
    setMarket(newMarket)
    addLog(`🔄 切换市场: ${newMarket === 'sh' ? '上证' : newMarket === 'sz' ? '深证' : '全市场'}`)
    // 自动加载新市场的股票池
    loadStockPool(newMarket)
  }, [market, addLog, loadStockPool])

  /**
   * K 线精筛（第二阶段）
   * 对通过快筛的候选股做完整策略计算
   */
  const scanOneStock = useCallback(async (
    code: string,
    name: string,
    currentPrice: number,
    volume: number,
  ): Promise<StrategySignal | null> => {
    try {
      // K 线缓存
      const cached = klineCache.current.get(code)
      let bars = cached?.bars
      if (!bars || Date.now() - (cached?.ts ?? 0) > KLINE_CACHE_TTL) {
        bars = await fetchKlines(code, 80)
        if (bars.length < 25) return null
        klineCache.current.set(code, { bars, ts: Date.now() })
      }

      const liveBars = [...bars.slice(0, -1), {
        ...bars[bars.length - 1],
        close: currentPrice,
      }]

      // ---- 深度优化指标计算 ----
      const ma20Slope = calcMA20Slope(liveBars)
      const ma60Slope = calcMA60Slope(liveBars)
      const trend = getTrendLabel(ma20Slope, ma60Slope)
      const avgAmplitude = calcAvgAmplitude(liveBars)
      // ⚠️ K线 volume 是手，但 quote.volume 已×100变成股 → 先归一化到手
      const quoteVolInShou = volume > 0 ? Math.round(volume / 100) : 0
      const todayVol = quoteVolInShou > 0 ? quoteVolInShou : (bars[bars.length - 1]?.volume || 0)
      const ma5Vol = calcMA5Volume(liveBars)
      const volumeRatio = ma5Vol > 0 ? todayVol / ma5Vol : 1

      // ---- 成交量过滤（抄底版：缩量至支撑是正常现象，不直接过滤） ----
      if (todayVol > 0) {
        // 地量 < 0.3：极度缩量，过滤（< 0.5 已经在评分中-5处理，不直接杀掉）
        if (volumeRatio < 0.3) return null

        // 异常巨量 > 5.0：踩踏/对倒风险，直接过滤
        if (volumeRatio > 5.0) return null

        // RSI 30-50 + 量比 > 3.0：假跌破诱多，直接过滤
        if (volumeRatio > 3.0) {
          const closesQuick = liveBars.map((b: { close: number }) => b.close)
          const rsiQuick = calcRSI(closesQuick)
          const rsi14Quick = rsiQuick[rsiQuick.length - 1]
          if (!isNaN(rsi14Quick) && rsi14Quick >= 30 && rsi14Quick <= 50) {
            return null
          }
        }
      }

      // ---- ENE参数适配 ----
      const eneParams = selectENEParams(avgAmplitude)
      const eneArr = calcENE(liveBars, eneParams.period, eneParams.upperRatio, eneParams.lowerRatio)

      // ---- 标准指标 ----
      const bollArr = calcBoll(liveBars)
      const closes = liveBars.map((b: { close: number }) => b.close)
      const rsiArr = calcRSI(closes)

      const lastIdx = liveBars.length - 1
      const boll = bollArr[lastIdx]
      const ene = eneArr[lastIdx]
      const rsi14 = rsiArr[lastIdx]

      if (isNaN(boll.middle) || isNaN(ene.lower)) return null

      // ---- 买入信号检测 ----
      const { triggered, reason, isNearEneLower, isNearBollSupport } =
        checkBuySignal(currentPrice, boll, ene, avgAmplitude, liveBars, volumeRatio)

      if (!triggered) return null

      // ---- 信号质量评分 ----
      const { score, breakdown, positionMultiplier } = calcSignalScore({
        rsi14: isNaN(rsi14) ? 50 : rsi14,
        avgAmplitude,
        bollBandwidth: boll.bandwidth,
        volumeRatio,
        ma20Slope,
        ma60Slope,
        isNearEneLower,
        isNearBollSupport,
      })

      // 质量分 < 45 过滤（单轨支撑场景：仅ENE下轨~30分起，仅BOLL支撑~20分起，需叠加RSI/量比/趋势得分达到45）
      if (score < 45) return null

      // ---- 价格目标 ----
      const targets = calcPriceTargets(currentPrice, ma20Slope, ma60Slope)

      return {
        code,
        name,
        signal: 'buy',
        price: currentPrice,
        suggestBuyPrice: targets.suggestBuyPrice,
        suggestSellPrice: targets.sellTarget2,
        stopLossPrice: targets.stopLoss,
        bollInfo: boll,
        eneInfo: ene,
        rsi14: isNaN(rsi14) ? 50 : rsi14,
        score,
        scoreBreakdown: breakdown,
        volumeRatio,
        ma20Slope,
        ma60Slope,
        trendLabel: trend.label,
        avgAmplitude,
        eneParams: eneParams.label,
        stopLossType: targets.stopLossType,
        positionMultiplier,
        reason,
        timestamp: Date.now(),
      }
    } catch (e) {
      console.warn(`扫描${code}失败:`, e)
      return null
    }
  }, [])

  /**
   * 检查持仓卖出条件
   */
  const checkSell = useCallback((
    trade: TradeRecord,
    currentPrice: number,
    sellContext?: SellContextData | null
  ): { updatedTrade: TradeRecord; alert: SellAlert | null } => {
    if (trade.status === 'sold') return { updatedTrade: trade, alert: null }

    const profitPercent = ((currentPrice - trade.buyPrice) / trade.buyPrice) * 100
    const daysHeld = Math.floor((Date.now() - trade.buyTime) / (1000 * 60 * 60 * 24))
    const peakPrice = Math.max(trade.peakPrice, currentPrice)

    const result = checkSellConditions(
      {
        buyPrice: trade.buyPrice,
        peakPrice: trade.peakPrice,
        profitPercent: trade.profitPercent,
        sold1Third: trade.sold1Third,
        sold2Third: trade.sold2Third,
        stopLossPercent: trade.stopLossPercent || 8,
      },
      currentPrice
    )

    // ===== 计算多维度卖出评分 =====
    let sellScore: number | undefined
    let scoreBreakdown: string[] | undefined
    let extraContext: SellAlert['extraContext'] | undefined

    if (sellContext) {
      const ctx = sellContext
      // 获取个股资金流
      const fundFlow = ctx.fundFlowMap?.[trade.code]
      // 获取板块行情（根据持仓 industry 匹配）
      const stockIndustry = trade.industry || ''
      const matchedSector = stockIndustry
        ? ctx.sectorRank?.find((s: { name: string }) =>
            s.name.includes(stockIndustry) || stockIndustry.includes(s.name))
        : undefined

      const sellScoreResult = calcSellScore({
        currentPrice,
        buyPrice: trade.buyPrice,
        daysHeld,
        industry: trade.industry,
        marketScore: ctx.sentiment?.marketScore,
        fundSentiment: ctx.sentiment?.fundSentiment,
        sectorChangePercent: matchedSector?.changePercent,
        sectorFundFlowPercent: matchedSector?.mainNetInflowPercent,
        stockMainNetInflow: fundFlow?.mainNet,
        stockMainNetRatio: fundFlow?.mainNetRatio,
      })

      sellScore = sellScoreResult.score
      scoreBreakdown = sellScoreResult.breakdown

      extraContext = {
        marketScore: ctx.sentiment?.marketScore,
        sectorStrength: matchedSector
          ? `${matchedSector.name} ${matchedSector.changePercent >= 0 ? '+' : ''}${matchedSector.changePercent?.toFixed(2)}%`
          : undefined,
        sectorFundFlow: matchedSector?.mainNetInflowPercent != null
          ? `${matchedSector.mainNetInflowPercent >= 0 ? '流入' : '流出'} ${Math.abs(matchedSector.mainNetInflowPercent).toFixed(0)}%`
          : undefined,
        mainFundFlow: fundFlow?.mainNet != null
          ? `${fundFlow.mainNet >= 0 ? '流入' : '流出'} ${(Math.abs(fundFlow.mainNet) / 1e8).toFixed(2)}亿`
          : undefined,
        marketSentiment: ctx.sentiment?.fundSentiment != null
          ? ctx.sentiment.fundSentiment < 40 ? '悲观' : ctx.sentiment.fundSentiment > 60 ? '乐观' : '中性'
          : undefined,
        technicalSignal: profitPercent >= 0
          ? `持仓盈利 ${profitPercent.toFixed(2)}%`
          : `持仓亏损 ${Math.abs(profitPercent).toFixed(2)}%`,
      }
    }

    let alert: SellAlert | null = null

    // ===== 硬止损/止盈条件（优先级最高） =====
    if (result.shouldStopLoss) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: result.stopLossReason,
        alertType: 'stop_loss',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 100,
        scoreBreakdown,
        extraContext,
      }
    } else if (result.shouldTrailingStop) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: result.trailingStopReason,
        alertType: 'trailing_stop',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 85,
        scoreBreakdown,
        extraContext,
      }
    } else if (result.shouldTakeProfitAll) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: `🎉 达到全部止盈目标 +25%！盈利 +${profitPercent.toFixed(2)}%，建议清仓！`,
        alertType: 'take_profit_all',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 95,
        scoreBreakdown,
        extraContext,
      }
    } else if (result.shouldTakeProfit2) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: `第二批止盈 +15%！建议卖出第二批（1/3），盈利 +${profitPercent.toFixed(2)}%`,
        alertType: 'take_profit_2',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 75,
        scoreBreakdown,
        extraContext,
      }
    } else if (result.shouldTakeProfit1) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: `第一批止盈 +8%！建议卖出第一批（1/3），盈利 +${profitPercent.toFixed(2)}%`,
        alertType: 'take_profit_1',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 65,
        scoreBreakdown,
        extraContext,
      }
    } else if (currentPrice >= trade.suggestSellPrice * 1.05) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: `突破 ENE 上轨，盈利 +${profitPercent.toFixed(2)}%，建议退出！`,
        alertType: 'ene_break',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 70,
        scoreBreakdown,
        extraContext,
      }
    } else if (daysHeld >= 25) {
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: `持仓 ${daysHeld} 天（超时），建议退出！盈亏 ${profitPercent >= 0 ? '+' : ''}${profitPercent.toFixed(2)}%`,
        alertType: 'timeout',
        timestamp: Date.now(),
        dismissed: false,
        sellScore: sellScore ?? 60,
        scoreBreakdown,
        extraContext,
      }
    } else if (sellScore !== undefined && sellScore >= 55) {
      // ===== 多维度综合评分达到卖出建议阈值 =====
      const desc = sellScore >= 70 ? '强烈建议卖出' : sellScore >= 60 ? '建议减仓' : '关注减仓机会'
      alert = {
        tradeId: trade.id,
        code: trade.code,
        name: trade.name,
        currentPrice,
        profitPercent,
        reason: `🤖 综合卖出评分 ${sellScore}/100（${desc}）| 盈亏 ${profitPercent >= 0 ? '+' : ''}${profitPercent.toFixed(2)}%`,
        alertType: 'sell_advisory',
        timestamp: Date.now(),
        dismissed: false,
        sellScore,
        scoreBreakdown,
        extraContext,
      }
    }

    const updatedTrade: TradeRecord = {
      ...trade,
      currentPrice,
      profitPercent,
      peakPrice,
      daysHeld,
      status: 'holding',
    }

    return { updatedTrade, alert }
  }, [])

  /**
   * 持仓卖出监控（仅扫描持仓股票行情 + 检查卖出条件）
   * 增强版：融入大盘指数、板块行情、资金流向等多维度数据
   */
  const checkHoldings = useCallback(async () => {
    const holdingTrades = tradesRef.current.filter(t => t.status === 'holding')
    if (holdingTrades.length === 0) return

    const codes = holdingTrades.map(t => t.code)
    try {
      // 并行获取行情 + 卖出上下文
      const [quotes, sellContext] = await Promise.all([
        fetchQuotes(codes),
        fetchSellContext(codes).catch(() => null),
      ])
      const quoteMap = new Map(quotes.map(q => [q.code, q]))

      const newSellAlerts: SellAlert[] = []
      const updatedTrades: TradeRecord[] = []

      for (const trade of tradesRef.current) {
        const quote = quoteMap.get(trade.code)
        if (!quote || trade.status === 'sold') {
          updatedTrades.push(trade)
          continue
        }
        const { updatedTrade, alert } = checkSell(trade, quote.price, sellContext)
        updatedTrades.push(updatedTrade)
        if (alert) {
          const existing = newSellAlerts.find(a => a.tradeId === alert.tradeId && a.alertType === alert.alertType)
          if (!existing) {
            newSellAlerts.push(alert)
            addLog(`🔔 卖出提示: ${trade.name} - ${alert.reason.slice(0, 40)}...`)
          }
        }
      }

      setTrades(updatedTrades)
      // 持久化到服务端（含 currentPrice/peakPrice 更新）
      saveTradesToServer(updatedTrades)

      if (newSellAlerts.length > 0) {
        setSellAlerts(prev => {
          const existingIds = new Set(prev.map(a => `${a.tradeId}-${a.alertType}`))
          const newOnes = newSellAlerts.filter(a => !existingIds.has(`${a.tradeId}-${a.alertType}`))
          return [...prev.filter(a => !a.dismissed || Date.now() - a.timestamp < 60000), ...newOnes]
        })
      }
    } catch (e) {
      // 持仓监控静默失败，不打断用户
      console.warn('持仓监控行情获取失败:', e)
    }
  }, [checkSell, addLog])

  /**
   * 执行一轮完整扫描：阶段1行情快筛 → 阶段2 K线精筛
   */
  const runScan = useCallback(async () => {
    const currentStocks = allStocks
    if (currentStocks.length === 0) {
      addLog('⚠️ 股票池未加载，请等待加载完成')
      return
    }
    const startTime = Date.now()
    setScanStatus(prev => ({ ...prev, isScanning: true, scannedCount: 0, totalStocks: currentStocks.length, scanPhase: 1 }))

    const marketLabel = market === 'sh' ? '上证' : market === 'sz' ? '深证' : '全市场'
    addLog(`🌐 ${marketLabel}扫描 ${currentStocks.length.toLocaleString()} 只（行情快筛 → K线精筛）...`)

    const newSignals: StrategySignal[] = []
    let allQuotesList: StockQuote[] = []
    // 候选股：{ stock, quote } 通过行情快筛
    let candidates: Array<{ stock: StockItem; quote: StockQuote }> = []

    try {
      // ====== 阶段1：行情快筛 ======
      const QUOTE_BATCH = 30
      let quickScanned = 0
      let quickPassed = 0

      for (let batchStart = 0; batchStart < currentStocks.length; batchStart += QUOTE_BATCH) {
        const batch = currentStocks.slice(batchStart, batchStart + QUOTE_BATCH)
        const symbols = batch.map(s => s.code)

        try {
          const quotes = await fetchQuotes(symbols)
          const quoteMap = new Map(quotes.map(q => [q.code, q]))

          for (const stock of batch) {
            const quote = quoteMap.get(stock.code)
            quickScanned++

            if (!quote || quote.price <= 0) continue

            // 收集所有有效行情（行情Tab展示用）
            allQuotesList.push(quote)

            const { pass } = quickFilter(quote)
            if (pass) {
              candidates.push({ stock, quote })
              quickPassed++
            }
          }
        } catch (e) {
          console.warn(`行情批次失败 (${batchStart}-${batchStart + QUOTE_BATCH}):`, e)
          quickScanned += batch.length
        }

        setScanStatus(prev => ({
          ...prev,
          scannedCount: quickScanned,
          // 阶段1进度占50%
          totalStocks: currentStocks.length,
        }))

        if (currentStocks.length > 100 && batchStart + QUOTE_BATCH < currentStocks.length) {
          await new Promise(r => setTimeout(r, 30))
        }
      }

      const phase1Ms = Date.now() - startTime
      addLog(`📊 阶段1完成: ${quickScanned.toLocaleString()}只 → 快筛通过${candidates.length}(通过率${(quickPassed / Math.max(1, quickScanned) * 100).toFixed(1)}%) ${(phase1Ms / 1000).toFixed(1)}s`)

      // ====== 阶段2：K线精筛 ======
      if (candidates.length > 0) {
        const KLINE_CONCURRENCY = 5  // K线请求并发数（东方财富限流）
        addLog(`🔬 阶段2开始: ${candidates.length} 只候选股进行K线精筛（并发${KLINE_CONCURRENCY}）...`)
        setScanStatus(prev => ({ ...prev, scanPhase: 2 }))

        let klineScanned = 0
        let klinePassed = 0

        // 分批并发处理
        for (let i = 0; i < candidates.length; i += KLINE_CONCURRENCY) {
          const chunk = candidates.slice(i, i + KLINE_CONCURRENCY)

          const results = await Promise.all(
            chunk.map(({ stock, quote }) =>
              scanOneStock(stock.code, stock.name, quote.price, quote.volume)
            )
          )

          for (const signal of results) {
            klineScanned++
            if (signal) {
              newSignals.push(signal)
              klinePassed++
            }
          }

          // 更新进度（阶段2占50%）
          setScanStatus(prev => ({
            ...prev,
            scannedCount: quickScanned + klineScanned,
            totalStocks: currentStocks.length,
          }))

          if (i + KLINE_CONCURRENCY < candidates.length) {
            // 批次间短暂延迟，避免被限流
            await new Promise(r => setTimeout(r, 200))
          }
        }

        const phase2Ms = Date.now() - startTime - phase1Ms
        addLog(`🔬 阶段2完成: ${klineScanned}只精筛 → 信号${klinePassed}个 ${(phase2Ms / 1000).toFixed(1)}s`)
      }

      // 按分数降序排列
      newSignals.sort((a, b) => b.score - a.score)

      const totalMs = Date.now() - startTime
      addLog(`✅ 全扫描完成: ${quickScanned.toLocaleString()}只→快筛${candidates.length}→精筛信号${newSignals.length} ${(totalMs / 1000).toFixed(1)}s`)
    } catch (e: any) {
      addLog(`❌ 扫描异常中断: ${e?.message || e}`)
      console.error('[扫描] 未捕获异常:', e)
    } finally {
      setScanStatus({
        isScanning: false,
        lastScanTime: Date.now(),
        scannedCount: currentStocks.length,
        totalStocks: currentStocks.length,
        signals: newSignals,
        scanPhase: 2,
      })

      setScanResult({
        totalScanned: currentStocks.length,
        matchedCount: newSignals.length,
      })

      setAllQuotes(allQuotesList)
      console.log(`[扫描] 行情数据收集完成: ${allQuotesList.length} 条，K线精筛信号: ${newSignals.length} 个`)
    }
  }, [allStocks, addLog, market, scanOneStock])

  /**
   * 启动持仓监控（3 秒间隔）
   * 仅在有持仓时有效，自动启动
   */
  const startHoldingMonitor = useCallback(() => {
    if (holdingTimerRef.current) {
      clearInterval(holdingTimerRef.current)
      holdingTimerRef.current = null
    }
    // 立即执行一次，然后每 3 秒轮询
    checkHoldings()
    holdingTimerRef.current = setInterval(checkHoldings, HOLDING_MONITOR_INTERVAL)
  }, [checkHoldings])

  const stopHoldingMonitor = useCallback(() => {
    if (holdingTimerRef.current) {
      clearInterval(holdingTimerRef.current)
      holdingTimerRef.current = null
    }
  }, [])

  const triggerScan = useCallback(() => {
    runScan()
  }, [runScan])

  const handleBuy = useCallback(async (signal: StrategySignal) => {
    // 获取股票实时价格
    let livePrice = signal.price
    try {
      const quotes = await fetchQuotes([signal.code])
      const quote = quotes.find(q => q.code === signal.code)
      if (quote && quote.price > 0) {
        livePrice = quote.price
      }
    } catch (e) {
      console.warn(`[买入] 获取实时价失败，使用信号价: ${signal.name}`, e)
    }
    const record: TradeRecord = {
      id: generateId(),
      code: signal.code,
      name: signal.name,
      buyPrice: livePrice,
      buyTime: Date.now(),
      currentPrice: livePrice,
      suggestSellPrice: signal.suggestSellPrice,
      stopLossPrice: signal.stopLossPrice,
      stopLossPercent: signal.stopLossType.includes('6%') ? 6 : 8,
      shares: 1000,
      sold1Third: false,
      sold2Third: false,
      allSold: false,
      profitPercent: 0,
      peakPrice: livePrice,
      daysHeld: 0,
      status: 'holding',
    }
    setTrades(prev => {
      const updated = [record, ...prev]
      saveTradesToServer(updated)
      return updated
    })
    addLog(`📌 买入: ${signal.name} 实时价${livePrice.toFixed(2)} 1000股 得分${signal.score}`)
  }, [addLog])

  /**
   * 单股查询：输入名称或代码，返回策略分析结果
   */
  const lookupStock = useCallback(async (keyword: string) => {
    if (!keyword.trim()) {
      setLookupResult(null)
      return
    }
    setLookupLoading(true)
    setLookupResult(null)
    addLog(`🔍 查询: "${keyword}"...`)

    try {
      // 1. 搜索股票
      const results = await searchStocks(keyword)
      if (results.length === 0) {
        addLog(`⚠️ 未找到匹配股票: "${keyword}"`)
        setLookupResult({ status: 'error', code: '', name: '', price: 0, error: `未找到匹配股票: "${keyword}"` })
        return
      }

      const match = results[0]
      addLog(`📌 匹配: ${match.name} (${match.code})`)

      // 2. 获取行情
      const quotes = await fetchQuotes([match.code])
      const quote = quotes.find(q => q.code === match.code)
      if (!quote || quote.price <= 0) {
        addLog(`⚠️ 获取 ${match.name} 行情失败`)
        setLookupResult({ status: 'error', code: match.code, name: match.name, price: 0, error: '获取行情数据失败' })
        return
      }

      // 3. 获取K线
      const bars = await fetchKlines(match.code, 80)
      if (bars.length < 25) {
        addLog(`⚠️ ${match.name}: K线数据不足（${bars.length}根），无法分析`)
        setLookupResult({
          status: 'no_signal',
          code: match.code,
          name: match.name,
          price: quote.price,
          diagnostics: {
            boll: { upper: NaN, middle: NaN, lower: NaN, bandwidth: NaN },
            ene: { upper: NaN, middle: NaN, lower: NaN },
            rsi14: NaN,
            volumeRatio: 0,
            ma60Slope: 0,
            avgAmplitude: 0,
            eneParams: '',
            score: 0,
            scoreBreakdown: [],
            failReason: `K线数据不足（仅${bars.length}根），无法进行技术分析`,
            failDetails: ['需要至少25根K线才能计算指标'],
            isNearEneLower: false,
            isNearBollSupport: false,
            eneLowerPrice: 0,
            bollLowerPrice: 0,
            bollMiddlePrice: 0,
          },
        })
        return
      }

      const currentPrice = quote.price
      const volume = quote.volume

      const liveBars = [...bars.slice(0, -1), { ...bars[bars.length - 1], close: currentPrice }]

      // 4. 计算所有指标
      const ma20Slope = calcMA20Slope(liveBars)
      const ma60Slope = calcMA60Slope(liveBars)
      const trend = getTrendLabel(ma20Slope, ma60Slope)
      const avgAmplitude = calcAvgAmplitude(liveBars)
      // ⚠️ K线 volume 是手，但 quote.volume 已×100变成股 → 归一化到手
      const quoteVolInShou = volume > 0 ? Math.round(volume / 100) : 0
      const todayVol = quoteVolInShou > 0 ? quoteVolInShou : (bars[bars.length - 1]?.volume || 0)
      const ma5Vol = calcMA5Volume(liveBars)
      const volumeRatio = ma5Vol > 0 ? todayVol / ma5Vol : 1

      const eneParams = selectENEParams(avgAmplitude)
      const eneArr = calcENE(liveBars, eneParams.period, eneParams.upperRatio, eneParams.lowerRatio)
      const bollArr = calcBoll(liveBars)
      const closes = liveBars.map((b: { close: number }) => b.close)
      const rsiArr = calcRSI(closes)

      const lastIdx = liveBars.length - 1
      const boll = bollArr[lastIdx]
      const ene = eneArr[lastIdx]
      const rsi14 = rsiArr[lastIdx]

      // 5. 检查买入信号
      const { triggered, reason, isNearEneLower, isNearBollSupport } =
        checkBuySignal(currentPrice, boll, ene, avgAmplitude, liveBars, volumeRatio)

      // 6. 计算评分
      const { score, breakdown, positionMultiplier } = calcSignalScore({
        rsi14: isNaN(rsi14) ? 50 : rsi14,
        avgAmplitude,
        bollBandwidth: boll.bandwidth,
        volumeRatio,
        ma20Slope,
        ma60Slope,
        isNearEneLower,
        isNearBollSupport,
      })

      // 7. 构建诊断信息
      const diag = {
        boll,
        ene,
        rsi14: isNaN(rsi14) ? 50 : rsi14,
        volumeRatio,
        ma60Slope,
        avgAmplitude,
        eneParams: eneParams.label,
        score,
        scoreBreakdown: breakdown,
        isNearEneLower,
        isNearBollSupport,
        eneLowerPrice: ene.lower,
        bollLowerPrice: boll.lower,
        bollMiddlePrice: boll.middle,
        failReason: '',
        failDetails: [] as string[],
      }

      if (triggered && score >= 45) {
        // 有买入信号
        const targets = calcPriceTargets(currentPrice, ma20Slope, ma60Slope)
        const signal: StrategySignal = {
          code: match.code,
          name: match.name,
          signal: 'buy',
          price: currentPrice,
          suggestBuyPrice: targets.suggestBuyPrice,
          suggestSellPrice: targets.sellTarget2,
          stopLossPrice: targets.stopLoss,
          bollInfo: boll,
          eneInfo: ene,
          rsi14: diag.rsi14,
          score,
          scoreBreakdown: breakdown,
          volumeRatio,
          ma20Slope,
          ma60Slope,
          trendLabel: trend.label,
          avgAmplitude,
          eneParams: eneParams.label,
          stopLossType: targets.stopLossType,
          positionMultiplier,
          reason,
          timestamp: Date.now(),
        }
        addLog(`✅ ${match.name}: 符合买入策略! 得分${score} ${reason}`)
        setLookupResult({ status: 'signal', signal, code: match.code, name: match.name, price: currentPrice })
      } else {
        // 无买入信号 → 构建失败原因
        const failDetails: string[] = []

        if (!triggered) {
          if (reason) {
            failDetails.push(`❌ 未触发买入信号: ${reason}`)
          } else {
            failDetails.push('❌ 未触发买入信号（价格不在ENE下轨/布林支撑区域）')
          }
          // 具体价格位置分析
          const distToEneLower = ene.lower > 0 ? ((currentPrice - ene.lower) / ene.lower * 100) : 0
          const distToBollLower = boll.lower > 0 ? ((currentPrice - boll.lower) / boll.lower * 100) : 0
          if (distToEneLower > 3) {
            failDetails.push(`  └ 当前价距ENE下轨${ene.lower.toFixed(2)}还有${distToEneLower.toFixed(1)}%（需在±3%内）`)
          }
          if (distToBollLower > 6) {
            failDetails.push(`  └ 当前价距布林下轨${boll.lower.toFixed(2)}还有${distToBollLower.toFixed(1)}%（需在±6%内）`)
          }
        }

        if (score < 45) {
          failDetails.push(`❌ 信号质量评分${score}分（需≥45分）`)
          // 列出扣分项
          for (const item of breakdown) {
            if (item.startsWith('❌') || item.startsWith('⚠️') || item.startsWith('📉')) {
              failDetails.push(`  └ ${item}`)
            }
          }
        }

        // 成交量问题
        if (volumeRatio < 0.5 && todayVol > 0) {
          failDetails.push(`❌ 严重缩量（量比${volumeRatio.toFixed(1)}x），市场关注度低`)
        }

        // 振幅问题
        if (avgAmplitude < 1 && avgAmplitude > 0) {
          failDetails.push(`❌ 振幅仅${avgAmplitude.toFixed(1)}%，无交易价值`)
        }

        const failReason = triggered
          ? `信号已触发但质量不足（${score}分<45分），不建议买入`
          : `未触发买入信号，当前价格不在策略买入区域`

        diag.failReason = failReason
        diag.failDetails = failDetails

        addLog(`❌ ${match.name}: ${failReason}`)
        setLookupResult({
          status: 'no_signal',
          code: match.code,
          name: match.name,
          price: currentPrice,
          diagnostics: diag,
        })
      }
    } catch (e) {
      addLog(`⚠️ 查询失败: "${keyword}"`)
      console.warn(e)
      setLookupResult({ status: 'error', code: '', name: '', price: 0, error: String(e) })
    } finally {
      setLookupLoading(false)
    }
  }, [addLog])

  const handleManualSell = useCallback((tradeId: string) => {
    setTrades(prev => {
      const updated = prev.map(t => {
        if (t.id !== tradeId || t.status === 'sold') return t
        // 如果已有分批卖出，剩余仓位 = 1000 - 已卖股数
        const soldShares = (t.sold1Third ? 333 : 0) + (t.sold2Third ? 333 : 0)
        const remainingShares = (t.shares || 1000) - soldShares
        const remainingProfit = (t.currentPrice - t.buyPrice) * remainingShares
        addLog(`✋ 卖出: ${t.name} 剩余${remainingShares}股 盈亏=¥${remainingProfit.toFixed(0)} (${t.profitPercent.toFixed(2)}%)`)
        return {
          ...t,
          status: 'sold' as const,
          sellPrice: t.currentPrice,
          sellTime: Date.now(),
          sellReason: '手动卖出',
        }
      })
      saveTradesToServer(updated)
      return updated
    })
    setSellAlerts(prev => prev.filter(a => a.tradeId !== tradeId))
  }, [addLog])

  const handleSell1Third = useCallback((tradeId: string) => {
    setTrades(prev => {
      const updated = prev.map(t => {
        if (t.id !== tradeId || t.sold1Third) return t
        const sharesPerTranche = Math.floor((t.shares || 1000) / 3)
        const profit1 = (t.currentPrice - t.buyPrice) * sharesPerTranche
        addLog(`📤 第一批止盈: ${t.name} +8% 卖出${sharesPerTranche}股 盈亏=¥${profit1.toFixed(0)}`)
        return { ...t, sold1Third: true, sellPrice1: t.currentPrice, sellTime1: Date.now() }
      })
      saveTradesToServer(updated)
      return updated
    })
    setSellAlerts(prev => prev.filter(a => !(a.tradeId === tradeId && a.alertType === 'take_profit_1')))
  }, [addLog])

  const handleSell2Third = useCallback((tradeId: string) => {
    setTrades(prev => {
      const updated = prev.map(t => {
        if (t.id !== tradeId || t.sold2Third) return t
        const sharesPerTranche = Math.floor((t.shares || 1000) / 3)
        const profit2 = (t.currentPrice - t.buyPrice) * sharesPerTranche
        addLog(`📤 第二批止盈: ${t.name} +15% 卖出${sharesPerTranche}股 盈亏=¥${profit2.toFixed(0)}`)
        return { ...t, sold2Third: true, sellPrice2: t.currentPrice, sellTime2: Date.now() }
      })
      saveTradesToServer(updated)
      return updated
    })
    setSellAlerts(prev => prev.filter(a => !(a.tradeId === tradeId && a.alertType === 'take_profit_2')))
  }, [addLog])

  const dismissSellAlert = useCallback((alertId: string) => {
    setSellAlerts(prev => prev.map(a =>
      a.tradeId === alertId.split('-')[0] ? { ...a, dismissed: true } : a
    ))
  }, [])

  const confirmSellFromAlert = useCallback((alert: SellAlert) => {
    handleManualSell(alert.tradeId)
  }, [handleManualSell])

  // 初始化：从后端加载交易记录
  useEffect(() => {
    loadTradesFromServer().then(({ data, fromServer }) => {
      initialLoadFromServer.current = fromServer
      setTrades(data)
      setTradesLoaded(true)
      if (data.length > 0) {
        addLog(`📂 已加载 ${data.length} 条交易记录`)
      } else if (!fromServer) {
        addLog(`⚠️ 无法连接服务器，使用本地缓存（可能为空）`)
      }
    })
  }, [])  // 仅首次加载

  // 持久化：trades 变化时保存到后端（跳过初始加载阶段）
  useEffect(() => {
    if (!tradesLoaded) return  // 等待首次加载完成，避免覆盖服务端数据
    // 关键防护：如果初始加载时服务器不可用且数据为空，禁止保存（防止覆盖服务端真实数据）
    if (!initialLoadFromServer.current && trades.length === 0) {
      addLog(`⛔ 阻止空数据覆盖：初始加载来源于本地缓存且为空，跳过服务端保存`)
      return
    }
    saveTradesToServer(trades)
  }, [trades, tradesLoaded])

  // 清理定时器
  useEffect(() => {
    return () => {
      if (holdingTimerRef.current) clearInterval(holdingTimerRef.current)
    }
  }, [])

  // 持仓变化时自动启停监控
  const hasHolding = trades.some(t => t.status === 'holding')
  useEffect(() => {
    if (hasHolding) {
      startHoldingMonitor()
    } else {
      stopHoldingMonitor()
    }
  }, [hasHolding, startHoldingMonitor, stopHoldingMonitor])

  const activeSellAlerts = sellAlerts.filter(a => !a.dismissed)

  return {
    scanStatus,
    trades,
    scanLog,
    sellAlerts: activeSellAlerts,
    stockPoolLoaded,
    market,
    switchMarket,
    loadStockPool,
    triggerScan,
    hasHolding,
    lookupStock,
    lookupResult,
    lookupLoading,
    scanResult,
    allQuotes,
    handleBuy,
    handleManualSell,
    handleSell1Third,
    handleSell2Third,
    dismissSellAlert,
    confirmSellFromAlert,
  }
}
