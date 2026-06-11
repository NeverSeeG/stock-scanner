/**
 * BOLL(20,2) + ENE 策略计算工具（深度优化版 v3）
 *
 * 优化点:
 * 1. 分批止盈: +8%卖1/3 → +15%卖1/3 → +25%全清
 * 2. 动态跟踪止损: 盈利<8%用宽止损(8%)，盈利≥8%后收窄至4%
 * 3. 成交量过滤: 当日成交量<5日均量 跳过
 * 4. 趋势适配 v3: MA20主线（权重70%）+ MA60辅线（权重30%），双均线共振
 * 5. 标的筛选: 日均振幅3%-8%为最优，极端/低波动过滤
 * 6. 带宽自适应: <10%减仓，10%-25%正常，>25%减半
 * 7. ENE参数适配: 高波动标的用(10,13%,11%)，低波动蓝筹用(10,8%,7%)
 * 8. RSI辅助: RSI<30加分，RSI<20提升仓位至1.5倍
 */

import type { BollResult, EneResult, KlineBar } from '@/types'

/**
 * 计算简单移动平均线 SMA
 */
export function calcSMA(closes: number[], period: number): number[] {
  const result: number[] = []
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      result.push(NaN)
    } else {
      const sum = closes.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0)
      result.push(sum / period)
    }
  }
  return result
}

/**
 * 计算布林带 BOLL(20, 2)
 */
export function calcBoll(bars: KlineBar[], period = 20, multiplier = 2): BollResult[] {
  const closes = bars.map(b => b.close)
  const sma = calcSMA(closes, period)
  const result: BollResult[] = []

  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      result.push({ upper: NaN, middle: NaN, lower: NaN, bandwidth: NaN })
    } else {
      const slice = closes.slice(i - period + 1, i + 1)
      const mean = sma[i]
      const variance = slice.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / period
      const std = Math.sqrt(variance)
      const upper = mean + multiplier * std
      const lower = mean - multiplier * std
      const bandwidth = std === 0 ? 0 : ((upper - lower) / mean) * 100
      result.push({ upper, middle: mean, lower, bandwidth })
    }
  }
  return result
}

/**
 * 计算 ENE 均线包络线
 * @param bars K线数据
 * @param period MA周期
 * @param upperRatio 上轨比率
 * @param lowerRatio 下轨比率
 */
export function calcENE(
  bars: KlineBar[],
  period = 10,
  upperRatio = 0.11,
  lowerRatio = 0.09
): EneResult[] {
  const closes = bars.map(b => b.close)
  const sma = calcSMA(closes, period)
  return sma.map(ma => ({
    upper: isNaN(ma) ? NaN : ma * (1 + upperRatio),
    middle: ma,
    lower: isNaN(ma) ? NaN : ma * (1 - lowerRatio),
  }))
}

/**
 * 计算 RSI(14)
 */
export function calcRSI(closes: number[], period = 14): number[] {
  const result: number[] = new Array(closes.length).fill(NaN)
  if (closes.length < period + 1) return result

  let avgGain = 0
  let avgLoss = 0

  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1]
    if (diff > 0) avgGain += diff
    else avgLoss += Math.abs(diff)
  }
  avgGain /= period
  avgLoss /= period

  if (avgLoss === 0) {
    result[period] = 100
  } else {
    result[period] = 100 - 100 / (1 + avgGain / avgLoss)
  }

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1]
    const gain = diff > 0 ? diff : 0
    const loss = diff < 0 ? Math.abs(diff) : 0
    avgGain = (avgGain * (period - 1) + gain) / period
    avgLoss = (avgLoss * (period - 1) + loss) / period
    if (avgLoss === 0) {
      result[i] = 100
    } else {
      result[i] = 100 - 100 / (1 + avgGain / avgLoss)
    }
  }
  return result
}

/**
 * 计算 60 日均线斜率（%）
 * 斜率 = (今日MA60 - 5日前MA60) / 5日前MA60 * 100
 */
export function calcMA60Slope(bars: KlineBar[]): number {
  if (bars.length < 65) return 0
  const closes = bars.map(b => b.close)
  const ma60 = calcSMA(closes, 60)
  const lastIdx = ma60.length - 1
  const prevIdx = lastIdx - 5
  if (isNaN(ma60[lastIdx]) || isNaN(ma60[prevIdx]) || ma60[prevIdx] === 0) return 0
  return ((ma60[lastIdx] - ma60[prevIdx]) / ma60[prevIdx]) * 100
}

