/**
 * 三板递增量策略面板
 * 独立于 BOLL+ENE 的完整功能模块
 */
import { useState, useRef, useCallback, useEffect } from 'react'
import { useThreeBoardScanner, type TBRecord } from '@/hooks/useThreeBoardScanner'
import type { ThreeBoardSignal } from '@/lib/threeBoard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Toaster } from '@/components/ui/sonner'
import { toast } from 'sonner'

// ============================================================
//  信号卡片
// ============================================================
const FMT = (n: number | undefined | null, d = 2) =>
  (n != null && !isNaN(n) ? n.toFixed(d) : '--')

function TBSignalCard({ signal, onBuy }: { signal: ThreeBoardSignal; onBuy: () => void }) {
  const hasValidVolumes = signal.volumes.length >= 3
    && signal.volumes.slice(0, 3).every(v => v != null && !isNaN(v) && v > 0)
  const hasBoardDates = signal.boardDates.length >= 3 && signal.boardDates[0] && signal.boardDates[2]
  const isQuickScreen = signal.scoreBreakdown.some(s => s.includes('快筛'))

  return (
    <Card className="bg-[#161b22] border-[#30363d] hover:border-[#58a6ff]/50 transition-colors">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <span className="text-[#e6edf3]">{signal.name}</span>
            <span className="text-[#8b949e] text-xs">{signal.code}</span>
          </CardTitle>
          <Badge className={signal.score >= 70 ? 'bg-[#f85149]' : signal.score >= 50 ? 'bg-[#f5a623]' : 'bg-[#8b949e]'}>
            {signal.score}分
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="text-sm space-y-3">
        {/* 三板信息 */}
        <div className="flex items-center gap-2 text-xs">
          <span className="text-[#8b949e]">连板区间:</span>
          {hasBoardDates ? (
            <span className="text-[#f85149] font-mono">{signal.boardDates[0]} → {signal.boardDates[2]}</span>
          ) : (
            <span className="text-[#f5a623] font-mono">⏳ 待K线确认</span>
          )}
        </div>

        {/* 量能结构 */}
        <div className="bg-[#0d1117] rounded-lg p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs text-[#8b949e]">量能结构</span>
            <span className={`text-xs font-bold ${signal.volRatio >= 1.2 ? 'text-[#3fb950]' : 'text-[#f5a623]'}`}>
              {signal.volStructure}
            </span>
          </div>
          {hasValidVolumes ? (
            <div className="flex items-end justify-between gap-2">
              {[signal.volumes[0], signal.volumes[1], signal.volumes[2]].map((v, i) => (
                <div key={i} className="flex-1 text-center">
                  <div className="text-xs text-[#e6edf3] font-mono">{(v / 1e8).toFixed(2)}亿</div>
                  <div
                    className="mx-auto rounded-t"
                    style={{
                      width: '100%',
                      height: `${Math.max(8, Math.min(48, (v / signal.volumes[0]) * 32))}px`,
                      background: i === 0 ? '#f5a623' : i === 1 ? '#3fb950' : '#f85149',
                    }}
                  />
                  <div className="text-[10px] text-[#8b949e] mt-1">V{i + 1}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center text-xs text-[#8b949e] py-2">
              {isQuickScreen ? '📊 快筛模式 — 基于当日成交额估算，建议详细K线确认' : '暂无量能数据'}
            </div>
          )}
        </div>

        {/* 关键指标 */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-[#0d1117] rounded p-2">
            <div className="flex items-center justify-center gap-1 mb-0.5">
              <div className="text-[10px] text-[#8b949e]">四板概率</div>
              {signal.fourBoardAiProb !== null ? (
                <span className="text-[8px] bg-[#bc8cff]/20 text-[#bc8cff] px-1 py-0 rounded">AI</span>
              ) : signal.fourBoardAiReason && !signal.fourBoardAiReason.includes('失败') ? (
                <span className="text-[8px] bg-[#bc8cff]/20 text-[#bc8cff] px-1 py-0 rounded animate-pulse">AI</span>
              ) : null}
            </div>
            <div className="text-sm font-bold text-[#f85149]" title={
              signal.fourBoardAiProb !== null
                ? `算法: ${signal.fourBoardProb}% + AI: ${signal.fourBoardAiProb}% → 综合: ${signal.combinedProb}%` +
                  (signal.fourBoardAiReason ? `\n\nAI分析: ${signal.fourBoardAiReason}` : '')
                : signal.fourBoardAiReason
                  ? `算法: ${signal.fourBoardProb}%\n${signal.fourBoardAiReason}`
                  : `算法估算: ${signal.fourBoardProb}%`
            }>
              {signal.fourBoardAiProb !== null ? (
                <span className="flex items-center justify-center gap-0.5">
                  <span className="text-[10px] text-[#8b949e] line-through">{signal.fourBoardProb}%</span>
                  <span>{signal.combinedProb}%</span>
                </span>
              ) : (
                <>{signal.combinedProb}%</>
              )}
            </div>
            {signal.fourBoardAiReason && signal.fourBoardAiProb !== null && (
              <div className="text-[9px] text-[#8b949e] mt-0.5 truncate max-w-[100px]" title={signal.fourBoardAiReason}>
                {signal.fourBoardAiReason.slice(0, 16)}{signal.fourBoardAiReason.length > 16 ? '...' : ''}
              </div>
            )}
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">预期收益</div>
            <div className="text-sm font-bold text-[#f5a623]">+{signal.expectedReturn}%</div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">市值</div>
            <div className="text-sm font-bold text-[#58a6ff]">{signal.marketCap > 0 ? signal.marketCap + '亿' : '--'}</div>
          </div>
        </div>

        {/* 目标价 */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">止损</div>
            <div className="text-xs font-mono text-[#3fb950]">¥{FMT(signal.stopLossPrice)}</div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">止盈①</div>
            <div className="text-xs font-mono text-[#f5a623]">¥{FMT(signal.targetPrice1)}</div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">止盈②</div>
            <div className="text-xs font-mono text-[#f85149]">¥{FMT(signal.targetPrice2)}</div>
          </div>
        </div>

        {/* 评分明细 */}
        <div className="text-xs">
          <div className="text-[#8b949e] mb-1">评分明细</div>
          <div className="flex flex-wrap gap-1">
            {signal.scoreBreakdown.map((item, i) => (
              <span key={i} className="bg-[#0d1117] px-2 py-0.5 rounded text-[#e6edf3]">{item}</span>
            ))}
          </div>
        </div>

        {/* 理由 */}
        <div className="text-xs text-[#8b949e] border-t border-[#30363d] pt-2">{signal.reason}</div>

        {/* 买入按钮 */}
        <Button
          size="sm"
          onClick={onBuy}
          className="w-full bg-[#f85149] hover:bg-[#d93a3a] text-white font-bold"
        >
          记录买入 ¥{FMT(signal.suggestBuyPrice)}
        </Button>
      </CardContent>
    </Card>
  )
}

// ============================================================
//  持仓卡片
// ============================================================
function TBHoldingCard({ trade, onSell }: { trade: TBRecord; onSell: (reason: string) => void }) {
  const isProfit = trade.profitPercent > 0
  const isStopLoss = trade.currentPrice <= trade.stopLossPrice
  const shares = trade.shares || 1000
  const profitAmount = (trade.currentPrice - trade.buyPrice) * shares

  return (
    <Card className={`bg-[#161b22] ${isStopLoss ? 'border-[#f85149]' : 'border-[#30363d]'} hover:border-[#58a6ff]/50 transition-colors`}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <span className="text-[#e6edf3]">{trade.name}</span>
            <span className="text-[#8b949e] text-xs">{trade.code}</span>
          </CardTitle>
          <div className="flex items-center gap-2">
            <Badge className={isProfit ? 'bg-[#f85149]' : 'bg-[#3fb950]'}>
              {isProfit ? '+' : ''}{trade.profitPercent.toFixed(2)}%
            </Badge>
            <span className={`text-xs font-mono ${isProfit ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
              {profitAmount >= 0 ? '+' : ''}¥{profitAmount.toFixed(0)}
            </span>
            {isStopLoss && (
              <Badge className="bg-[#f85149] animate-pulse">⚠️ 止损</Badge>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="text-sm space-y-3">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">买入价</div>
            <div className="text-sm font-mono text-[#e6edf3]">¥{trade.buyPrice.toFixed(2)}</div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">当前价</div>
            <div className={`text-sm font-mono ${isProfit ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
              ¥{trade.currentPrice.toFixed(2)}
            </div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">持有天数</div>
            <div className="text-sm font-mono text-[#58a6ff]">{trade.daysHeld}/{trade.maxHoldingDays}d</div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">止损价</div>
            <div className="text-xs font-mono text-[#3fb950]">¥{trade.stopLossPrice.toFixed(2)}</div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">止盈①</div>
            <div className="text-xs font-mono text-[#f5a623]">¥{trade.targetPrice1.toFixed(2)}</div>
          </div>
          <div className="bg-[#0d1117] rounded p-2">
            <div className="text-[10px] text-[#8b949e]">止盈②</div>
            <div className="text-xs font-mono text-[#f85149]">¥{trade.targetPrice2.toFixed(2)}</div>
          </div>
        </div>

        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => onSell('手动卖出')}
            className="flex-1 border-[#30363d] text-[#e6edf3] hover:bg-[#21262d] text-xs"
          >
            手动卖出
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onSell('达到第一止盈')}
            className="flex-1 border-[#f5a623]/40 text-[#f5a623] hover:bg-[#f5a623]/10 text-xs"
          >
            止盈① (+10%)
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onSell('达到第二止盈')}
            className="flex-1 border-[#f85149]/40 text-[#f85149] hover:bg-[#f85149]/10 text-xs"
          >
            止盈② (+20%)
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

// ============================================================
//  单股查询组件
// ============================================================
function TBStockLookup({
  lookupStock,
  lookupSignal,
  lookupLoading,
  onBuy,
  onScanAll,
  isScanning,
}: {
  lookupStock: (keyword: string) => void
  lookupSignal: ThreeBoardSignal | null
  lookupLoading: boolean
  onBuy: (signal: ThreeBoardSignal) => void
  onScanAll: () => void
  isScanning: boolean
}) {
  const [keyword, setKeyword] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const handleSearch = useCallback(() => {
    if (keyword.trim()) {
      lookupStock(keyword)
    } else {
      onScanAll()
    }
  }, [keyword, lookupStock, onScanAll])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSearch()
  }, [handleSearch])

  const isBusy = lookupLoading || isScanning

  return (
    <div>
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Input
            ref={inputRef}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入股票名称/代码查询三板信号，留空则扫描全市场..."
            className="bg-[#161b22] border-[#30363d] text-[#e6edf3] placeholder:text-[#484f58] h-9 text-sm"
          />
        </div>
        <Button
          size="sm"
          onClick={handleSearch}
          disabled={isBusy}
          className="bg-[#f85149] hover:bg-[#d93a3a] text-white text-xs"
        >
          {isBusy ? (lookupLoading ? '分析中...' : '扫描中...') : keyword.trim() ? '三板查询' : '扫描全市场'}
        </Button>
      </div>

      {/* 查询结果 */}
      {lookupSignal && (
        <div className="mt-4">
          <TBSignalCard signal={lookupSignal} onBuy={() => onBuy(lookupSignal)} />
        </div>
      )}
      {lookupLoading && (
        <div className="mt-4 text-center text-[#8b949e] text-sm py-4">正在分析三板信号...</div>
      )}
      {!lookupLoading && lookupSignal === null && keyword.trim() && (
        <div className="mt-4 text-center text-[#8b949e] text-sm py-4">
          ℹ️ 该股票不满足三板递增量策略条件
        </div>
      )}
    </div>
  )
}

// ============================================================
//  主面板
// ============================================================
export default function ThreeBoardPanel() {
  const {
    poolLoaded, poolLoading, market, switchMarket, loadStockPool,
    isScanning, scanPhase, scannedCount, totalStocks, signals, runScan,
    trades, hasHolding, handleBuy, handleSell,
    lookupStock, lookupSignal, lookupLoading, scanResult,
    scanLog,
  } = useThreeBoardScanner()

  const [activeTab, setActiveTab] = useState('signals')

  // 扫描完成时弹出友好提示
  useEffect(() => {
    if (!scanResult) return
    const { totalScanned, matchedCount } = scanResult
    if (matchedCount > 0) {
      toast.success(
        `扫描完成！已扫描 ${totalScanned.toLocaleString()} 只股票，符合三板条件的有 ${matchedCount} 只`,
        { duration: 5000 }
      )
    } else {
      toast.info(
        `扫描完成！已扫描 ${totalScanned.toLocaleString()} 只股票，未找到三板递增量信号`,
        { duration: 4000 }
      )
    }
  }, [scanResult])

  const holdingTrades = trades.filter(t => t.status === 'holding')
  const closedTrades = trades.filter(t => t.status === 'sold')
  const totalProfit = closedTrades.reduce((s, t) => s + t.profitPercent, 0)
  const avgProfit = closedTrades.length > 0 ? totalProfit / closedTrades.length : 0
  const winCount = closedTrades.filter(t => t.profitPercent > 0).length
  const winRate = closedTrades.length > 0 ? (winCount / closedTrades.length) * 100 : 0
  const totalProfitAmount = closedTrades.reduce((s, t) => {
    const shares = t.shares || 1000
    return s + (t.sellPrice ? (t.sellPrice - t.buyPrice) * shares : 0)
  }, 0)

  // ===== 交易流水：从所有 trades 提取平坦事件列表 =====
  type TimelineEvent = {
    id: string
    tradeId: string
    timestamp: number
    code: string
    name: string
    action: 'buy' | 'sell_all'
    actionLabel: string
    actionBadge: string
    badgeColor: string
    shares: number
    price: number
    profitAmount: number
    profitPercent: number
    tag?: string
  }

  const timelineEvents: TimelineEvent[] = []
  for (const t of trades) {
    const sh = t.shares || 1000

    // 买入
    timelineEvents.push({
      id: `${t.id}-buy`,
      tradeId: t.id,
      timestamp: t.buyTime,
      code: t.code,
      name: t.name,
      action: 'buy',
      actionLabel: '买入',
      actionBadge: '买',
      badgeColor: 'bg-[#f0883e]/20 text-[#f0883e]',
      shares: sh,
      price: t.buyPrice,
      profitAmount: 0,
      profitPercent: 0,
      tag: `评分${t.signalScore} · V3/V1=${t.volRatio.toFixed(2)}`,
    })

    // 卖出
    if (t.status === 'sold' && t.sellPrice) {
      const pnl = (t.sellPrice - t.buyPrice) * sh
      const pnlPct = ((t.sellPrice - t.buyPrice) / t.buyPrice) * 100
      timelineEvents.push({
        id: `${t.id}-sell`,
        tradeId: t.id,
        timestamp: t.sellTime || t.buyTime,
        code: t.code,
        name: t.name,
        action: 'sell_all',
        actionLabel: '卖出',
        actionBadge: '卖',
        badgeColor: 'bg-[#3fb950]/20 text-[#3fb950]',
        shares: sh,
        price: t.sellPrice,
        profitAmount: pnl,
        profitPercent: pnlPct,
        tag: t.sellReason?.slice(0, 12) || '全部卖出',
      })
    }
  }

  return (
    <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
      <Toaster richColors closeButton />

      {/* 顶部标题栏 */}
      <div className="border-b border-[#30363d] px-6 py-4">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold bg-gradient-to-r from-[#f85149] to-[#f5a623] bg-clip-text text-transparent">
              三板递增量策略扫描仪
            </h1>
            <p className="text-[#8b949e] text-xs mt-0.5">
              {poolLoaded
                ? `${market === 'sh' ? '上证' : market === 'sz' ? '深证' : '全市场'} ${totalStocks.toLocaleString()} 只 · 3板连板检测 + 量能递进筛选`
                : '请先加载股票池'}
            </p>
          </div>

          <div className="flex items-center gap-3">
            {/* 市场切换 */}
            <div className="flex rounded-lg overflow-hidden border border-[#30363d]">
              {(['all', 'sh', 'sz'] as const).map(m => (
                <button
                  key={m}
                  onClick={() => switchMarket(m)}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                    market === m
                      ? 'bg-[#f85149] text-white'
                      : 'text-[#8b949e] hover:text-[#e6edf3] hover:bg-[#21262d]'
                  }`}
                >
                  {m === 'all' ? '全部' : m === 'sh' ? '上证' : '深证'}
                </button>
              ))}
            </div>

            {/* 股票池加载 */}
            {poolLoaded ? (
              <Badge variant="outline" className="text-[#3fb950] border-[#3fb950]/40 text-xs">
                {totalStocks.toLocaleString()} 只
              </Badge>
            ) : (
              <Button
                size="sm"
                onClick={() => loadStockPool()}
                disabled={poolLoading || isScanning}
                className="bg-[#f85149] hover:bg-[#d93a3a] text-white font-bold text-xs"
              >
                {(poolLoading || isScanning) ? (
                  <span className="flex items-center gap-1.5">
                    <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    {poolLoading ? '加载中...' : '扫描中...'}
                  </span>
                ) : (
                  `加载${market === 'all' ? '全市场' : market === 'sh' ? '上证' : '深证'}股票池`
                )}
              </Button>
            )}

            {/* 持仓监控状态 */}
            {hasHolding && (
              <Badge variant="outline" className="text-[#3fb950] border-[#3fb950]/40 text-xs flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 bg-[#3fb950] rounded-full animate-pulse" />
                持仓监控 · 30s
              </Badge>
            )}

            {/* 扫描进度 */}
            {isScanning && (
              <div className="flex items-center gap-2 text-xs text-[#8b949e]">
                <div className="w-2 h-2 bg-[#f85149] rounded-full animate-pulse" />
                {scanPhase === 1 ? '行情快筛' : 'K线精筛'}: {scannedCount.toLocaleString()}/{totalStocks.toLocaleString()}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 状态栏 */}
      <div className="bg-[#161b22] border-b border-[#30363d] px-6 py-2">
        <div className="max-w-6xl mx-auto flex items-center gap-6 text-xs text-[#8b949e] overflow-x-auto">
          <span className="flex items-center gap-1 shrink-0">
            <span className={`w-1.5 h-1.5 rounded-full ${hasHolding ? 'bg-[#3fb950] animate-pulse' : 'bg-[#8b949e]'}`} />
            {hasHolding ? '持仓监控中 · 30s' : '无持仓监控'}
          </span>
          <span className="shrink-0">三板信号: <span className="text-[#f85149]">{signals.length}</span></span>
          <span className="shrink-0">持仓: <span className="text-white">{holdingTrades.length}</span></span>
          <span className="shrink-0">已平仓: {closedTrades.length}</span>
          {closedTrades.length > 0 && (
            <>
              <span className="shrink-0">胜率: <span className={winRate >= 50 ? 'text-[#f85149]' : 'text-[#3fb950]'}>{winRate.toFixed(0)}%</span></span>
              <span className="shrink-0">均盈亏: <span className={avgProfit >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}>{avgProfit >= 0 ? '+' : ''}{avgProfit.toFixed(2)}%</span></span>
              <span className="shrink-0">累计: <span className={totalProfitAmount >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}>{totalProfitAmount >= 0 ? '+' : ''}¥{totalProfitAmount.toFixed(0)}</span></span>
            </>
          )}
        </div>
      </div>

      {/* 单股查询 */}
      <div className="border-b border-[#30363d] bg-[#0d1117]">
        <div className="max-w-6xl mx-auto px-6 py-3">
          <TBStockLookup
            lookupStock={lookupStock}
            lookupSignal={lookupSignal}
            lookupLoading={lookupLoading}
            onBuy={handleBuy}
            onScanAll={runScan}
            isScanning={isScanning}
          />
        </div>
      </div>

      {/* 主内容 */}
      <div className="max-w-6xl mx-auto px-6 py-6">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="bg-[#0d1117] border border-[#30363d] p-1 rounded-lg mb-6 gap-1">
            <TabsTrigger
              value="signals"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              三板信号
              {signals.length > 0 && (
                <Badge className="ml-2 bg-[#f85149] text-white text-[10px] px-1.5 py-0 h-4">
                  {signals.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="holding"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              持仓追踪
              {holdingTrades.length > 0 && (
                <Badge className="ml-2 bg-[#f85149] text-white text-[10px] px-1.5 py-0 h-4">
                  {holdingTrades.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="history"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              历史记录
            </TabsTrigger>
            <TabsTrigger
              value="timeline"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              交易流水
            </TabsTrigger>
            <TabsTrigger
              value="log"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              扫描日志
            </TabsTrigger>
          </TabsList>

          {/* 三板信号 Tab */}
          <TabsContent value="signals">
            {isScanning ? (
              /* 扫描中 Loading */
              <div className="text-center py-20">
                <div className="inline-flex items-center gap-3 text-[#f85149] mb-4">
                  <svg className="animate-spin h-8 w-8" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                </div>
                <div className="text-lg text-[#e6edf3] mb-2 font-medium">
                  {scanPhase === 1 ? '正在行情快筛...' : '正在K线精筛...'}
                </div>
                <div className="text-sm text-[#8b949e]">
                  {scanPhase === 1
                    ? `已扫描 ${scannedCount.toLocaleString()} / ${totalStocks.toLocaleString()} 只股票`
                    : `已分析 ${scannedCount} 只候选 (验证三板+量能+市值)`}
                </div>
                {scanPhase === 1 && (
                  <div className="mt-4 mx-auto max-w-xs h-2 bg-[#161b22] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[#f85149] to-[#f5a623] rounded-full transition-all duration-300"
                      style={{ width: `${totalStocks > 0 ? (scannedCount / totalStocks) * 100 : 0}%` }}
                    />
                  </div>
                )}
              </div>
            ) : signals.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📈</div>
                <div className="text-lg mb-2">暂无三板递增量信号</div>
                <div className="text-sm">
                  {poolLoaded
                    ? '在上方查询框留空点击「扫描全市场」，或输入股票名称/代码查询三板信号'
                    : '请先加载股票池'}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {signals.map(signal => (
                  <TBSignalCard
                    key={signal.code + signal.timestamp}
                    signal={signal}
                    onBuy={() => handleBuy(signal)}
                  />
                ))}
              </div>
            )}

            {/* 策略说明 */}
            <div className="mt-8 pt-6 border-t-2 border-[#30363d]">
              <div className="flex items-center gap-2 mb-4">
                <div className="h-6 w-1 rounded-full bg-gradient-to-b from-[#3fb950] to-[#d29922]" />
                <span className="text-[#e6edf3] font-bold text-sm">📋 策略速查</span>
                <span className="bg-[#3fb950]/20 text-[#3fb950] text-[10px] px-1.5 py-0.5 rounded font-mono">v2</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* 入选条件 */}
                <div className="bg-[rgba(58,139,255,0.06)] border border-[rgba(58,139,255,0.2)] rounded-lg p-4">
                  <div className="flex items-center gap-1.5 mb-3">
                    <span className="text-[#58a6ff] text-sm">🔍</span>
                    <span className="text-[#58a6ff] font-semibold text-xs">入选条件</span>
                  </div>
                  <ul className="space-y-2 text-[11px] text-[#c9d1d9] leading-relaxed">
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#58a6ff] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">连板确认</strong>：连续3日涨停（主板10% / 科创创业板20%），第三板封板</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#58a6ff] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">市值门槛</strong>：首板收盘市值 ≥ 100亿</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#58a6ff] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">量能结构</strong>：V3 &gt; V1 &gt; V2（放量→缩量洗盘→再放量），V3/V1 &gt; 1.2加分</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#58a6ff] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">买入时机</strong>：第三板次日开盘价买入</span>
                    </li>
                  </ul>
                </div>

                {/* 五维评分 */}
                <div className="bg-[rgba(240,136,62,0.06)] border border-[rgba(240,136,62,0.2)] rounded-lg p-4">
                  <div className="flex items-center gap-1.5 mb-3">
                    <span className="text-[#f0883e] text-sm">📊</span>
                    <span className="text-[#f0883e] font-semibold text-xs">五维评分</span>
                  </div>
                  <ul className="space-y-2 text-[11px] text-[#c9d1d9] leading-relaxed">
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#f0883e] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">量能结构 40分</strong><br/><span className="text-[#8b949e] text-[10px]">V3/V1≥1.5满分，≥1.2得30分</span></span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#f0883e] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">市值区间 20分</strong><br/><span className="text-[#8b949e] text-[10px]">100~500亿满分，500~1000亿15分</span></span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#f0883e] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">V2缩量 15分</strong><br/><span className="text-[#8b949e] text-[10px]">V2/V1≤0.6满分</span></span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#f0883e] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">涨停强度 15分</strong><br/><span className="text-[#8b949e] text-[10px]">封单强度/开盘状态，一字板-10</span></span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#f0883e] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#e6edf3]">板块热度 10分</strong><br/><span className="text-[#8b949e] text-[10px]">板块涨幅排名前20%</span></span>
                    </li>
                  </ul>
                </div>

                {/* 止盈止损 */}
                <div className="bg-[rgba(248,81,73,0.06)] border border-[rgba(248,81,73,0.2)] rounded-lg p-4">
                  <div className="flex items-center gap-1.5 mb-3">
                    <span className="text-[#f85149] text-sm">💰</span>
                    <span className="text-[#f85149] font-semibold text-xs">止盈止损</span>
                  </div>
                  <ul className="space-y-2 text-[11px] text-[#c9d1d9] leading-relaxed">
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#f85149] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#f85149]">止损</strong>：买入价 -8% 立即卖出</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#3fb950] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#3fb950]">止盈①</strong>：买入价 +10%</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#3fb950] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#3fb950]">止盈②</strong>：买入价 +20%</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#bc8cff] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#bc8cff]">到期退出</strong>：10个交易日</span>
                    </li>
                    <li className="flex items-start gap-1.5">
                      <span className="text-[#8b949e] shrink-0 mt-0.5">•</span>
                      <span><strong className="text-[#8b949e]">仓位</strong>：每只 1000 股，盈亏 ¥显示</span>
                    </li>
                  </ul>
                </div>
              </div>

              <div className="mt-3 text-[10px] text-[#8b949e] text-center opacity-60">
                ⚠️ 三板追涨属于高风险策略，请严格控制仓位。历史表现不代表未来收益。
              </div>
            </div>
          </TabsContent>

          {/* 持仓追踪 Tab */}
          <TabsContent value="holding">
            {holdingTrades.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📦</div>
                <div className="text-lg mb-2">暂无持仓</div>
                <div className="text-sm">从三板信号中记录买入后，持仓将显示在此处</div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {holdingTrades.map(trade => (
                  <TBHoldingCard
                    key={trade.id}
                    trade={trade}
                    onSell={(reason) => handleSell(trade.id, reason)}
                  />
                ))}
              </div>
            )}
          </TabsContent>

          {/* 历史记录 Tab */}
          <TabsContent value="history">
            {closedTrades.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📊</div>
                <div className="text-lg mb-2">暂无历史交易记录</div>
                <div className="text-sm">从三板信号中记录买入并卖出后，历史将显示在此处</div>
              </div>
            ) : (
              <>
                {/* 统计卡 */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
                  <Card className="bg-[#161b22] border-[#30363d]">
                    <CardContent className="p-4 text-center">
                      <div className="text-xs text-[#8b949e] mb-1">总交易次数</div>
                      <div className="text-2xl font-bold text-[#58a6ff]">{closedTrades.length}</div>
                    </CardContent>
                  </Card>
                  <Card className="bg-[#161b22] border-[#30363d]">
                    <CardContent className="p-4 text-center">
                      <div className="text-xs text-[#8b949e] mb-1">胜率</div>
                      <div className={`text-2xl font-bold ${winRate >= 50 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                        {winRate.toFixed(1)}%
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="bg-[#161b22] border-[#30363d]">
                    <CardContent className="p-4 text-center">
                      <div className="text-xs text-[#8b949e] mb-1">平均盈亏</div>
                      <div className={`text-2xl font-bold ${avgProfit >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                        {avgProfit >= 0 ? '+' : ''}{avgProfit.toFixed(2)}%
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="bg-[#161b22] border-[#30363d]">
                    <CardContent className="p-4 text-center">
                      <div className="text-xs text-[#8b949e] mb-1">累计盈亏率</div>
                      <div className={`text-2xl font-bold ${totalProfit >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                        {totalProfit >= 0 ? '+' : ''}{totalProfit.toFixed(2)}%
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="bg-[#161b22] border-[#30363d]">
                    <CardContent className="p-4 text-center">
                      <div className="text-xs text-[#8b949e] mb-1">累计盈亏金额</div>
                      <div className={`text-2xl font-bold ${totalProfitAmount >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                        {totalProfitAmount >= 0 ? '+' : ''}¥{totalProfitAmount.toFixed(0)}
                      </div>
                    </CardContent>
                  </Card>
                </div>

                {/* 历史交易列表 */}
                <ScrollArea className="h-[500px]">
                  <div className="space-y-2">
                    {closedTrades.map(trade => {
                      const shares = trade.shares || 1000
                      const pAmount = trade.sellPrice
                        ? (trade.sellPrice - trade.buyPrice) * shares
                        : 0
                      const pct = trade.profitPercent
                      const isWin = pct > 0
                      return (
                      <Card key={trade.id} className={`bg-[#161b22] border-l-4 ${isWin ? 'border-l-[#f85149]' : 'border-l-[#3fb950]'} border-r-[#30363d] border-t-[#30363d] border-b-[#30363d]`}>
                        <CardContent className="py-3 px-4">
                          {/* 第一行：名称 + 盈亏 */}
                          <div className="flex items-center justify-between mb-1.5">
                            <div className="flex items-center gap-2">
                              <span className="text-[#e6edf3] font-medium text-sm">{trade.name}</span>
                              <span className="text-[#8b949e] text-xs">{trade.code}</span>
                              <span className="text-[10px] bg-[#21262d] text-[#8b949e] px-1.5 py-0.5 rounded">评分{trade.signalScore}</span>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className={`text-sm font-bold ${isWin ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                                {isWin ? '+' : ''}{pct.toFixed(2)}%
                              </span>
                              <span className={`text-sm font-mono ${pAmount >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                                {pAmount >= 0 ? '+' : ''}¥{pAmount.toFixed(0)}
                              </span>
                            </div>
                          </div>
                          {/* 第二行：买卖明细 */}
                          <div className="flex items-center gap-4 text-xs text-[#8b949e]">
                            <span className="flex items-center gap-1">
                              <span className="text-[10px] text-[#f0883e]">买</span>
                              ¥{trade.buyPrice.toFixed(2)}
                            </span>
                            <span className="text-[#30363d]">→</span>
                            <span className="flex items-center gap-1">
                              <span className="text-[10px] text-[#3fb950]">卖</span>
                              ¥{trade.sellPrice?.toFixed(2) || '--'}
                            </span>
                            <span className="text-[#484f58]">·</span>
                            <span>{shares}股</span>
                            <span className="text-[#484f58]">·</span>
                            <span>{trade.buyTime ? new Date(trade.buyTime).toLocaleDateString('zh-CN') : ''}</span>
                            <span className="text-[#484f58]">→</span>
                            <span>{trade.sellTime ? new Date(trade.sellTime).toLocaleDateString('zh-CN') : ''}</span>
                            {trade.sellReason && (
                              <>
                                <span className="text-[#484f58]">·</span>
                                <span className="text-[#8b949e]/70">{trade.sellReason}</span>
                              </>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                      )
                    })}
                  </div>
                </ScrollArea>
              </>
            )}
          </TabsContent>

          {/* 交易流水 Tab */}
          <TabsContent value="timeline">
            {timelineEvents.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📋</div>
                <div className="text-lg mb-2">暂无交易流水</div>
                <div className="text-sm">从三板信号中记录买入后，流水将显示在此处</div>
              </div>
            ) : (
              <div className="bg-[#161b22] border border-[#30363d] rounded-xl overflow-hidden">
                {/* 表头 */}
                <div className="flex items-center gap-3 px-4 py-2.5 bg-[#1c2128] border-b border-[#30363d] text-[10px] text-[#8b949e] font-medium uppercase tracking-wide">
                  <span className="w-24 shrink-0">时间</span>
                  <span className="w-6 shrink-0"></span>
                  <span className="w-28 shrink-0">股票</span>
                  <span className="w-14 shrink-0">操作</span>
                  <span className="w-14 shrink-0 text-right">股数</span>
                  <span className="w-20 shrink-0 text-right">成交价</span>
                  <span className="flex-1 text-right">盈亏金额</span>
                  <span className="w-20 shrink-0 text-right">涨跌幅</span>
                  <span className="w-28 shrink-0">备注</span>
                </div>

                {/* 事件列表 */}
                <ScrollArea className="h-[520px]">
                  <div>
                    {timelineEvents.map((ev, idx) => {
                      const d = new Date(ev.timestamp)
                      const dateStr = `${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}`
                      const timeStr = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`
                      const isPnlPos = ev.profitAmount > 0
                      const pnlColor = ev.action === 'buy' ? 'text-[#484f58]' : (isPnlPos ? 'text-[#f85149]' : ev.profitAmount < 0 ? 'text-[#3fb950]' : 'text-[#8b949e]')
                      const pctColor = ev.action === 'buy' ? 'text-[#484f58]' : (ev.profitPercent > 0 ? 'text-[#f85149]' : ev.profitPercent < 0 ? 'text-[#3fb950]' : 'text-[#8b949e]')
                      const rowBg = idx % 2 === 0 ? 'bg-[#0d1117]' : 'bg-[#161b22]'
                      return (
                        <div
                          key={ev.id}
                          className={`flex items-center gap-3 px-4 py-2.5 border-b border-[#30363d]/40 hover:bg-[#1c2128] transition-colors text-xs ${rowBg}`}
                        >
                          {/* 时间 */}
                          <div className="w-24 shrink-0">
                            <span className="text-[#c9d1d9]">{dateStr}</span>
                            <span className="text-[#484f58] ml-1">{timeStr}</span>
                          </div>

                          {/* 操作徽章 */}
                          <div className="w-6 shrink-0 flex justify-center">
                            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${ev.badgeColor}`}>
                              {ev.actionBadge}
                            </span>
                          </div>

                          {/* 股票名称+代码 */}
                          <div className="w-28 shrink-0 min-w-0">
                            <div className="text-[#e6edf3] font-medium truncate">{ev.name}</div>
                            <div className="text-[#484f58] font-mono">{ev.code.replace(/^(sh|sz)/, '')}</div>
                          </div>

                          {/* 操作类型 */}
                          <div className={`w-14 shrink-0 text-xs font-medium ${
                            ev.action === 'buy' ? 'text-[#f0883e]' : 'text-[#3fb950]'
                          }`}>
                            {ev.actionLabel}
                          </div>

                          {/* 股数 */}
                          <div className="w-14 shrink-0 text-right text-[#8b949e]">
                            {ev.shares}股
                          </div>

                          {/* 价格 */}
                          <div className="w-20 shrink-0 text-right text-[#c9d1d9] font-mono">
                            ¥{ev.price.toFixed(2)}
                          </div>

                          {/* 盈亏金额 */}
                          <div className={`flex-1 text-right font-mono font-medium ${pnlColor}`}>
                            {ev.action === 'buy'
                              ? <span className="text-[#484f58]">—</span>
                              : <>{ev.profitAmount >= 0 ? '+' : ''}¥{ev.profitAmount.toFixed(0)}</>
                            }
                          </div>

                          {/* 涨跌幅 */}
                          <div className={`w-20 shrink-0 text-right font-mono ${pctColor}`}>
                            {ev.action === 'buy'
                              ? <span className="text-[#484f58]">—</span>
                              : <>{ev.profitPercent >= 0 ? '+' : ''}{ev.profitPercent.toFixed(2)}%</>
                            }
                          </div>

                          {/* 备注 */}
                          <div className="w-28 shrink-0 text-[10px] text-[#484f58] truncate">
                            {ev.tag || ''}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </ScrollArea>

                {/* 底部汇总 */}
                <div className="px-4 py-2.5 bg-[#1c2128] border-t border-[#30363d] flex items-center gap-6 text-xs text-[#8b949e]">
                  <span>共 <span className="text-[#e6edf3]">{timelineEvents.length}</span> 条记录</span>
                  <span>买入 <span className="text-[#f0883e]">{timelineEvents.filter(e => e.action === 'buy').length}</span> 笔</span>
                  <span>卖出 <span className="text-[#3fb950]">{timelineEvents.filter(e => e.action !== 'buy').length}</span> 笔</span>
                  <span className="ml-auto">
                    累计盈亏：
                    <span className={`font-mono font-bold ml-1 ${totalProfitAmount >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                      {totalProfitAmount >= 0 ? '+' : ''}¥{totalProfitAmount.toFixed(0)}
                    </span>
                  </span>
                </div>
              </div>
            )}
          </TabsContent>

          {/* 扫描日志 Tab */}
          <TabsContent value="log">
            <ScrollArea className="h-[600px]">
              <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 font-mono text-xs">
                {scanLog.length === 0 ? (
                  <div className="text-[#8b949e] text-center py-8">暂无日志</div>
                ) : (
                  scanLog.map((entry, i) => (
                    <div key={i} className="text-[#8b949e] leading-relaxed border-b border-[#30363d]/30 last:border-0 py-1">
                      {entry}
                    </div>
                  ))
                )}
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}
