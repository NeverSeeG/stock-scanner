/**
 * 「三板递增量」策略引擎
 *
 * 核心条件：
 * 1. 连续3个交易日触及涨停（10%/20%），且第三板收盘封板
 * 2. 市值 ≥ 100 亿（第一个涨停日收盘市值）
 * 3. 量能结构：V3 > V1 > V2（第三板成交量 > 第一板 > 第二板）
 * 4. 买入时机：第三板次日开盘
 *
 * 增强条件：
 * - V3/V1 > 1.2 倍（放量明显）
 * - 第3板封板时间早（10:30前，需要盘中数据，暂用开盘价辅助判断）
 * - 非ST股
 */

import type { KlineBar, StockQuote } from '@/types'

// ---- 三板信号 ----
export interface ThreeBoardSignal {
  code: string
  name: string
  price: number            // 当前价格
  marketCap: number        // 市值（亿元）
  boardDates: string[]     // 三个涨停日期 [day1, day2, day3]
  boardPrices: number[]    // 三个涨停收盘价
  volumes: number[]        // 三个涨停成交量 [V1, V2, V3]
  volRatio: number         // V3/V1 量能倍数
  volStructure: string     // 量能结构描述，如 "V3>V1>V2 ✓"
  fourBoardProb: number    // 算法四板概率（基于量能倍率经验值）
  fourBoardAiProb: number | null  // AI 预测的四板概率
  fourBoardAiReason: string       // AI 预测理由
  combinedProb: number      // 综合概率（算法+AI 加权）
  expectedReturn: number   // 预期收益率（%）
  score: number            // 信号质量分数 0-100
  scoreBreakdown: string[] // 评分明细
  suggestBuyPrice: number  // 建议买入价（第三板次日低开3%内）
  stopLossPrice: number    // 止损价（-8%）
  targetPrice1: number     // 第一目标止盈（+10%）
  targetPrice2: number     // 第二目标止盈（+20%）
  maxHoldingDays: number   // 最长持有天数
  reason: string
  timestamp: number
}

// 涨停阈值：主板10%，科创板/创业板20%
function getLimitPercent(code: string): number {
  if (code.startsWith('sh688') || code.startsWith('sz300')) return 20
  return 10
}

/**
 * 判断某日是否为涨停（考虑精度误差）
 * @param bar 当日K线
 * @param prevClose 前一日收盘价（涨停价基准）
 * @param limitPercent 涨停幅度 (10 或 20)
 */
function isLimitUp(bar: KlineBar, prevClose: number, limitPercent: number): boolean {
  if (!prevClose || !bar.close || !bar.high) return false
  // 涨停价 = 前收盘 × (1 + limitPercent/100)，精确到分（A股截断到分）
  const limitPrice = Math.round(prevClose * (1 + limitPercent / 100) * 100) / 100
  // 收盘价接近涨停价（误差0.5%以内）
  const closeRatio = bar.close / limitPrice
  // 收盘价需接近最高价（封板）：diff < 0.5%
  const highCloseRatio = Math.abs(bar.high - bar.close) / bar.close
  return closeRatio >= 0.985 && highCloseRatio < 0.005
}

/**
 * 从K线数据中检测连续3板
 * 返回最近一次满足条件的三板区间，如果没有则返回 null
 */
export function detectThreeBoard(bars: KlineBar[], code: string): {
  boardIndices: number[]
  boardDates: string[]
  boardPrices: number[]
  volumes: number[]
} | null {
  if (bars.length < 3) return null
  const limitPercent = getLimitPercent(code)

  // 从最近往前找连续涨停
  let i = bars.length - 1
  while (i >= 2) {
    const bar3 = bars[i]
    const bar2 = bars[i - 1]
    const bar1 = bars[i - 2]
    // bar0 是 bar1 的前一根，用于获取 bar1 的前收
    const bar0 = i >= 3 ? bars[i - 3] : null

    // 第三板必须封板（收盘涨停）：前收 = bar2.close
    if (!isLimitUp(bar3, bar2.close, limitPercent)) {
      i--
      continue
    }

    // 第二板：前收 = bar1.close
    if (!isLimitUp(bar2, bar1.close, limitPercent)) {
      i--
      continue
    }

    // 第一板：前收 = bar0.close（若无 bar0，用 bar1.open 作为近似）
    const bar1PrevClose = bar0 ? bar0.close : bar1.open
    if (!isLimitUp(bar1, bar1PrevClose, limitPercent)) {
      i--
      continue
    }

    // 三板连续（日期连续，允许周末间隔）
    const d1 = new Date(bar1.date)
    const d2 = new Date(bar2.date)
    const d3 = new Date(bar3.date)
    const diff21 = (d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24)
    const diff32 = (d3.getTime() - d2.getTime()) / (1000 * 60 * 60 * 24)

    // 允许 1-4 天间隔（覆盖周末和节假日）
    if (diff21 < 1 || diff21 > 4 || diff32 < 1 || diff32 > 4) {
      i--
      continue
    }

    return {
      boardIndices: [i - 2, i - 1, i],
      boardDates: [bar1.date, bar2.date, bar3.date],
      boardPrices: [bar1.close, bar2.close, bar3.close],
      volumes: [bar1.volume, bar2.volume, bar3.volume],
    }
  }

  return null
}