/**
 * 计算 20 日均线斜率（%）
 * 斜率 = (今日MA20 - 5日前MA20) / 5日前MA20 * 100
 * v3 主线：MA20 比 MA60 反应更快，作为趋势判断主线
 */
export function calcMA20Slope(bars: KlineBar[]): number {
  if (bars.length < 25) return 0
  const closes = bars.map(b => b.close)
  const ma20 = calcSMA(closes, 20)
  const lastIdx = ma20.length - 1
  const prevIdx = lastIdx - 5
  if (isNaN(ma20[lastIdx]) || isNaN(ma20[prevIdx]) || ma20[prevIdx] === 0) return 0
  return ((ma20[lastIdx] - ma20[prevIdx]) / ma20[prevIdx]) * 100
}

/**
 * 双均线趋势标签 v3
 * @returns { label, color, description }
 */
export function getTrendLabel(ma20Slope: number, ma60Slope: number): {
  label: string
  color: string
  description: string
} {
  if (ma20Slope > 0.3 && ma60Slope > 0) {
    return { label: '共振上行', color: 'text-[#f85149]', description: 'MA20+MA60双线向上' }
  }
  if (ma20Slope > 0.3 && ma60Slope <= 0) {
    return { label: '短线偏多', color: 'text-[#f0883e]', description: 'MA20上行 MA60平缓' }
  }
  if (ma20Slope > 0) {
    return { label: '趋势平缓', color: 'text-[#d29922]', description: 'MA20小幅上行' }
  }
  if (ma20Slope <= 0 && ma60Slope > 0) {
    return { label: '短线偏弱', color: 'text-[#3fb950]', description: 'MA20下行 MA60仍有支撑' }
  }
  return { label: '共振下行', color: 'text-[#3fb950]', description: 'MA20+MA60双线下行' }
}

/**
 * 计算日均振幅（%）
 * 振幅 = (当日最高 - 当日最低) / 昨日收盘 * 100
 * 返回最近20日的平均振幅
 */
export function calcAvgAmplitude(bars: KlineBar[]): number {
  if (bars.length < 22) return 0
  const n = 20
  let totalAmp = 0
  let count = 0
  for (let i = bars.length - n; i < bars.length; i++) {
    const bar = bars[i]
    const prevClose = bars[i - 1]?.close || bar.open
    if (prevClose <= 0) continue
    const amp = ((bar.high - bar.low) / prevClose) * 100
    if (amp > 0 && amp < 30) { // 过滤异常值
      totalAmp += amp
      count++
    }
  }
  return count > 0 ? totalAmp / count : 0
}

/**
 * 计算 5 日均量
 */
export function calcMA5Volume(bars: KlineBar[]): number {
  if (bars.length < 5) return 0
  const last5 = bars.slice(-6, -1) // 前5日（不含当日）
  const sum = last5.reduce((s, b) => s + b.volume, 0)
  return sum / 5
}

/**
 * 选择 ENE 参数（优化点 7）
 * 高波动标的(振幅>6%) → ENE(10, 13%, 11%)
 * 低波动蓝筹(振幅<2%) → ENE(10, 8%, 7%)
 * 正常波动 → ENE(10, 11%, 9%)
 */
export function selectENEParams(avgAmplitude: number): {
  period: number
  upperRatio: number
  lowerRatio: number
  label: string
} {
  if (avgAmplitude > 6) {
    return { period: 10, upperRatio: 0.13, lowerRatio: 0.11, label: '高波动(13%/11%)' }
  }
  if (avgAmplitude < 2) {
    return { period: 10, upperRatio: 0.08, lowerRatio: 0.07, label: '低波动蓝筹(8%/7%)' }
  }
  return { period: 10, upperRatio: 0.11, lowerRatio: 0.09, label: '标准(11%/9%)' }
}

/**
 * 计算信号质量分数（优化点 1-8 综合）
 * 满分 100 分
 */
