// 股票行情数据
export interface StockQuote {
  code: string
  name: string
  price: number
  change: number
  changePercent: number
  volume: number
  turnover: number
  amount: number
  amplitude: number
  high: number
  low: number
  open: number
  prevClose: number
  timestamp: number
  /** 总市值（亿元），从行情接口解析 */
  marketCap?: number
}

// K 线数据
export interface KlineBar {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

// 布林带计算结果
export interface BollResult {
  upper: number
  middle: number
  lower: number
  bandwidth: number
}

// ENE 计算结果
export interface EneResult {
  upper: number
  middle: number
  lower: number
}

// 策略信号
export type SignalType = 'buy' | 'sell' | 'hold'

export interface StrategySignal {
  code: string
  name: string
  signal: SignalType
  price: number
  suggestBuyPrice: number
  suggestSellPrice: number
  stopLossPrice: number
  bollInfo: BollResult
  eneInfo: EneResult
  rsi14: number
  // ---- 深度优化字段 ----
  score: number           // 信号质量分数 0-100
  scoreBreakdown: string[] // 各维度得分明细
  volumeRatio: number     // 当日量 / 5日均量
  ma20Slope: number       // MA20斜率(%) v3 主线
  ma60Slope: number       // MA60斜率(%) v3 辅线
  trendLabel: string      // 趋势标签：共振上行/短线偏多/趋势平缓/短线偏弱/共振下行
  avgAmplitude: number    // 日均振幅(%)
  eneParams: string       // ENE参数描述
  stopLossType: string    // 止损类型描述
  positionMultiplier: number // 仓位倍率（量比+RSI+带宽综合决定，默认1.0）
  reason: string
  timestamp: number
  // ---- AI 综合评分 ----
  aiScore?: number           // AI评分 0-100
  aiRecommendation?: string  // AI建议：买入/持有/卖出/观望
  combinedScore?: number     // 综合评分 = 策略分×0.7 + AI分×0.3
}

// 交易记录
export interface TradeRecord {
  id: string
  code: string
  name: string
  buyPrice: number
  buyTime: number
  currentPrice: number
  suggestSellPrice: number
  stopLossPrice: number
  stopLossPercent?: number  // 止损百分比（6 或 8，趋势适配）
  shares: number          // 买入股数（默认1000）
  // 分批卖出追踪
  sold1Third: boolean   // 是否卖出第一个 1/3（+8%）
  sold2Third: boolean   // 是否卖出第二个 1/3（+15%）
  allSold: boolean      // 是否全部卖出
  // 分批卖出价格（用于分步计算盈亏）
  sellPrice1?: number   // 卖出第1个1/3时的价格
  sellTime1?: number    // 卖出第1个1/3的时间
  sellPrice2?: number   // 卖出第2个1/3时的价格
  sellTime2?: number    // 卖出第2个1/3的时间
  profitPercent: number // 当前盈亏%
  peakPrice: number     // 持仓期间最高价（用于跟踪止损）
  daysHeld: number      // 已持有天数
  status: 'holding' | 'sold'
  sellPrice?: number    // 全部卖出时的价格（或卖出剩余仓位）
  sellTime?: number
  sellReason?: string
  /** 所属行业（用于板块行情匹配） */
  industry?: string
}

// 卖出提示（持仓中触发策略条件时）
export interface SellAlert {
  tradeId: string
  code: string
  name: string
  currentPrice: number
  profitPercent: number
  reason: string
  alertType: 'stop_loss' | 'trailing_stop' | 'take_profit_1' | 'take_profit_2' | 'take_profit_all' | 'ene_break' | 'timeout' | 'sell_advisory'
  timestamp: number
  dismissed: boolean
  /** 卖出综合评分 0-100，越高越应该卖出 */
  sellScore?: number
  /** 各维度得分明细 */
  scoreBreakdown?: string[]
  /** 额外上下文数据 */
  extraContext?: SellExtraContext
}

/** 卖出决策辅助上下文 */
export interface SellExtraContext {
  /** 大盘环境评分 */
  marketScore?: number
  /** 板块强弱 */
  sectorStrength?: string
  /** 板块资金流方向 */
  sectorFundFlow?: string
  /** 个股主力资金方向 */
  mainFundFlow?: string
  /** 市场情绪 */
  marketSentiment?: string
  /** 技术指标综合判断 */
  technicalSignal?: string
}

/** 卖出上下文数据（从后端 /api/sell/context 获取） */
export interface SellContextData {
  indexData: Record<string, { name: string; price: number; changePercent: number; change: number }>
  fundFlowMap: Record<string, { mainNet: number; mainNetRatio: number; retailNet: number; retailNetRatio: number; totalFlow: number }>
  marketFundFlow: {
    date: string
    shChangePercent: number
    szChangePercent: number
    mainNetInflow: number
    mainNetInflowPercent: number
    superLargeNetInflow: number
    largeNetInflow: number
  } | null
  sectorRank: Array<{ code: string; name: string; changePercent: number; mainNetInflow: number; mainNetInflowPercent: number }>
  sentiment: { marketScore: number; fundSentiment: number }
}

// 扫描状态
export interface ScanStatus {
  isScanning: boolean
  lastScanTime: number
  scannedCount: number
  totalStocks: number
  signals: StrategySignal[]
  /** 扫描阶段：1=行情快筛, 2=K线精筛 */
  scanPhase: 1 | 2
}

// 全市场股票条目
export interface StockItem {
  code: string // 格式: sh600519 / sz000001
  name: string
}

// 市场筛选
export type MarketFilter = 'all' | 'sh' | 'sz'

// ============================================================
// AI 智能分析相关类型
// ============================================================

/** AI 分析请求 */
export interface AIAnalysisRequest {
  symbol: string   // 股票代码 (sh600519)
  name: string     // 股票名称
  price: number    // 当前价格
}

/** AI 分析结果中的关键价位 */
export interface AIKeyLevel {
  label: string    // 如 "压力位1", "支撑位1"
  price: number
  type: 'resistance' | 'support'
}

/** AI 分析完整结果 */
export interface AIAnalysisResult {
  id: string
  symbol: string
  name: string
  price: number
  score: number           // AI 综合评分 0-100
  recommendation: string  // 买入/持有/卖出/观望
  recommendationColor: string // 对应的颜色
  keyLevels: AIKeyLevel[]
  analysis: string        // Markdown 格式的详细分析文本
  timestamp: number
}

/** 历史分析记录（存储到 localStorage） */
export interface AIAnalysisHistory {
  id: string
  symbol: string
  name: string
  price: number
  score: number
  recommendation: string
  analysis: string
  timestamp: number
}

// 单股查询分析结果（即使无买入信号也展示诊断信息）
export interface LookupResult {
  status: 'signal' | 'no_signal' | 'error'
  signal?: StrategySignal           // 有买入信号时返回
  code: string
  name: string
  price: number
  // 诊断信息（无信号时必填）
  diagnostics?: {
    boll: BollResult
    ene: EneResult
    rsi14: number
    volumeRatio: number
    ma60Slope: number
    avgAmplitude: number
    eneParams: string
    score: number
    scoreBreakdown: string[]
    // 失败原因
    failReason: string              // 为什么不值得买入的总结
    failDetails: string[]           // 各维度不满足的具体原因
    isNearEneLower: boolean
    isNearBollSupport: boolean
    eneLowerPrice: number
    bollLowerPrice: number
    bollMiddlePrice: number
  }
  error?: string
}