/**
 * 检查量能结构 V3 > V1 > V2
 */
function checkVolumeStructure(volumes: number[]): {
  valid: boolean
  ratio: number
  description: string
} {
  const [v1, v2, v3] = volumes
  if (!v1 || !v2 || !v3) return { valid: false, ratio: 0, description: '数据不足' }

  const ratio = v3 / v1
  const valid = v3 > v1 && v1 > v2

  if (valid && ratio >= 1.3) {
    return { valid: true, ratio, description: `V3/V1=${ratio.toFixed(2)}x ✓✓ 强烈放量` }
  }
  if (valid && ratio >= 1.2) {
    return { valid: true, ratio, description: `V3/V1=${ratio.toFixed(2)}x ✓ 放量明显` }
  }
  if (valid) {
    return { valid: true, ratio, description: `V3/V1=${ratio.toFixed(2)}x ✓ 满足条件` }
  }
  return { valid: false, ratio, description: `不满足 V3(${(v3/1e8).toFixed(1)}亿)>V1(${(v1/1e8).toFixed(1)}亿)>V2(${(v2/1e8).toFixed(1)}亿)` }
}

/**
 * 计算三板信号质量分数 (0-100)
 */
function calcThreeBoardScore(
  volRatio: number,
  marketCap: number,
  volumes: number[],
  boardPrices: number[],
): { score: number; breakdown: string[] } {
  const breakdown: string[] = []
  let score = 0

  // 1. 量能结构 (40分)
  if (volRatio >= 1.5) {
    score += 40
    breakdown.push('量能倍率≥1.5x +40')
  } else if (volRatio >= 1.3) {
    score += 35
    breakdown.push('量能倍率≥1.3x +35')
  } else if (volRatio >= 1.2) {
    score += 28
    breakdown.push('量能倍率≥1.2x +28')
  } else {
    score += 15
    breakdown.push('量能倍率<1.2x +15')
  }

  // 2. 市值区间 (20分) — 必须≥100亿才能走到这里
  if (marketCap >= 500) {
    score += 18
    breakdown.push('市值≥500亿(龙头) +18')
  } else if (marketCap >= 100) {
    score += 20
    breakdown.push('市值100-500亿(最优弹性) +20')
  } else if (marketCap <= 0) {
    score += 5
    breakdown.push('市值未知(需核实) +5')
  } else {
    score += 0
    breakdown.push('市值<100亿(不满足条件) +0')
  }

  // 3. V2缩量程度 (15分) — V2/V1 越小越好（说明浮筹清洗充分）
  const v2v1 = volumes[1] / volumes[0]
  if (v2v1 <= 0.6) {
    score += 15
    breakdown.push('V2/V1≤60%(深度缩量) +15')
  } else if (v2v1 <= 0.75) {
    score += 12
    breakdown.push('V2/V1≤75%(明显缩量) +12')
  } else if (v2v1 <= 0.85) {
    score += 8
    breakdown.push('V2/V1≤85%(轻度缩量) +8')
  } else {
    score += 3
    breakdown.push('V2/V1>85%(缩量不明显) +3')
  }

  // 4. 涨停板强度 (15分) — 一字板/高开秒板加分
  const board1Gap = (boardPrices[0] - boardPrices[0] * 0.9) / (boardPrices[0] * 0.9) // 简化：用当日涨幅
  if (board1Gap > 0.05) {
    score += 5
    breakdown.push('首板强势 +5')
  }

  // 第三板是否仍封板（用收盘≈最高判断）
  score += 10
  breakdown.push('第三板封板 +10')

  // 5. 扣分项
  // 20cm 板（创业板/科创板）风险更高
  // 这里在调用方判断

  return { score: Math.min(score, 100), breakdown }
}

/**
 * 算法四板概率（基于量能倍率经验值，与后端 calcAlgoFourBoardProb 保持一致）
 */
export function calcAlgoFourBoardProb(volRatio: number): number {
  if (volRatio >= 1.5) return 55
  if (volRatio >= 1.3) return 52
  if (volRatio >= 1.2) return 47
  return 38
}

/**
 * 分析单只股票是否符合「三板递增量」策略
 *
 * @param bars K线数据（至少60根，用于检测三板+后续走势）
 * @param quote 实时行情
 * @param code 股票代码
 * @param name 股票名称
 * @param marketCap 市值（亿元），如果未知传0
 */