export function calcSignalScore(params: {
  rsi14: number
  avgAmplitude: number
  bollBandwidth: number
  volumeRatio: number
  ma20Slope: number
  ma60Slope: number
  isNearEneLower: boolean
  isNearBollSupport: boolean
}): { score: number; breakdown: string[]; positionMultiplier: number } {
  let score = 0
  const breakdown: string[] = []
  let positionMultiplier = 1.0

  // ---- 1. 买入信号基础分 (40分) ----
  if (params.isNearEneLower && params.isNearBollSupport) {
    score += 40
    breakdown.push('✅ 双轨共振 +40')
  } else if (params.isNearEneLower) {
    score += 25
    breakdown.push('⚠️ 仅ENE下轨 +25')
  } else if (params.isNearBollSupport) {
    score += 20
    breakdown.push('⚠️ 仅布林支撑 +20')
  }

  // ---- 2. RSI 辅助 (25分) ----
  if (params.rsi14 < 20) {
    score += 25
    positionMultiplier = 1.5
    breakdown.push('🔥 RSI<20 超卖 +25 (仓位x1.5)')
  } else if (params.rsi14 < 30) {
    score += 20
    breakdown.push('✅ RSI<30 超卖 +20')
  } else if (params.rsi14 < 40) {
    score += 10
    breakdown.push('👍 RSI<40 偏低 +10')
  } else if (params.rsi14 > 70) {
    score -= 10
    breakdown.push('⚠️ RSI>70 超买 -10')
  }

  // ---- 3. 振幅适配 (15分) ----
  if (params.avgAmplitude >= 3 && params.avgAmplitude <= 8) {
    score += 15
    breakdown.push(`✅ 振幅${params.avgAmplitude.toFixed(1)}%适中 +15`)
  } else if (params.avgAmplitude > 1 && params.avgAmplitude < 10) {
    score += 8
    breakdown.push(`⚠️ 振幅${params.avgAmplitude.toFixed(1)}%边缘 +8`)
  } else {
    score -= 15
    breakdown.push(`❌ 振幅${params.avgAmplitude.toFixed(1)}%异常 -15`)
  }

  // ---- 4. 成交量评分（7档精细分级 + RSI组合判断） ----
  const vr = params.volumeRatio
  const rsi = params.rsi14

  if (vr < 0.5) {
    // 地量在超跌筑底场景 = 抛压衰竭，只轻微扣分
    score -= 5
    positionMultiplier = Math.min(positionMultiplier, 0.3)
    breakdown.push(`⚠️ 地量${vr.toFixed(1)}x 抛压衰竭 -5 (仓位x0.3)`)
  } else if (vr < 0.8) {
    // 缩量到支撑 = 卖压衰竭，超跌反弹的经典前置信号
    score += 8
    positionMultiplier = Math.min(positionMultiplier, 0.8)
    breakdown.push(`✅ 缩量至支撑${vr.toFixed(1)}x 卖压衰竭 +8 (仓位x0.8)`)
  } else if (vr <= 1.0) {
    // 中性量能：支撑位正常
    score += 5
    positionMultiplier = Math.min(positionMultiplier, 0.8)
    breakdown.push(`⚖️ 量能中性${vr.toFixed(1)}x 支撑位正常 +5 (仓位x0.8)`)
  } else if (vr <= 1.5) {
    // 🔥 黄金区间：温和放量 = 增量资金确认
    score += 12
    breakdown.push(`🔥 黄金量比${vr.toFixed(1)}x 增量资金确认 +12`)
  } else if (vr <= 2.5) {
    // 明显放量：反弹确认
    score += 10
    breakdown.push(`✅ 放量${vr.toFixed(1)}x 反弹确认 +10`)
  } else if (vr <= 5.0) {
    // 高量比：多空激战，降低仓位
    score += 3
    positionMultiplier = Math.min(positionMultiplier, 0.5)
    breakdown.push(`⚠️ 高量比${vr.toFixed(1)}x 多空激战 +3 (仓位减半)`)
  } else {
    // > 5.0：异常巨量，踩踏/对倒风险
    score -= 10
    positionMultiplier = 0
    breakdown.push(`❌ 异常巨量${vr.toFixed(1)}x 踩踏/对倒风险 -10 (过滤)`)
  }

  // ---- RSI + 量比组合判断 ----
  // 超级信号：RSI < 20 超卖 + 放量 ≥ 1.5x → 极度超卖后的资金抄底
  if (rsi < 20 && vr >= 1.5) {
    positionMultiplier = 1.5
    breakdown.push('🔥🔥 RSI<20超卖+放量≥1.5x 超级信号 (仓位x1.5)')
  }

  // 假跌破诱多：RSI 30-50 中位 + 异常放量 > 3.0x → 可能是主力对倒出货
  if (rsi >= 30 && rsi <= 50 && vr > 3.0) {
    score -= 20
    positionMultiplier = 0
    breakdown.push('⚠️⚠️ RSI中位+异常放量 疑似假跌破诱多 -20 (过滤)')
  }

  // ---- 5. 趋势适配 (抄底版): MA20主线(10分) + MA60辅线(5分) ----
  //   BOLL+ENE 是超跌反弹策略，MA20 向下不是坏事（跌到支撑才触发）
  //   MA20 向上是加分项，MA20 向下但 RSI 偏低是超卖反弹机会
  const ma20Up = params.ma20Slope > 0
  const ma60Up = params.ma60Slope > 0

  if (ma20Up && ma60Up) {
    score += 15
    breakdown.push(`✅ 双均线共振上行 MA20:${params.ma20Slope.toFixed(2)}% MA60:${params.ma60Slope.toFixed(2)}% +15`)
  } else if (ma20Up) {
    score += 10
    breakdown.push(`🟡 MA20上行 MA20:${params.ma20Slope.toFixed(2)}% 反弹趋势良好 +10`)
  } else if (rsi < 40) {
    // MA20 向下但 RSI 偏低 → 超卖到支撑，反弹机会
    score += 5
    breakdown.push(`⚡ MA20下行+RSI${rsi.toFixed(0)} 超卖反弹窗口 +5`)
  } else {
    // MA20 向下且 RSI 不低 → 仍有下跌动能，不加分但不扣分
    breakdown.push(`📉 MA20下行 RSI${rsi.toFixed(0)} 不加分`)
  }

  // ---- 6. 带宽自适应 (加分项) ----
  if (params.bollBandwidth >= 10 && params.bollBandwidth <= 25) {
    // 正常带宽不加分（已在基础分中体现）
  } else if (params.bollBandwidth > 25) {
    score -= 5
    positionMultiplier = Math.min(positionMultiplier, 0.5)
    breakdown.push('⚠️ 带宽>25% 仓位减半 -5')
  } else if (params.bollBandwidth < 10 && !isNaN(params.bollBandwidth)) {
    score -= 5
    positionMultiplier = Math.min(positionMultiplier, 0.5)
    breakdown.push('⚠️ 带宽<10% 信号质量低 -5')
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    breakdown,
    positionMultiplier,
  }
}

/**
 * 优化策略买入条件检测（v3 深度优化版）
 * - ENE下轨 ±3%
 * - BOLL中轨/下轨 ±6%
 * - 近期支撑+放量反弹：近3日触及支撑 + 量比≥1.0 + 今日上涨
 * - 返回详细信号质量信息
 */
export function checkBuySignal(
  currentPrice: number,
  boll: BollResult,
  ene: EneResult,
  avgAmplitude: number,
  liveBars?: { close: number; low: number; high: number }[],
  volumeRatio?: number
): { triggered: boolean; reason: string; isNearEneLower: boolean; isNearBollSupport: boolean } {
  if (isNaN(boll.upper) || isNaN(ene.lower)) {
    return { triggered: false, reason: '指标数据不足', isNearEneLower: false, isNearBollSupport: false }
  }

  const eneLowerMin = ene.lower * 0.97
  const eneLowerMax = ene.lower * 1.03
  const bollLowerMin = boll.lower * 0.94
  const bollMiddleMax = boll.middle * 1.06

  let isNearEneLower = currentPrice >= eneLowerMin && currentPrice <= eneLowerMax
  let isNearBollSupport = currentPrice >= bollLowerMin && currentPrice <= bollMiddleMax

  // ---- 筑底日适配：盘中LOW触及支撑即算（收盘可能跌破） ----
  const lastBar = liveBars && liveBars.length > 0 ? liveBars[liveBars.length - 1] : null
  const low = lastBar?.low
  if (low !== undefined && low > 0) {
    if (!isNearEneLower && low >= eneLowerMin && low <= eneLowerMax) {
      isNearEneLower = true
    }
    if (!isNearBollSupport && low >= bollLowerMin && low <= bollMiddleMax) {
      isNearBollSupport = true
    }
  }

  // ---- 标的筛选：振幅 3%-8% 优先（优化点5） ----
  // 振幅<1% 直接过滤（极低波动无交易价值）
  if (avgAmplitude < 1 && avgAmplitude > 0) {
    return {
      triggered: false,
      reason: `振幅仅${avgAmplitude.toFixed(1)}%，无交易价值`,
      isNearEneLower,
      isNearBollSupport,
    }
  }

  if (isNearEneLower || isNearBollSupport) {
    const parts: string[] = []
    if (isNearEneLower) parts.push(`价格贴近ENE下轨(${ene.lower.toFixed(2)})`)
    if (isNearBollSupport) parts.push('布林带支撑区')
    return {
      triggered: true,
      reason: parts.join('，'),
      isNearEneLower,
      isNearBollSupport,
    }
  }

  // ---- 近期支撑+放量反弹触发（参考远东股份4/16、5/26形态）----
  // 筑底日不一定放量，但随后1-7天内放量反弹确认才是买入信号
  if (liveBars && liveBars.length >= 3 && volumeRatio !== undefined) {
    const recentBars = liveBars.slice(-7) // 近7天K线
    let touchedSupportRecently = false
    let touchDate = ''
    
    for (let i = 0; i < recentBars.length - 1; i++) { // 不含今天
      const bar = recentBars[i]
      const price = bar.close
      const isNearEneLowerRecent = price >= eneLowerMin && price <= eneLowerMax
      const isNearBollSupportRecent = price >= bollLowerMin && price <= bollMiddleMax
      if (isNearEneLowerRecent || isNearBollSupportRecent) {
        touchedSupportRecently = true
        touchDate = `近${recentBars.length - 1 - i}天前`
        break
      }
    }
    
    const isRebounding = liveBars.length >= 2 && 
      liveBars[liveBars.length - 1].close > liveBars[liveBars.length - 2].close
    
    if (touchedSupportRecently && volumeRatio !== undefined && volumeRatio >= 1.0 && isRebounding) {
      return {
        triggered: true,
        reason: `近期支撑+放量反弹(${touchDate}触及支撑，量比${volumeRatio.toFixed(1)}x确认)`,
        isNearEneLower: false,
        isNearBollSupport: false,
      }
    }
  }

  return {
    triggered: false,
    reason: '',
    isNearEneLower,
    isNearBollSupport,
  }
}