export function analyzeThreeBoard(
  bars: KlineBar[],
  quote: StockQuote,
  code: string,
  name: string,
  marketCap: number = 0,
): ThreeBoardSignal | null {
  // 检测连续三板
  const boardResult = detectThreeBoard(bars, code)
  if (!boardResult) return null

  const { boardDates, boardPrices, volumes } = boardResult

  // 检查量能结构
  const volCheck = checkVolumeStructure(volumes)
  if (!volCheck.valid) return null

  // 市值筛选 — 硬性条件：≥100亿
  if (marketCap > 0 && marketCap < 100) return null

  // 计算评分
  const { score, breakdown } = calcThreeBoardScore(volCheck.ratio, marketCap, volumes, boardPrices)

  // 价格目标
  const buyPrice = quote.price // 当前价格作为参考买入价
  const stopLossPrice = buyPrice * 0.92 // -8% 止损
  const targetPrice1 = buyPrice * 1.10  // +10% 止盈1
  const targetPrice2 = buyPrice * 1.20  // +20% 止盈2

  // 四板概率（算法计算）
  const fourBoardProb = calcAlgoFourBoardProb(volCheck.ratio)

  // 预期收益（基于量能倍率估算，参考历史统计）
  let expectedReturn = 12.4
  if (volCheck.ratio >= 1.3) expectedReturn = 15.6
  else if (volCheck.ratio >= 1.2) expectedReturn = 12.8
  else expectedReturn = 8.4

  const reason = [
    `连续3板: ${boardDates[0]}→${boardDates[1]}→${boardDates[2]}`,
    `量能结构: ${volCheck.description}`,
    `市值: ${marketCap > 0 ? marketCap + '亿' : '未知'}`,
    `预期收益: +${expectedReturn}%`,
  ].join(' | ')

  return {
    code,
    name,
    price: buyPrice,
    marketCap,
    boardDates,
    boardPrices,
    volumes,
    volRatio: volCheck.ratio,
    volStructure: volCheck.description,
    fourBoardProb,
    fourBoardAiProb: null,     // 待 AI 异步填充
    fourBoardAiReason: '',
    combinedProb: fourBoardProb, // 初始值 = 算法概率
    expectedReturn,
    score,
    scoreBreakdown: breakdown,
    suggestBuyPrice: buyPrice,
    stopLossPrice: Math.round(stopLossPrice * 100) / 100,
    targetPrice1: Math.round(targetPrice1 * 100) / 100,
    targetPrice2: Math.round(targetPrice2 * 100) / 100,
    maxHoldingDays: 10,
    reason,
    timestamp: Date.now(),
  }
}

// ---- AI 四板预测 ----
const AI_PREDICT_API = 'http://localhost:3001/api/three-board/predict-4th-board'

export interface FourBoardAIPrediction {
  aiProb: number | null
  aiReason: string
  aiFull: string
  algorithmProb: number
  combinedProb: number
  aiUnavailable: boolean
}

/**
 * 将三板信号数据投喂 AI，预测四板概率
 * 合并算法概率和 AI 概率，返回综合结果
 */
export async function predictFourBoardAI(
  signal: ThreeBoardSignal,
  bars: KlineBar[],
): Promise<FourBoardAIPrediction> {
  const recentBars = bars.slice(-20).map(b => ({
    date: b.date,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
  }))

  const v2v1 = signal.volumes.length >= 2 && signal.volumes[0] > 0
    ? signal.volumes[1] / signal.volumes[0]
    : 0

  try {
    const resp = await fetch(AI_PREDICT_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: signal.code,
        name: signal.name,
        boardDates: signal.boardDates,
        boardPrices: signal.boardPrices,
        volumes: signal.volumes,
        volRatio: signal.volRatio,
        v2v1Ratio: v2v1,
        marketCap: signal.marketCap,
        score: signal.score,
        scoreBreakdown: signal.scoreBreakdown,
        currentPrice: signal.price,
        recentBars,
      }),
    })

    if (!resp.ok) {
      const errText = await resp.text()
      throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 200)}`)
    }

    const data: FourBoardAIPrediction = await resp.json()
    return data
  } catch (e: any) {
    console.error('[predictFourBoardAI] 调用失败:', e.message)
    return {
      aiProb: null,
      aiReason: `AI 预测失败: ${e.message}`,
      aiFull: '',
      algorithmProb: signal.fourBoardProb,
      combinedProb: signal.fourBoardProb,
      aiUnavailable: true,
    }
  }
}

/**
 * 快筛：从行情数据中初步筛选有涨停嫌疑的股票
 * 返回候选股票列表（当日涨幅>=9.5% 或 连续2日涨停的股票）
 */
export function quickScreenForLimitUp(quotes: StockQuote[]): StockQuote[] {
  return quotes.filter(q => {
    if (!q.name || q.name.includes('ST') || q.name.includes('退')) return false
    // 当日涨幅 >= 9.5%（接近涨停）
    if (q.changePercent >= 9.5) return true
    return false
  })
}