/**
 * 计算买卖价位（v3 深度优化版）
 * 止盈 +25%，双均线动态止损
 * MA20主线 + MA60辅线决定止损比例：
 *   共振上行(-8%) > 短线偏多(-8%) > 短线偏弱(-7%) > 共振下行(-6%)
 */
export function calcPriceTargets(
  currentPrice: number,
  ma20Slope: number,
  ma60Slope: number
): {
  suggestBuyPrice: number
  sellTarget1: number   // 第一批止盈 +8%
  sellTarget2: number   // 第二批止盈 +15%
  sellTarget3: number   // 全部止盈 +25%
  stopLoss: number      // 动态止损
  stopLossPercent: number
  stopLossType: string
} {
  // ---- 双均线动态止损 v3 ----
  let stopLossPercent: number
  let stopLossType: string
  if (ma20Slope > 0 && ma60Slope > 0) {
    stopLossPercent = 8
    stopLossType = '标准止损 -8% (MA20+MA60共振上行)'
  } else if (ma20Slope > 0) {
    stopLossPercent = 8
    stopLossType = '标准止损 -8% (MA20上行主导)'
  } else if (ma60Slope > 0) {
    stopLossPercent = 7
    stopLossType = '偏紧止损 -7% (MA20走弱 MA60支撑)'
  } else {
    stopLossPercent = 6
    stopLossType = '收紧止损 -6% (MA20+MA60共振下行)'
  }

  return {
    suggestBuyPrice: currentPrice,
    sellTarget1: +(currentPrice * 1.08).toFixed(2),  // +8%
    sellTarget2: +(currentPrice * 1.15).toFixed(2),  // +15%
    sellTarget3: +(currentPrice * 1.25).toFixed(2),  // +25% (优化点1)
    stopLoss: +(currentPrice * (1 - stopLossPercent / 100)).toFixed(2),
    stopLossPercent,
    stopLossType,
  }
}

/**
 * 检查卖出条件（v2 深度优化版）
 *
 * 动态跟踪止损（优化点2）:
 * - 盈利<8%: 宽止损 8%
 * - 盈利≥8%: 收窄至 4%
 *
 * 分批止盈（优化点1）:
 * - +8% 卖1/3
 * - +15% 卖1/3
 * - +25% 全清
 */
export function checkSellConditions(
  trade: {
    buyPrice: number
    peakPrice: number
    profitPercent: number
    sold1Third: boolean
    sold2Third: boolean
    stopLossPercent: number // 买入时确定的止损比例（来自趋势适配）
  },
  currentPrice: number
): {
  shouldStopLoss: boolean
  stopLossReason: string
  shouldTrailingStop: boolean
  trailingStopReason: string
  shouldTakeProfit1: boolean
  shouldTakeProfit2: boolean
  shouldTakeProfitAll: boolean
  takeProfitReason: string
  trailingStopPercent: number
} {
  const profitPercent = ((currentPrice - trade.buyPrice) / trade.buyPrice) * 100

  // ---- 动态跟踪止损（优化点2） ----
  const trailingStopPercent = profitPercent >= 8 ? 4 : 8

  // 止损
  let shouldStopLoss = false
  let stopLossReason = ''
  if (profitPercent <= -trade.stopLossPercent) {
    shouldStopLoss = true
    stopLossReason = `止损触发！亏损${profitPercent.toFixed(2)}%`
  }

  // 跟踪止损
  let shouldTrailingStop = false
  let trailingStopReason = ''
  const trailingDrawdown = profitPercent >= 8 ? 4 : 8
  if (trade.peakPrice > 0 && currentPrice <= trade.peakPrice * (1 - trailingDrawdown / 100)) {
    shouldTrailingStop = true
    trailingStopReason = `跟踪止损(${trailingDrawdown}%)触发！最高${trade.peakPrice.toFixed(2)}回撤，盈利${profitPercent.toFixed(2)}%`
  }

  // ---- 分批止盈（优化点1） ----
  const shouldTakeProfit1 = profitPercent >= 8 && !trade.sold1Third
  const shouldTakeProfit2 = profitPercent >= 15 && trade.sold1Third && !trade.sold2Third
  const shouldTakeProfitAll = profitPercent >= 25

  const parts: string[] = []
  if (shouldTakeProfit1) parts.push('+8%第一批(1/3)')
  if (shouldTakeProfit2) parts.push('+15%第二批(1/3)')
  if (shouldTakeProfitAll) parts.push('+25%全清')

  return {
    shouldStopLoss,
    stopLossReason,
    shouldTrailingStop,
    trailingStopReason,
    shouldTakeProfit1,
    shouldTakeProfit2,
    shouldTakeProfitAll,
    takeProfitReason: parts.join(' → '),
    trailingStopPercent,
  }
}

/** 卖出上下文数据（从大盘/板块/资金流获取） */
export interface SellContextInput {
  /** 当前价格 */
  currentPrice: number
  /** 买入价格 */
  buyPrice: number
  /** 持仓天数 */
  daysHeld: number
  /** 所属行业名称 */
  industry?: string
  /** 大盘指数评分 0-100（越高越好） */
  marketScore?: number
  /** 资金情绪评分 0-100（越高越乐观） */
  fundSentiment?: number
  /** 所属板块涨跌幅 */
  sectorChangePercent?: number
  /** 所属板块资金净流入占比 */
  sectorFundFlowPercent?: number
  /** 个股主力资金净流入 */
  stockMainNetInflow?: number
  /** 个股主力净占比 */
  stockMainNetRatio?: number
  /** RSI(14) 值 */
  rsi14?: number
  /** 成交量比（当日量/5日均量） */
  volumeRatio?: number
  /** 价格相对BOLL上轨位置 (price - upper) / upper */
  bollUpperPosition?: number
  /** 价格相对BOLL中轨位置 */
  bollMiddlePosition?: number
  /** MA20斜率（%）v3 主线 */
  ma20Slope?: number
  /** MA60斜率（%）v3 辅线 */
  ma60Slope?: number
  /** 距ENE上轨距离（%） */
  eneUpperDistance?: number
}

export interface SellScoreResult {
  /** 综合卖出评分 0-100，越高越该卖 */
  score: number
  /** 各维度得分明细 */
  breakdown: string[]
  /** 操作建议 */
  recommendation: 'hold' | 'reduce' | 'sell'
  /** 建议描述 */
  recommendationText: string
  /** 卖出优先级级别：critical > urgent > advisory > none */
  priority: 'critical' | 'urgent' | 'advisory' | 'none'
}

/**
 * 计算多维度卖出评分（0-100分）
 *
 * 维度权重：
 *   1. 个股技术面 (35%): RSI超买、BOLL位置、ENE位置、MA60趋势
 *   2. 大盘环境 (25%): 三大指数涨跌、大盘资金流向
 *   3. 板块行情 (20%): 板块涨跌排名、板块资金流向
 *   4. 资金情绪 (20%): 个股主力资金、量价关系、市场情绪
 */
export function calcSellScore(ctx: SellContextInput): SellScoreResult {
  let score = 0
  const breakdown: string[] = []

  const profitPercent = ((ctx.currentPrice - ctx.buyPrice) / ctx.buyPrice) * 100

  // ========== 1. 个股技术面 (满分 35) ==========
  let techScore = 0

  // 1a. RSI 超买判断 (0-12)
  if (ctx.rsi14 !== undefined) {
    if (ctx.rsi14 > 80) {
      techScore += 12; breakdown.push('🔴 RSI>80 严重超买 +12')
    } else if (ctx.rsi14 > 70) {
      techScore += 9; breakdown.push('🟠 RSI>70 超买 +9')
    } else if (ctx.rsi14 > 60) {
      techScore += 5; breakdown.push('🟡 RSI>60 偏高 +5')
    } else if (ctx.rsi14 < 30) {
      techScore -= 8; breakdown.push('🟢 RSI<30 超卖 不推荐卖出 -8')
    }
  }

  // 1b. BOLL 位置判断 (0-10)
  if (ctx.bollUpperPosition !== undefined) {
    if (ctx.bollUpperPosition > 0.03) {
      techScore += 10; breakdown.push('🔴 突破BOLL上轨 +10')
    } else if (ctx.bollUpperPosition > 0) {
      techScore += 7; breakdown.push('🟠 接近BOLL上轨 +7')
    } else if (ctx.bollMiddlePosition !== undefined && ctx.bollMiddlePosition < 0) {
      techScore -= 5; breakdown.push('🟢 价格低于BOLL中轨 -5')
    }
  }

  // 1c. ENE位置判断 (0-8)
  if (ctx.eneUpperDistance !== undefined) {
    if (ctx.eneUpperDistance < 3) {
      techScore += 8; breakdown.push('🔴 距ENE上轨<3% +8')
    } else if (ctx.eneUpperDistance < 8) {
      techScore += 4; breakdown.push('🟠 距ENE上轨3-8% +4')
    } else if (ctx.eneUpperDistance > 20) {
      techScore -= 5; breakdown.push('🟢 远离ENE上轨 持仓安全 -5')
    }
  }

  // 1d. MA20主线 + MA60辅线趋势判断 (0-5)
  if (ctx.ma20Slope !== undefined) {
    if (ctx.ma20Slope < -0.3 && (ctx.ma60Slope ?? 0) < 0) {
      techScore += 5; breakdown.push('🔴 MA20+MA60共振下行 +5')
    } else if (ctx.ma20Slope < 0) {
      techScore += 3; breakdown.push('🟠 MA20走弱 +3')
    } else if (ctx.ma20Slope > 0.3 && (ctx.ma60Slope ?? 0) > 0) {
      techScore -= 5; breakdown.push('🟢 MA20+MA60共振上行 趋势健康 -5')
    } else {
      techScore -= 2; breakdown.push('🟢 MA20上行 趋势平稳 -2')
    }
  }

  score += Math.max(0, Math.min(35, techScore))

  // ========== 2. 大盘环境 (满分 25) ==========
  let marketScore = 0
  if (ctx.marketScore !== undefined) {
    if (ctx.marketScore < 30) {
      marketScore += 25; breakdown.push('📉 大盘弱势(评分<30) +25')
    } else if (ctx.marketScore < 45) {
      marketScore += 18; breakdown.push('📉 大盘偏弱(评分30-45) +18')
    } else if (ctx.marketScore < 55) {
      marketScore += 10; breakdown.push('📊 大盘震荡(评分45-55) +10')
    } else if (ctx.marketScore > 70) {
      marketScore -= 10; breakdown.push('📈 大盘强势(评分>70) 减仓谨慎 -10')
    }
  }
  score += Math.max(0, Math.min(25, marketScore))

  // ========== 3. 板块行情 (满分 20) ==========
  let sectorScore = 0
  if (ctx.sectorChangePercent !== undefined) {
    if (ctx.sectorChangePercent < -2) {
      sectorScore += 20; breakdown.push(`📉 板块领跌(${ctx.sectorChangePercent.toFixed(1)}%) +20`)
    } else if (ctx.sectorChangePercent < -1) {
      sectorScore += 15; breakdown.push(`📉 板块下跌(${ctx.sectorChangePercent.toFixed(1)}%) +15`)
    } else if (ctx.sectorChangePercent < 0) {
      sectorScore += 8; breakdown.push(`📊 板块微跌 +8`)
    } else if (ctx.sectorChangePercent > 2) {
      sectorScore -= 8; breakdown.push(`📈 板块强势(${ctx.sectorChangePercent.toFixed(1)}%) 持有观望 -8`)
    }
  }
  if (ctx.sectorFundFlowPercent !== undefined && ctx.sectorFundFlowPercent < -5) {
    sectorScore += 5; breakdown.push(`💰 板块资金大幅流出${ctx.sectorFundFlowPercent.toFixed(0)}% +5`)
  }
  score += Math.max(0, Math.min(20, sectorScore))

  // ========== 4. 资金情绪 (满分 20) ==========
  let sentimentScore = 0

  // 4a. 个股主力资金 (0-8)
  if (ctx.stockMainNetInflow !== undefined && ctx.stockMainNetInflow < 0) {
    if (ctx.stockMainNetRatio !== undefined && ctx.stockMainNetRatio < -10) {
      sentimentScore += 8; breakdown.push(`💰 主力大幅流出(${ctx.stockMainNetRatio.toFixed(0)}%) +8`)
    } else {
      sentimentScore += 5; breakdown.push('💰 主力净流出 +5')
    }
  }

  // 4b. 量价背离 (0-6)
  if (ctx.volumeRatio !== undefined && profitPercent > 5) {
    if (ctx.volumeRatio < 0.7) {
      sentimentScore += 6; breakdown.push('⚠️ 上涨缩量 量价背离 +6')
    } else if (ctx.volumeRatio > 2.5) {
      sentimentScore += 4; breakdown.push('⚠️ 异常放量 警惕出货 +4')
    }
  }

  // 4c. 市场情绪 (0-6)
  if (ctx.fundSentiment !== undefined) {
    if (ctx.fundSentiment < 35) {
      sentimentScore += 6; breakdown.push('😰 市场情绪悲观 +6')
    } else if (ctx.fundSentiment < 45) {
      sentimentScore += 3; breakdown.push('😐 市场情绪偏弱 +3')
    }
  }

  score += Math.max(0, Math.min(20, sentimentScore))

  // ========== 综合评分 ==========
  score = Math.round(Math.max(0, Math.min(100, score)))

  // 输出建议
  let recommendation: 'hold' | 'reduce' | 'sell'
  let recommendationText: string
  let priority: 'critical' | 'urgent' | 'advisory' | 'none'

  if (score >= 70) {
    recommendation = 'sell'
    recommendationText = '⚠️ 强烈建议卖出'
    priority = 'urgent'
  } else if (score >= 50) {
    recommendation = 'reduce'
    recommendationText = '⚡ 建议减仓'
    priority = 'advisory'
  } else if (score >= 30) {
    recommendation = 'hold'
    recommendationText = '📊 继续持有观望'
    priority = 'none'
  } else {
    recommendation = 'hold'
    recommendationText = '✅ 安心持有'
    priority = 'none'
  }

  // 如果盈利已达硬止盈阈值，优先级提升
  if (profitPercent >= 15 && priority === 'none') {
    priority = 'advisory'
  }

  return {
    score,
    breakdown,
    recommendation,
    recommendationText,
    priority,
  }
}
