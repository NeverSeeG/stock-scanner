import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react'
import { useScanner } from '@/hooks/useScanner'
import { formatTime, formatDateTime } from '@/lib/stockApi'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Toaster } from '@/components/ui/sonner'
import { toast } from 'sonner'
import type { StrategySignal, TradeRecord, SellAlert, LookupResult } from '@/types'
import KLineModal from '@/components/KLineModal'

const ThreeBoardPanel = lazy(() => import('@/components/ThreeBoardPanel'))
import AIAnalysisPanel from '@/components/AIAnalysisPanel'

// ============================================================
//  音频工具：使用 Web Audio API 生成提示音（无需外部文件）
// ============================================================
function playAlertSound(type: 'urgent' | 'profit') {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    if (type === 'urgent') {
      // 急促三连音：滴滴滴！
      for (let i = 0; i < 3; i++) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'square'
        osc.frequency.value = 880 + i * 100
        gain.gain.setValueAtTime(0.3, ctx.currentTime + i * 0.2)
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + i * 0.2 + 0.15)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(ctx.currentTime + i * 0.2)
        osc.stop(ctx.currentTime + i * 0.2 + 0.15)
      }
    } else {
      // 轻快叮咚：赚了！
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(660, ctx.currentTime)
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.15)
      gain.gain.setValueAtTime(0.2, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(ctx.currentTime)
      osc.stop(ctx.currentTime + 0.4)
    }
    setTimeout(() => ctx.close(), 1000)
  } catch { /* 浏览器不支持 */ }
}

// ============================================================
//  桌面通知
// ============================================================
function sendDesktopNotification(title: string, body: string) {
  if (!('Notification' in window)) return
  if (Notification.permission === 'granted') {
    new Notification(title, { body, icon: '📈', tag: 'sell-alert' })
  }
}

// 请求通知权限
function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission()
  }
}

// ============================================================
//  主动弹出提示弹窗组件
//  止损：全屏红色遮罩，用户必须处理
//  止盈：醒目居中弹窗，可关闭
// ============================================================
function SellAlertModal({
  alerts,
  onConfirmSell,
  onDismiss,
  onSell1Third,
  onSell2Third,
  onDismissAll,
}: {
  alerts: SellAlert[]
  onConfirmSell: (alert: SellAlert) => void
  onDismiss: (id: string) => void
  onSell1Third: (tradeId: string) => void
  onSell2Third: (tradeId: string) => void
  onDismissAll: () => void
}) {
  if (alerts.length === 0) return null

  // 分离紧急和普通
  const urgentAlerts = alerts.filter(a => a.alertType === 'stop_loss' || a.alertType === 'trailing_stop')
  const profitAlerts = alerts.filter(a => !urgentAlerts.includes(a))

  // 标题闪烁
  const [blink, setBlink] = useState(true)
  useEffect(() => {
    if (urgentAlerts.length === 0) return
    const interval = setInterval(() => setBlink(b => !b), 800)
    return () => clearInterval(interval)
  }, [urgentAlerts.length])

  // 声音和桌面通知（新 alert 出现时触发）
  const prevAlertIds = useRef(new Set<string>())
  useEffect(() => {
    const currentIds = new Set(alerts.map(a => `${a.tradeId}-${a.alertType}`))
    const newUrgent = urgentAlerts.filter(a => !prevAlertIds.current.has(`${a.tradeId}-${a.alertType}`))
    const newProfit = profitAlerts.filter(a => !prevAlertIds.current.has(`${a.tradeId}-${a.alertType}`))

    if (newUrgent.length > 0) {
      playAlertSound('urgent')
      const first = newUrgent[0]
      sendDesktopNotification(
        `🚨 ${first.name} 触发止损！`,
        `${first.reason} · 当前 ${first.profitPercent >= 0 ? '+' : ''}${first.profitPercent.toFixed(2)}% ¥${first.currentPrice.toFixed(2)}`
      )
    } else if (newProfit.length > 0) {
      playAlertSound('profit')
      const first = newProfit[0]
      sendDesktopNotification(
        `💰 ${first.name} 止盈信号`,
        `${first.reason} · 当前 +${first.profitPercent.toFixed(2)}% ¥${first.currentPrice.toFixed(2)}`
      )
    }

    prevAlertIds.current = currentIds
  }, [alerts, urgentAlerts, profitAlerts])

  // 页面标题闪烁
  useEffect(() => {
    const originalTitle = document.title
    if (urgentAlerts.length > 0) {
      const t = setInterval(() => {
        document.title = document.title === originalTitle
          ? `🚨 止损警告！${urgentAlerts[0].name}`
          : originalTitle
      }, 1000)
      return () => {
        clearInterval(t)
        document.title = originalTitle
      }
    } else if (profitAlerts.length > 0) {
      document.title = `💰 卖出信号 - ${profitAlerts[0].name}`
      return () => { document.title = originalTitle }
    }
  }, [urgentAlerts, profitAlerts])

  // 如果没有紧急告警，用普通居中弹窗
  if (urgentAlerts.length === 0 && profitAlerts.length > 0) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
        <div className="bg-[#0d1117] border-2 border-[#3fb950] rounded-2xl p-6 max-w-md w-full shadow-2xl shadow-green-900/40 animate-in zoom-in-95 duration-200">
          <div className="flex items-center gap-2 mb-4">
            <span className="text-2xl">💰</span>
            <div>
              <div className="text-[#3fb950] font-bold text-lg">卖出信号提醒</div>
              <div className="text-[#8b949e] text-xs">共 {profitAlerts.length} 条止盈/退出信号</div>
            </div>
          </div>

          <div className="space-y-3 mb-4 max-h-[50vh] overflow-y-auto">
            {profitAlerts.map(alert => (
              <div key={`${alert.tradeId}-${alert.alertType}`}
                className="bg-[#161b22] border border-[#30363d] rounded-xl p-3"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-white font-bold text-sm">{alert.name}</span>
                    <span className="text-[#8b949e] text-[10px]">{alert.code}</span>
                    {alert.sellScore != null && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                        alert.sellScore >= 70 ? 'bg-[#f85149]/20 text-[#f85149]' :
                        alert.sellScore >= 50 ? 'bg-[#d29922]/20 text-[#d29922]' :
                        'bg-[#30363d] text-[#8b949e]'
                      }`}>
                        S{Math.round(alert.sellScore)}
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-[#f85149] font-bold">
                      {alert.profitPercent >= 0 ? '+' : ''}{alert.profitPercent.toFixed(2)}%
                    </div>
                    <div className="text-[#8b949e] text-[10px]">¥{alert.currentPrice.toFixed(2)}</div>
                  </div>
                </div>
                <div className="text-xs text-[#8b949e] mb-2">{alert.reason}</div>
                {/* 多维度评分明细 */}
                {alert.scoreBreakdown && alert.scoreBreakdown.length > 0 && (
                  <div className="mb-2 p-2 bg-[#0d1117] rounded-lg border border-[#30363d]/50">
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                      {alert.scoreBreakdown.slice(0, 4).map((item, i) => (
                        <span key={i} className="text-[10px] text-[#8b949e]">{item}</span>
                      ))}
                    </div>
                    {alert.extraContext && (
                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-1 pt-1 border-t border-[#30363d]/30">
                        {alert.extraContext.marketSentiment && (
                          <span className="text-[10px] text-[#58a6ff]">市场{ alert.extraContext.marketSentiment }</span>
                        )}
                        {alert.extraContext.sectorStrength && (
                          <span className="text-[10px] text-[#8b949e]">板块 {alert.extraContext.sectorStrength}</span>
                        )}
                        {alert.extraContext.mainFundFlow && (
                          <span className="text-[10px] text-[#8b949e]">主力{ alert.extraContext.mainFundFlow }</span>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="flex gap-2">
                  {alert.alertType === 'take_profit_1' && (
                    <Button size="sm" onClick={() => { onSell1Third(alert.tradeId); onDismiss(`${alert.tradeId}-${alert.alertType}`) }}
                      className="flex-1 bg-[#3fb950] hover:bg-[#2ea043] text-black font-bold text-xs h-7">
                      卖1/3仓
                    </Button>
                  )}
                  {alert.alertType === 'take_profit_2' && (
                    <Button size="sm" onClick={() => { onSell2Third(alert.tradeId); onDismiss(`${alert.tradeId}-${alert.alertType}`) }}
                      className="flex-1 bg-[#3fb950] hover:bg-[#2ea043] text-black font-bold text-xs h-7">
                      卖1/3仓
                    </Button>
                  )}
                  {(alert.alertType === 'take_profit_all' || alert.alertType === 'ene_break' || alert.alertType === 'timeout' || alert.alertType === 'sell_advisory') && (
                    <Button size="sm" onClick={() => { onConfirmSell(alert); onDismiss(`${alert.tradeId}-${alert.alertType}`) }}
                      className="flex-1 bg-[#3fb950] hover:bg-[#2ea043] text-black font-bold text-xs h-7">
                      确认卖出
                    </Button>
                  )}
                  <Button size="sm" variant="outline"
                    onClick={() => onDismiss(`${alert.tradeId}-${alert.alertType}`)}
                    className="border-[#30363d] text-[#8b949e] hover:bg-[#21262d] text-xs h-7 px-2">
                    忽略
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <Button onClick={onDismissAll}
            className="w-full bg-[#21262d] hover:bg-[#30363d] text-[#e6edf3] text-sm h-9">
            全部忽略，继续看盘
          </Button>
        </div>
      </div>
    )
  }

  // 紧急止损：全屏红色遮罩
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4">
      <div className={`bg-[#0d1117] border-4 rounded-2xl p-6 max-w-lg w-full shadow-2xl animate-in zoom-in-95 duration-150 ${
        blink ? 'border-[#f85149] shadow-red-900/60' : 'border-[#f85149]/60 shadow-red-900/30'
      }`}>
        {/* 闪烁的警告标题 */}
        <div className="flex items-center gap-3 mb-1">
          <span className="text-3xl animate-bounce">🚨</span>
          <div>
            <div className={`text-xl font-black transition-colors duration-500 ${
              blink ? 'text-[#f85149]' : 'text-[#f85149]/60'
            }`}>
              止损警告！
            </div>
            <div className="text-[#8b949e] text-xs">
              {urgentAlerts.length} 只持仓触发紧急卖出信号，请立即处理
            </div>
          </div>
        </div>

        <div className="space-y-3 my-4 max-h-[45vh] overflow-y-auto">
          {urgentAlerts.map(alert => (
            <div key={`${alert.tradeId}-${alert.alertType}`}
              className="bg-[#1a0a0a] border-2 border-[#f85149]/40 rounded-xl p-4"
            >
              <div className="flex items-start justify-between gap-2 mb-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[#f85149] font-bold text-base">{alert.name}</span>
                    {alert.sellScore != null && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                        alert.sellScore >= 70 ? 'bg-[#f85149]/30 text-[#f85149]' :
                        'bg-[#d29922]/20 text-[#d29922]'
                      }`}>
                        S{Math.round(alert.sellScore)}
                      </span>
                    )}
                  </div>
                  <div className="text-[#8b949e] text-[10px]">{alert.code}</div>
                </div>
                <div className="text-right">
                  <div className="text-[#f85149] font-black text-2xl">
                    {alert.profitPercent >= 0 ? '+' : ''}{alert.profitPercent.toFixed(2)}%
                  </div>
                  <div className="text-[#8b949e] text-xs">¥{alert.currentPrice.toFixed(2)}</div>
                </div>
              </div>
              <div className="text-sm text-[#e6edf3] mb-2 leading-relaxed font-medium">
                {alert.reason}
              </div>
              {/* 多维度评分明细 */}
              {alert.extraContext && (
                <div className="mb-3 p-2 bg-[#0d1117] rounded-lg border border-[#f85149]/20">
                  <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                    {alert.extraContext.marketSentiment && (
                      <span className="text-[10px] text-[#58a6ff]">市场{ alert.extraContext.marketSentiment }</span>
                    )}
                    {alert.extraContext.sectorStrength && (
                      <span className="text-[10px] text-[#8b949e]">板块 {alert.extraContext.sectorStrength}</span>
                    )}
                    {alert.extraContext.mainFundFlow && (
                      <span className="text-[10px] text-[#8b949e]">主力{ alert.extraContext.mainFundFlow }</span>
                    )}
                    {alert.extraContext.technicalSignal && (
                      <span className="text-[10px] text-[#8b949e]">{alert.extraContext.technicalSignal}</span>
                    )}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <Button
                  onClick={() => { onConfirmSell(alert); onDismiss(`${alert.tradeId}-${alert.alertType}`) }}
                  className="flex-1 bg-[#f85149] hover:bg-[#da3633] text-white font-bold text-sm h-10"
                >
                  确认卖出 {alert.name}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => onDismiss(`${alert.tradeId}-${alert.alertType}`)}
                  className="border-[#f85149]/40 text-[#f85149] hover:bg-[#f85149]/10 text-sm h-10 px-4"
                >
                  暂不卖出
                </Button>
              </div>
            </div>
          ))}
        </div>

        {/* 止盈信号也列出来 */}
        {profitAlerts.length > 0 && (
          <div className="mb-4">
            <div className="text-[#3fb950] text-xs font-bold mb-2">
              💰 同时有 {profitAlerts.length} 条止盈信号：
            </div>
            <div className="space-y-2 max-h-32 overflow-y-auto">
              {profitAlerts.map(alert => (
                <div key={`${alert.tradeId}-${alert.alertType}`}
                  className="bg-[#0a1a0a] border border-[#3fb950]/30 rounded-lg p-2 flex items-center justify-between"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-white text-xs font-bold">{alert.name}</span>
                    <span className="text-[#8b949e] text-[10px]">{alert.code}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[#f85149] text-xs font-bold">+{alert.profitPercent.toFixed(2)}%</span>
                    <Button size="sm" variant="outline"
                      onClick={() => onDismiss(`${alert.tradeId}-${alert.alertType}`)}
                      className="border-[#30363d] text-[#8b949e] hover:bg-[#21262d] text-[10px] h-6 px-2">
                      稍后
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <Button
          onClick={onDismissAll}
          className="w-full bg-[#21262d] hover:bg-[#30363d] text-[#8b949e] text-sm h-9"
        >
          全部忽略（不推荐，止损警告请谨慎处理）
        </Button>
      </div>
    </div>
  )
}

// ---------- 信号卡片 ----------
function SignalCard({ signal, onBuy, aiScoreData, onAIScore }: {
  signal: StrategySignal; onBuy: () => void;
  aiScoreData?: { score: number; rec: string };
  onAIScore: (score: number, rec: string) => void;
}) {
  const [profile, setProfile] = useState<{ industry: string; concept: string } | null>(null)
  const [showKLine, setShowKLine] = useState(false)
  const [buyToast, setBuyToast] = useState(false)
  // AI 综合评分（由父组件管理，这里只留 loading）
  const [aiLoading, setAiLoading] = useState(false)
  const aiScore = aiScoreData?.score ?? null
  const aiRec = aiScoreData?.rec ?? ''

  const handleAIScore = async () => {
    if (aiLoading || aiScoreData) return
    setAiLoading(true)
    try {
      const res = await fetch('http://localhost:3001/api/ai/score-signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: signal.code, name: signal.name, price: signal.price,
          rsi: signal.rsi14, volumeRatio: signal.volumeRatio,
          strategyScore: signal.score, reason: signal.reason,
        }),
      })
      const data = await res.json()
      onAIScore(data.score, data.recommendation)
    } catch { /* ignore */ }
    finally { setAiLoading(false) }
  }

  const combinedScore = aiScore !== null ? Math.round(signal.score * 0.7 + aiScore * 0.3) : null

  const handleBuy = () => {
    onBuy()
    setBuyToast(true)
    setTimeout(() => setBuyToast(false), 2500)
  }

  // 按需加载行业概念信息
  useEffect(() => {
    let cancelled = false
    fetch(`http://localhost:3001/api/profile/${encodeURIComponent(signal.code)}`)
      .then(r => r.json())
      .then(data => {
        if (!cancelled) setProfile(data)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [signal.code])
  const rsiColor =
    signal.rsi14 < 20 ? 'text-[#f0883e] font-bold' :
    signal.rsi14 < 30 ? 'text-green-400' :
    signal.rsi14 > 70 ? 'text-red-400' : 'text-yellow-400'

  const scoreColor =
    signal.score >= 70 ? 'text-[#3fb950]' :
    signal.score >= 50 ? 'text-[#d29922]' :
    'text-[#f85149]'

  const bwNote =
    signal.bollInfo.bandwidth < 10 ? '⚠️ 低带宽' :
    signal.bollInfo.bandwidth > 25 ? '⚠️ 宽带宽' : ''

  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-xl p-4 flex flex-col gap-3">
      {/* 顶部：股票名+代码+评分+时间+行业概念 */}
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
          <span
            className="text-white font-bold text-base cursor-pointer hover:text-[#58a6ff] transition-colors underline decoration-dotted underline-offset-4"
            onClick={() => setShowKLine(true)}
            title={`查看 ${signal.name} K线图`}
          >{signal.name}</span>
          <span className="text-[#8b949e] text-xs">{signal.code}</span>
          {/* 行业概念标签 */}
          {profile && (profile.industry || profile.concept) && (
            <span className="text-[10px] text-[#bc8cff] bg-[rgba(188,140,255,0.1)] px-1.5 py-0.5 rounded max-w-[200px] truncate" title={`${profile.industry} | ${profile.concept}`}>
              {profile.industry}{profile.industry && profile.concept ? ' · ' : ''}{profile.concept}
            </span>
          )}
          {/* 信号质量评分 */}
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${scoreColor} ${
            signal.score >= 70 ? 'bg-[rgba(63,185,80,0.15)]' :
            signal.score >= 50 ? 'bg-[rgba(210,153,34,0.15)]' :
            'bg-[rgba(248,81,73,0.15)]'
          }`}>
            {signal.score}分
          </span>
          {/* AI评分按钮 + 综合得分 */}
          {aiScore === null ? (
            <button
              onClick={handleAIScore}
              disabled={aiLoading}
              className="text-[10px] text-[#bc8cff] hover:text-[#d2a8ff] bg-[rgba(188,140,255,0.1)] px-1.5 py-0.5 rounded cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap"
              title="调用AI对信号进行综合评分"
            >
              {aiLoading ? '···' : '🤖 AI评分'}
            </button>
          ) : (
            <>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${
                aiScore >= 70 ? 'text-[#3fb950] bg-[rgba(63,185,80,0.15)]' :
                aiScore >= 50 ? 'text-[#d29922] bg-[rgba(210,153,34,0.15)]' :
                'text-[#f85149] bg-[rgba(248,81,73,0.15)]'
              }`} title={`AI评分 ${aiScore} 分`}>AI {aiScore}分</span>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${
                combinedScore !== null && combinedScore >= 70 ? 'text-[#3fb950] bg-[rgba(63,185,80,0.15)]' :
                combinedScore !== null && combinedScore >= 50 ? 'text-[#d29922] bg-[rgba(210,153,34,0.15)]' :
                'text-[#f85149] bg-[rgba(248,81,73,0.15)]'
              }`} title={`综合得分 = 策略${signal.score}×70% + AI${aiScore}×30%`}>综合{combinedScore}分</span>
              {aiRec && (
                <span className="text-[10px] text-[#bc8cff] bg-[rgba(188,140,255,0.1)] px-1.5 py-0.5 rounded whitespace-nowrap">{aiRec}</span>
              )}
            </>
          )}
          {bwNote && <Badge variant="outline" className="text-yellow-400 border-yellow-400/40 text-[10px]">{bwNote}</Badge>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* 趋势状态标签（5级） */}
          <span className={`text-xs font-bold px-2 py-0.5 rounded whitespace-nowrap ${
            signal.trendLabel === '共振上行' ? 'bg-[rgba(248,81,73,0.15)] text-[#f85149]' :
            signal.trendLabel === '短线偏多' ? 'bg-[rgba(240,136,62,0.15)] text-[#f0883e]' :
            signal.trendLabel === '趋势平缓' ? 'bg-[rgba(210,153,34,0.15)] text-[#d29922]' :
            'bg-[rgba(63,185,80,0.15)] text-[#3fb950]'
          }`}>
            {signal.trendLabel}
          </span>
          {/* MA60 确认徽章 */}
          {signal.ma60Slope > 0 ? (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[rgba(240,136,62,0.12)] text-[#f0883e] whitespace-nowrap">MA60 ✓</span>
          ) : (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[rgba(63,185,80,0.08)] text-[#3fb950]/60 whitespace-nowrap">MA60 ✗</span>
          )}
          <span className="text-[#8b949e] text-xs whitespace-nowrap">{formatTime(signal.timestamp)}</span>
        </div>
      </div>

      {/* 价格区 */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-[#0d1117] rounded-lg p-2">
          <div className="text-[10px] text-[#8b949e] mb-1">当前价</div>
          <div className="text-white font-bold text-lg">{signal.price.toFixed(2)}</div>
        </div>
        <div className="bg-[#0d1117] rounded-lg p-2">
          <div className="text-[10px] text-[#8b949e] mb-1">建议买入</div>
          <div className="text-[#58a6ff] font-bold text-lg">{signal.suggestBuyPrice.toFixed(2)}</div>
        </div>
        <div className="bg-[#0d1117] rounded-lg p-2">
          <div className="text-[10px] text-[#8b949e] mb-1">{signal.stopLossType}</div>
          <div className="text-[#f85149] font-bold text-lg">{signal.stopLossPrice.toFixed(2)}</div>
        </div>
      </div>

      {/* 止盈分批（v2: +8%/+15%/+25%） */}
      <div className="grid grid-cols-3 gap-2 text-center text-xs">
        <div className="bg-[rgba(63,185,80,0.08)] border border-[rgba(63,185,80,0.2)] rounded p-1.5">
          <div className="text-[#8b949e]">第1批止盈(1/3)</div>
          <div className="text-[#3fb950] font-bold">{(signal.suggestBuyPrice * 1.08).toFixed(2)}<span className="text-[10px] ml-1">+8%</span></div>
        </div>
        <div className="bg-[rgba(63,185,80,0.08)] border border-[rgba(63,185,80,0.2)] rounded p-1.5">
          <div className="text-[#8b949e]">第2批止盈(1/3)</div>
          <div className="text-[#3fb950] font-bold">{(signal.suggestBuyPrice * 1.15).toFixed(2)}<span className="text-[10px] ml-1">+15%</span></div>
        </div>
        <div className="bg-[rgba(63,185,80,0.08)] border border-[rgba(63,185,80,0.2)] rounded p-1.5">
          <div className="text-[#8b949e]">全部止盈</div>
          <div className="text-[#3fb950] font-bold">{(signal.suggestBuyPrice * 1.25).toFixed(2)}<span className="text-[10px] ml-1">+25%</span></div>
        </div>
      </div>

      {/* 深度优化指标 */}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[#8b949e]">
        <span>布林中轨 <span className="text-white">{signal.bollInfo.middle.toFixed(2)}</span></span>
        <span>ENE下轨 <span className="text-white">{signal.eneInfo.lower.toFixed(2)}</span></span>
        <span>带宽 <span className="text-white">{signal.bollInfo.bandwidth.toFixed(1)}%</span></span>
        <span>RSI14 <span className={rsiColor}>{signal.rsi14.toFixed(1)}</span></span>
        <span>量比 <span className={signal.volumeRatio >= 1 ? 'text-[#3fb950]' : 'text-[#f85149]'}>{signal.volumeRatio.toFixed(1)}x</span></span>
        <span>振幅 <span className="text-white">{signal.avgAmplitude.toFixed(1)}%</span></span>
        <span>ENE <span className="text-[#bc8cff]">{signal.eneParams}</span></span>
      </div>

      {/* 评分明细（折叠展开） */}
      <details className="text-xs">
        <summary className="text-[#8b949e] cursor-pointer hover:text-[#e6edf3]">
          评分明细 ({signal.scoreBreakdown.length} 项)
        </summary>
        <div className="mt-2 space-y-0.5 bg-[#0d1117] rounded p-2">
          {signal.scoreBreakdown.map((item, i) => (
            <div key={i} className="text-[#8b949e]">{item}</div>
          ))}
        </div>
      </details>

      {/* 信号原因 */}
      <div className="text-xs text-[#8b949e] bg-[#0d1117] rounded p-2 leading-relaxed">
        {signal.reason}
      </div>

      {/* 买入按钮 */}
      <Button
        onClick={handleBuy}
        className="w-full bg-[#3fb950] hover:bg-[#2ea043] text-black font-bold text-sm h-9"
      >
        📌 记录买入 @ {signal.price.toFixed(2)}
      </Button>

      {/* K线图模态框 */}
      {showKLine && (
        <KLineModal
          code={signal.code}
          name={signal.name}
          onClose={() => setShowKLine(false)}
        />
      )}

      {/* 买入提示 Toast */}
      {buyToast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-300">
          <div className="bg-[#3fb950]/90 text-white px-5 py-3 rounded-xl shadow-lg flex items-center gap-3 text-sm font-bold">
            <span className="text-lg">✅</span>
            <div>
              <div>已记录买入</div>
              <div className="font-normal text-white/80 text-xs">{signal.name} @ {signal.price.toFixed(2)} · 1,000股</div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------- 交易记录行 ----------
function TradeRow({
  trade,
  onSell,
  onSell1Third,
  onSell2Third,
  hasAlert,
}: {
  trade: TradeRecord
  onSell: () => void
  onSell1Third: () => void
  onSell2Third: () => void
  hasAlert: boolean
}) {
  const [showKLine, setShowKLine] = useState(false)
  const isProfit = trade.profitPercent >= 0
  const profitColor = isProfit ? 'text-[#f85149]' : 'text-[#3fb950]' // A股：涨红跌绿

  // 短日期格式化 MM/DD
  const fmtDate = (ts: number) => {
    const d = new Date(ts)
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
  }

  const shares = trade.shares || 1000
  const sharesPerTranche = Math.floor(shares / 3) // 333
  const remainingShares = shares - (trade.sold1Third ? sharesPerTranche : 0) - (trade.sold2Third ? sharesPerTranche : 0)

  // 计算已实现盈亏（分批卖出的部分）
  const realizedProfit1 = trade.sold1Third && trade.sellPrice1
    ? (trade.sellPrice1 - trade.buyPrice) * sharesPerTranche
    : 0
  const realizedProfit2 = trade.sold2Third && trade.sellPrice2
    ? (trade.sellPrice2 - trade.buyPrice) * sharesPerTranche
    : 0
  const realizedTotal = realizedProfit1 + realizedProfit2

  // 持仓中未实现盈亏 / 已卖出时全部剩余仓位盈亏
  let unrealizedProfit: number
  if (trade.status === 'sold') {
    // 全部卖出：剩余仓位按 sellPrice 计算
    unrealizedProfit = trade.sellPrice
      ? (trade.sellPrice - trade.buyPrice) * remainingShares
      : 0
  } else {
    // 持仓中：按当前价计算剩余仓位
    unrealizedProfit = (trade.currentPrice - trade.buyPrice) * remainingShares
  }

  const totalProfitAmount = realizedTotal + unrealizedProfit

  // 已卖出且分批卖过 → 显示明细
  const showPartialBreakdown = trade.status === 'sold' && (trade.sold1Third || trade.sold2Third)

  const getBorderClass = () => {
    if (trade.status === 'sold') return 'border-[#30363d] opacity-70'
    if (trade.profitPercent <= -8) return 'border-[#f85149] shadow-sm shadow-red-900/30'
    if (trade.profitPercent >= 20) return 'border-[#3fb950] shadow-sm shadow-green-900/30'
    if (hasAlert) return 'border-[#d29922] shadow-sm shadow-yellow-900/30'
    return 'border-[#30363d]'
  }

  return (
    <div className={`bg-[#161b22] border rounded-xl p-4 ${getBorderClass()} relative`}>
      {/* 卖出提示角标 */}
      {hasAlert && trade.status === 'holding' && (
        <div className="absolute -top-2 -right-2 bg-[#f85149] text-white text-[10px] font-bold px-2 py-0.5 rounded-full animate-pulse">
          ⚡ 卖出提示
        </div>
      )}

      <div className="flex items-start justify-between gap-2">
        {/* 左侧信息 */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-2">
            <span
              className="text-white font-bold cursor-pointer hover:text-[#58a6ff] hover:underline transition-colors"
              onClick={() => setShowKLine(true)}
              title="点击查看K线图"
            >
              {trade.name}
            </span>
            <span className="text-[#8b949e] text-xs">{trade.code}</span>
            <Badge
              variant="outline"
              className={`text-[10px] ${trade.status === 'holding' ? 'text-[#58a6ff] border-[#58a6ff]/40' : 'text-[#8b949e] border-[#8b949e]/40'}`}
            >
              {trade.status === 'holding' ? '持仓中' : '已卖出'}
            </Badge>
          </div>

          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-[#8b949e]">
            <span>买入价 <span className="text-white">{trade.buyPrice.toFixed(2)}</span></span>
            <span>当前价 <span className="text-white">{trade.currentPrice.toFixed(2)}</span></span>
            <span>买入日期 <span className="text-white">{new Date(trade.buyTime).toLocaleDateString('zh-CN')}</span></span>
            <span>止损价 <span className="text-[#f85149]">{trade.stopLossPrice.toFixed(2)}</span></span>
            <span>持有天数 <span className="text-white">{trade.daysHeld}天</span></span>
            <span>最高价 <span className="text-white">{trade.peakPrice.toFixed(2)}</span></span>
            {trade.status === 'sold' && (
              <>
                <span>卖出价 <span className="text-white">{trade.sellPrice?.toFixed(2)}</span></span>
                <span className="col-span-2">原因 <span className="text-[#d29922]">{trade.sellReason}</span></span>
              </>
            )}
          </div>

          {/* 分批盈亏明细（已卖出且有分批操作时） */}
          {showPartialBreakdown && (
            <div className="mt-3 pt-3 border-t border-[#30363d]">
              <div className="text-[10px] text-[#8b949e] mb-2">分批盈亏明细（{shares}股，每批{sharesPerTranche}股）</div>
              <div className="space-y-1 text-xs">
                {trade.sold1Third && trade.sellPrice1 && (
                  <div className="flex justify-between">
                    <span>第①批（+8%）卖{sharesPerTranche}股 @{trade.sellPrice1.toFixed(2)}</span>
                    <span className={realizedProfit1 >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}>
                      {realizedProfit1 >= 0 ? '+' : ''}¥{realizedProfit1.toFixed(0)}
                    </span>
                  </div>
                )}
                {trade.sold2Third && trade.sellPrice2 && (
                  <div className="flex justify-between">
                    <span>第②批（+15%）卖{sharesPerTranche}股 @{trade.sellPrice2.toFixed(2)}</span>
                    <span className={realizedProfit2 >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}>
                      {realizedProfit2 >= 0 ? '+' : ''}¥{realizedProfit2.toFixed(0)}
                    </span>
                  </div>
                )}
                {trade.sellPrice && (
                  <div className="flex justify-between">
                    <span>第③批（剩余）卖{remainingShares}股 @{trade.sellPrice.toFixed(2)}</span>
                    <span className={unrealizedProfit >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}>
                      {unrealizedProfit >= 0 ? '+' : ''}¥{unrealizedProfit.toFixed(0)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between pt-1 border-t border-[#30363d]/50 font-bold">
                  <span>合计</span>
                  <span className={totalProfitAmount >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}>
                    {totalProfitAmount >= 0 ? '+' : ''}¥{totalProfitAmount.toFixed(0)}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 右侧盈亏 */}
        <div className="text-right flex-shrink-0">
          <div className={`text-2xl font-bold ${profitColor}`}>
            {isProfit ? '+' : ''}{trade.profitPercent.toFixed(2)}%
          </div>
          <div className={`text-sm font-mono mt-0.5 ${profitColor}`}>
            {totalProfitAmount >= 0 ? '+' : ''}¥{totalProfitAmount.toFixed(0)}
          </div>
          {trade.status === 'holding' && (
            <div className="flex flex-col gap-1 mt-2">
              <Button
                onClick={onSell}
                size="sm"
                variant="outline"
                className="border-[#f85149]/40 text-[#f85149] hover:bg-[#f85149]/10 text-xs h-7"
              >
                全部卖出
              </Button>
            </div>
          )}
          {trade.status === 'sold' && (
            <div className="text-[10px] text-[#8b949e] mt-1">
              {trade.sellTime ? formatDateTime(trade.sellTime) : ''}
            </div>
          )}
        </div>
      </div>

      {/* 买卖记录时间线 */}
      <div className="mt-3 pt-3 border-t border-[#30363d]">
        <div className="text-[10px] text-[#8b949e] mb-2">买卖记录</div>
        <div className="space-y-1.5">
          {/* 买入 */}
          <div className="flex items-center gap-2 text-xs">
            <span className="w-4 h-4 rounded-full bg-[#f0883e]/20 flex items-center justify-center shrink-0">
              <span className="text-[10px] text-[#f0883e] leading-none">买</span>
            </span>
            <span className="text-[#8b949e] w-16 shrink-0">{fmtDate(trade.buyTime)}</span>
            <span className="text-[#e6edf3]">{shares}股</span>
            <span className="text-[#8b949e]">@¥{trade.buyPrice.toFixed(2)}</span>
            <span className="text-[#484f58] ml-auto">{formatTime(trade.buyTime)}</span>
          </div>
          {/* 第①批卖出 */}
          {trade.sold1Third && trade.sellPrice1 && (
            <div className="flex items-center gap-2 text-xs">
              <span className="w-4 h-4 rounded-full bg-[#3fb950]/20 flex items-center justify-center shrink-0">
                <span className="text-[10px] text-[#3fb950] leading-none">卖</span>
              </span>
              <span className="text-[#8b949e] w-16 shrink-0">{trade.sellTime1 ? fmtDate(trade.sellTime1) : '—'}</span>
              <span className="text-[#e6edf3]">{sharesPerTranche}股</span>
              <span className="text-[#8b949e]">@¥{trade.sellPrice1.toFixed(2)}</span>
              <span className={`ml-auto text-right ${realizedProfit1 >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                {realizedProfit1 >= 0 ? '+' : ''}¥{realizedProfit1.toFixed(0)}
              </span>
              <span className="text-[10px] text-[#d29922]">+8%止盈</span>
            </div>
          )}
          {/* 第②批卖出 */}
          {trade.sold2Third && trade.sellPrice2 && (
            <div className="flex items-center gap-2 text-xs">
              <span className="w-4 h-4 rounded-full bg-[#3fb950]/20 flex items-center justify-center shrink-0">
                <span className="text-[10px] text-[#3fb950] leading-none">卖</span>
              </span>
              <span className="text-[#8b949e] w-16 shrink-0">{trade.sellTime2 ? fmtDate(trade.sellTime2) : '—'}</span>
              <span className="text-[#e6edf3]">{sharesPerTranche}股</span>
              <span className="text-[#8b949e]">@¥{trade.sellPrice2.toFixed(2)}</span>
              <span className={`ml-auto text-right ${realizedProfit2 >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                {realizedProfit2 >= 0 ? '+' : ''}¥{realizedProfit2.toFixed(0)}
              </span>
              <span className="text-[10px] text-[#d29922]">+15%止盈</span>
            </div>
          )}
          {/* 全部卖出 */}
          {trade.status === 'sold' && trade.sellPrice && (
            <div className="flex items-center gap-2 text-xs">
              <span className="w-4 h-4 rounded-full bg-[#f85149]/20 flex items-center justify-center shrink-0">
                <span className="text-[10px] text-[#f85149] leading-none">清</span>
              </span>
              <span className="text-[#8b949e] w-16 shrink-0">{trade.sellTime ? fmtDate(trade.sellTime) : '—'}</span>
              <span className="text-[#e6edf3]">{remainingShares}股</span>
              <span className="text-[#8b949e]">@¥{trade.sellPrice.toFixed(2)}</span>
              <span className={`ml-auto text-right ${unrealizedProfit >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                {unrealizedProfit >= 0 ? '+' : ''}¥{unrealizedProfit.toFixed(0)}
              </span>
              <span className="text-[10px] text-[#484f58]">{trade.sellReason?.slice(0, 10) || '全部卖出'}</span>
            </div>
          )}
        </div>
      </div>

      {/* 分批止盈操作区（持仓中） */}
      {trade.status === 'holding' && (
        <div className="mt-3 flex gap-2 text-xs">
          <button
            onClick={onSell1Third}
            disabled={trade.sold1Third}
            className={`flex-1 rounded p-1.5 text-center transition-colors ${
              trade.sold1Third
                ? 'bg-[#0d1117] text-[#8b949e] opacity-50 cursor-not-allowed'
                : trade.profitPercent >= 8
                  ? 'bg-[rgba(63,185,80,0.15)] text-[#3fb950] cursor-pointer hover:bg-[rgba(63,185,80,0.25)]'
                  : 'bg-[#0d1117] text-[#8b949e] cursor-not-allowed'
            }`}
          >
            {trade.sold1Third ? '✅ 已卖1/3' : trade.profitPercent >= 8 ? '📤 卖1/3 (+8%)' : `+8% 差${(8 - trade.profitPercent).toFixed(1)}%`}
          </button>
          <button
            onClick={onSell2Third}
            disabled={trade.sold2Third || !trade.sold1Third}
            className={`flex-1 rounded p-1.5 text-center transition-colors ${
              trade.sold2Third
                ? 'bg-[#0d1117] text-[#8b949e] opacity-50 cursor-not-allowed'
                : trade.profitPercent >= 15 && trade.sold1Third
                  ? 'bg-[rgba(63,185,80,0.15)] text-[#3fb950] cursor-pointer hover:bg-[rgba(63,185,80,0.25)]'
                  : 'bg-[#0d1117] text-[#8b949e] cursor-not-allowed'
            }`}
          >
            {trade.sold2Third ? '✅ 已卖1/3' : trade.profitPercent >= 15 ? '📤 卖1/3 (+15%)' : `+15% 差${Math.max(0, 15 - trade.profitPercent).toFixed(1)}%`}
          </button>
          <div className={`flex-1 rounded p-1.5 text-center ${trade.profitPercent >= 25 ? 'bg-[rgba(63,185,80,0.15)] text-[#3fb950]' : 'bg-[#0d1117] text-[#8b949e]'}`}>
            {trade.profitPercent >= 25 ? '🎉 全清 (+25%)' : `+25% 差${Math.max(0, 25 - trade.profitPercent).toFixed(1)}%`}
          </div>
        </div>
      )}
      {/* K线图模态框 */}
      {showKLine && (
        <KLineModal
          code={trade.code}
          name={trade.name}
          buyPrice={trade.buyPrice}
          buyTime={trade.buyTime}
          onClose={() => setShowKLine(false)}
        />
      )}
    </div>
  )
}

// ---------- 单股查询组件 ----------
function StockLookup({
  lookupStock,
  lookupResult,
  lookupLoading,
  onBuy,
  onScanAll,
  isScanning,
}: {
  lookupStock: (keyword: string) => void
  lookupResult: LookupResult | null
  lookupLoading: boolean
  onBuy: (signal: StrategySignal) => void
  onScanAll: () => void
  isScanning: boolean
}) {
  const [keyword, setKeyword] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const [lookupProfile, setLookupProfile] = useState<{ industry: string; concept: string } | null>(null)

  // 查询结果变化时加载行业信息
  useEffect(() => {
    if (!lookupResult || !lookupResult.code) { setLookupProfile(null); return }
    let cancelled = false
    fetch(`http://localhost:3001/api/profile/${encodeURIComponent(lookupResult.code)}`)
      .then(r => r.json())
      .then(data => { if (!cancelled) setLookupProfile(data) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [lookupResult?.code])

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

  // 提取诊断数据（signal 或 no_signal 都有诊断信息）
  const signal = lookupResult?.status === 'signal' ? lookupResult.signal : null
  const diag = lookupResult?.status === 'no_signal' ? lookupResult.diagnostics : null

  return (
    <div>
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Input
            ref={inputRef}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入股票名称/代码查询，留空则扫描全市场..."
            className="bg-[#161b22] border-[#30363d] text-[#e6edf3] placeholder:text-[#484f58] h-9 text-sm"
          />
        </div>
        <Button
          size="sm"
          onClick={handleSearch}
          disabled={isBusy}
          className="bg-[#58a6ff] hover:bg-[#4c96e8] text-white text-xs"
        >
          {isBusy ? (lookupLoading ? '分析中...' : '扫描中...') : keyword.trim() ? '查询分析' : '扫描市场'}
        </Button>
      </div>

      {/* 错误状态 */}
      {lookupResult?.status === 'error' && (
        <div className="mt-3 bg-[#161b22] border border-[#f85149]/30 rounded-lg p-4">
          <div className="flex items-center gap-2 text-[#f85149] text-sm">
            <span>⚠️</span>
            <span>{lookupResult.error || '查询失败'}</span>
          </div>
        </div>
      )}

      {/* 买入信号结果 */}
      {signal && (
        <div className="mt-3 bg-[#161b22] border border-[#3fb950]/30 rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[#e6edf3] font-bold text-base">{signal.name}</span>
              <span className="text-[#8b949e] text-xs">{signal.code.slice(2)}</span>
              <span className="text-[#58a6ff] text-xs font-mono">{signal.price.toFixed(2)}</span>
              {lookupProfile && (lookupProfile.industry || lookupProfile.concept) && (
                <span className="text-[10px] text-[#bc8cff] bg-[rgba(188,140,255,0.1)] px-1.5 py-0.5 rounded max-w-[220px] truncate" title={`${lookupProfile.industry} | ${lookupProfile.concept}`}>
                  {lookupProfile.industry}{lookupProfile.industry && lookupProfile.concept ? ' · ' : ''}{lookupProfile.concept}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span className="text-lg font-bold text-[#3fb950]">{signal.score}分</span>
              <Button
                size="sm"
                onClick={() => onBuy(signal)}
                className="bg-[#f85149] hover:bg-[#da3633] text-white text-xs"
              >
                买入
              </Button>
            </div>
          </div>

          {/* 信号详情 */}
          <div className="grid grid-cols-4 gap-2 text-xs mb-3">
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">建议买入价</div>
              <div className="text-[#58a6ff] font-mono">{signal.suggestBuyPrice.toFixed(2)}</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">目标卖出价</div>
              <div className="text-[#3fb950] font-mono">{signal.suggestSellPrice.toFixed(2)}</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">止损价</div>
              <div className="text-[#f85149] font-mono">{signal.stopLossPrice.toFixed(2)}</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">止损类型</div>
              <div className="text-[#e6edf3]">{signal.stopLossType}</div>
            </div>
          </div>

          {/* 策略指标 */}
          <div className="grid grid-cols-5 gap-2 text-xs mb-3">
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">RSI(14)</div>
              <div className="text-[#e6edf3] font-mono">{signal.rsi14.toFixed(1)}</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">趋势判断</div>
              <div className={`font-mono font-bold text-xs ${signal.ma20Slope > 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>{signal.trendLabel}</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">MA20</div>
              <div className={`font-mono ${signal.ma20Slope > 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>{signal.ma20Slope > 0 ? '+' : ''}{signal.ma20Slope.toFixed(2)}%</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">MA60</div>
              <div className={`font-mono text-[10px] ${signal.ma60Slope > 0 ? 'text-[#f0883e]' : 'text-[#3fb950]'}`}>{signal.ma60Slope > 0 ? '+' : ''}{signal.ma60Slope.toFixed(2)}%</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">量比</div>
              <div className="text-[#e6edf3] font-mono">{signal.volumeRatio.toFixed(1)}x</div>
            </div>
            <div className="bg-[#0d1117] rounded p-2 col-span-5 lg:col-span-2">
              <div className="text-[#8b949e] mb-0.5">日均振幅</div>
              <div className="text-[#e6edf3] font-mono">{signal.avgAmplitude.toFixed(1)}%</div>
            </div>
          </div>

          {/* 布林+ENE */}
          <div className="grid grid-cols-3 gap-2 text-xs mb-3">
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">布林带</div>
              <div className="text-[#e6edf3] font-mono text-[10px]">
                上{signal.bollInfo.upper.toFixed(2)} / 中{signal.bollInfo.middle.toFixed(2)} / 下{signal.bollInfo.lower.toFixed(2)}
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">ENE ({signal.eneParams})</div>
              <div className="text-[#e6edf3] font-mono text-[10px]">
                上{signal.eneInfo.upper.toFixed(2)} / 中{signal.eneInfo.middle.toFixed(2)} / 下{signal.eneInfo.lower.toFixed(2)}
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">触发原因</div>
              <div className="text-[#d29922] text-[10px] leading-tight">{signal.reason}</div>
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
        </div>
      )}

      {/* 无买入信号 — 展示为什么不值得买 */}
      {diag && (
        <div className="mt-3 bg-[#161b22] border border-[#f85149]/30 rounded-lg p-4">
          {/* 头部 */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[#e6edf3] font-bold text-base">{lookupResult!.name}</span>
              <span className="text-[#8b949e] text-xs">{lookupResult!.code.slice(2)}</span>
              <span className="text-[#58a6ff] text-xs font-mono">{lookupResult!.price.toFixed(2)}</span>
              {lookupProfile && (lookupProfile.industry || lookupProfile.concept) && (
                <span className="text-[10px] text-[#bc8cff] bg-[rgba(188,140,255,0.1)] px-1.5 py-0.5 rounded max-w-[220px] truncate" title={`${lookupProfile.industry} | ${lookupProfile.concept}`}>
                  {lookupProfile.industry}{lookupProfile.industry && lookupProfile.concept ? ' · ' : ''}{lookupProfile.concept}
                </span>
              )}
            </div>
            <span className="text-lg font-bold text-[#f85149]">{diag.score}分</span>
          </div>

          {/* 失败原因总结 */}
          <div className="bg-[rgba(248,81,73,0.08)] border border-[#f85149]/20 rounded-lg p-3 mb-3">
            <div className="flex items-start gap-2">
              <span className="text-[#f85149] text-sm shrink-0 mt-0.5">🚫</span>
              <div>
                <div className="text-[#f85149] text-sm font-medium">{diag.failReason}</div>
                {diag.failDetails.length > 0 && (
                  <div className="mt-2 space-y-0.5">
                    {diag.failDetails.map((d, i) => (
                      <div key={i} className="text-[#8b949e] text-xs">{d}</div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 策略指标（即使无信号也展示） */}
          <div className="grid grid-cols-4 gap-2 text-xs mb-3">
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">RSI(14)</div>
              <div className={`font-mono ${diag.rsi14 < 30 ? 'text-[#3fb950]' : diag.rsi14 > 70 ? 'text-[#f85149]' : 'text-[#e6edf3]'}`}>
                {isNaN(diag.rsi14) ? '-' : diag.rsi14.toFixed(1)}
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">MA60斜率</div>
              <div className={`font-mono ${diag.ma60Slope > 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                {diag.ma60Slope > 0 ? '+' : ''}{diag.ma60Slope.toFixed(2)}%
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">量比</div>
              <div className={`font-mono ${diag.volumeRatio >= 1 ? 'text-[#3fb950]' : diag.volumeRatio >= 0.5 ? 'text-[#d29922]' : 'text-[#f85149]'}`}>
                {diag.volumeRatio.toFixed(1)}x
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">日均振幅</div>
              <div className={`font-mono ${diag.avgAmplitude >= 3 && diag.avgAmplitude <= 8 ? 'text-[#3fb950]' : 'text-[#d29922]'}`}>
                {diag.avgAmplitude.toFixed(1)}%
              </div>
            </div>
          </div>

          {/* 布林+ENE 价格位置 */}
          <div className="grid grid-cols-3 gap-2 text-xs mb-3">
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">布林带</div>
              <div className="text-[#e6edf3] font-mono text-[10px]">
                上{diag.boll.upper.toFixed(2)} / 中{diag.boll.middle.toFixed(2)} / 下{diag.boll.lower.toFixed(2)}
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">ENE ({diag.eneParams})</div>
              <div className="text-[#e6edf3] font-mono text-[10px]">
                上{diag.ene.upper.toFixed(2)} / 中{diag.ene.middle.toFixed(2)} / 下{diag.ene.lower.toFixed(2)}
              </div>
            </div>
            <div className="bg-[#0d1117] rounded p-2">
              <div className="text-[#8b949e] mb-0.5">价格位置</div>
              <div className="text-[#d29922] text-[10px] leading-tight">
                {diag.isNearEneLower ? '贴近ENE下轨' : diag.isNearBollSupport ? '布林支撑区' : '远离支撑区域'}
              </div>
            </div>
          </div>

          {/* 评分明细 */}
          <div className="text-xs">
            <div className="text-[#8b949e] mb-1">评分明细</div>
            <div className="flex flex-wrap gap-1">
              {diag.scoreBreakdown.map((item, i) => (
                <span key={i} className={`px-2 py-0.5 rounded text-[#e6edf3] ${
                  item.startsWith('❌') ? 'bg-[rgba(248,81,73,0.12)] text-[#f85149]' :
                  item.startsWith('⚠️') || item.startsWith('📉') ? 'bg-[rgba(210,153,34,0.12)] text-[#d29922]' :
                  'bg-[#0d1117]'
                }`}>{item}</span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------- 行情表格组件 ----------
function QuotesTable({ quotes, holdingCodes }: { quotes: import('@/types').StockQuote[]; holdingCodes: Set<string> }) {
  // 排序：涨幅从高到低
  const sorted = [...quotes].sort((a, b) => b.changePercent - a.changePercent)

  const upCount = sorted.filter(q => q.changePercent > 0).length
  const downCount = sorted.filter(q => q.changePercent < 0).length
  const flatCount = sorted.filter(q => q.changePercent === 0).length
  const limitUpCount = sorted.filter(q => q.changePercent >= 9.5).length
  const limitDownCount = sorted.filter(q => q.changePercent <= -9.5).length

  return (
    <div>
      {/* 统计概览 */}
      <div className="grid grid-cols-3 md:grid-cols-6 gap-3 mb-4">
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-3 text-center">
          <div className="text-[10px] text-[#8b949e] mb-1">总数</div>
          <div className="text-lg font-bold text-[#e6edf3]">{sorted.length.toLocaleString()}</div>
        </div>
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-3 text-center">
          <div className="text-[10px] text-[#8b949e] mb-1">上涨</div>
          <div className="text-lg font-bold text-[#f85149]">{upCount.toLocaleString()}</div>
        </div>
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-3 text-center">
          <div className="text-[10px] text-[#8b949e] mb-1">下跌</div>
          <div className="text-lg font-bold text-[#3fb950]">{downCount.toLocaleString()}</div>
        </div>
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-3 text-center">
          <div className="text-[10px] text-[#8b949e] mb-1">平盘</div>
          <div className="text-lg font-bold text-[#8b949e]">{flatCount.toLocaleString()}</div>
        </div>
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-3 text-center">
          <div className="text-[10px] text-[#8b949e] mb-1">涨停</div>
          <div className="text-lg font-bold text-[#f85149]">{limitUpCount}</div>
        </div>
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-3 text-center">
          <div className="text-[10px] text-[#8b949e] mb-1">跌停</div>
          <div className="text-lg font-bold text-[#3fb950]">{limitDownCount}</div>
        </div>
      </div>

      {/* 表格 */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-xl overflow-hidden">
        <ScrollArea className="h-[60vh]">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[#1c2128] z-10">
              <tr className="text-[#8b949e] border-b border-[#30363d]">
                <th className="text-left py-2.5 px-3 font-medium">代码</th>
                <th className="text-left py-2.5 px-3 font-medium">名称</th>
                <th className="text-right py-2.5 px-3 font-medium">最新价</th>
                <th className="text-right py-2.5 px-3 font-medium">涨跌额</th>
                <th className="text-right py-2.5 px-3 font-medium">涨跌幅</th>
                <th className="text-right py-2.5 px-3 font-medium hidden md:table-cell">成交量(手)</th>
                <th className="text-right py-2.5 px-3 font-medium hidden md:table-cell">成交额(万)</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((q, i) => {
                const isUp = q.changePercent > 0
                const isDown = q.changePercent < 0
                const changeColor = isUp ? 'text-[#f85149]' : isDown ? 'text-[#3fb950]' : 'text-[#8b949e]'
                const rowBg = i % 2 === 0 ? 'bg-[#0d1117]' : 'bg-[#161b22]'
                const isLimitUp = q.changePercent >= 9.5
                const isLimitDown = q.changePercent <= -9.5
                const rowHighlight = isLimitUp ? 'bg-[rgba(248,81,73,0.08)]' : isLimitDown ? 'bg-[rgba(63,185,80,0.08)]' : rowBg

                return (
                  <tr key={q.code} className={`border-b border-[#30363d]/30 ${rowHighlight} hover:bg-[#1c2128] transition-colors`}>
                    <td className="py-2 px-3 font-mono text-[#8b949e]">{q.code.replace(/^(sh|sz)/, '')}</td>
                    <td className="py-2 px-3 text-[#e6edf3] font-medium max-w-[100px] truncate" title={q.name}>
                      {q.name}
                      {holdingCodes.has(q.code) && (
                        <span className="ml-1.5 inline-flex items-center gap-0.5 text-[10px] font-bold text-[#f85149] bg-[rgba(248,81,73,0.12)] px-1.5 py-0.5 rounded">
                          <span className="w-1 h-1 bg-[#f85149] rounded-full" />
                          持仓
                        </span>
                      )}
                    </td>
                    <td className={`py-2 px-3 text-right font-mono font-bold ${changeColor}`}>{q.price.toFixed(2)}</td>
                    <td className={`py-2 px-3 text-right font-mono ${changeColor}`}>
                      {q.change >= 0 ? '+' : ''}{q.change.toFixed(2)}
                    </td>
                    <td className={`py-2 px-3 text-right font-mono font-bold ${changeColor}`}>
                      {q.changePercent >= 0 ? '+' : ''}{q.changePercent.toFixed(2)}%
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-[#8b949e] hidden md:table-cell">
                      {(q.volume / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-[#8b949e] hidden md:table-cell">
                      {(q.turnover / 10000).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ScrollArea>
      </div>
    </div>
  )
}

// ---------- 主界面 ----------
export default function App() {
  const {
    scanStatus,
    trades,
    scanLog,
    sellAlerts,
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
  } = useScanner()

  const [activeTab, setActiveTab] = useState('signals')
  // AI 评分缓存（key = stock code），供全局过滤/排序使用
  const [aiScores, setAiScores] = useState<Record<string, { score: number; rec: string }>>({})

  const handleAIScore = useCallback((code: string, score: number, rec: string) => {
    setAiScores(prev => ({ ...prev, [code]: { score, rec } }))
  }, [])

  const holdingTrades = trades.filter(t => t.status === 'holding')
  const closedTrades = trades.filter(t => t.status === 'sold')

  // 信号卡过滤 + 排序：综合≥80 且 共振上行优先
  const displaySignals = useMemo(() => {
    let result = [...scanStatus.signals]

    // 过滤：已评分的，综合得分 < 80 不显示
    result = result.filter(s => {
      const ai = aiScores[s.code]
      if (!ai) return true  // 未评分 → 显示
      const combined = Math.round(s.score * 0.7 + ai.score * 0.3)
      return combined >= 80
    })

    // 排序：共振上行优先，然后综合得分降序
    result.sort((a, b) => {
      const aiA = aiScores[a.code]
      const aiB = aiScores[b.code]
      const scoreA = aiA ? Math.round(a.score * 0.7 + aiA.score * 0.3) : a.score
      const scoreB = aiB ? Math.round(b.score * 0.7 + aiB.score * 0.3) : b.score

      // 共振上行排最前
      if (a.trendLabel === '共振上行' && b.trendLabel !== '共振上行') return -1
      if (a.trendLabel !== '共振上行' && b.trendLabel === '共振上行') return 1

      // 同为共振上行（或都不是）→ 综合分降序
      return scoreB - scoreA
    })

    return result
  }, [scanStatus.signals, aiScores])

  // 当前持仓实时盈亏汇总
  const holdingTotalCost = holdingTrades.reduce((sum, t) => sum + t.buyPrice * (t.shares || 1000), 0)
  const holdingTotalValue = holdingTrades.reduce((sum, t) => sum + t.currentPrice * (t.shares || 1000), 0)
  const holdingProfitAmount = holdingTotalValue - holdingTotalCost
  const holdingProfitPercent = holdingTotalCost > 0 ? (holdingProfitAmount / holdingTotalCost) * 100 : 0

  // 计算单笔交易的盈亏金额（含分批卖出）
  const getTradeProfitAmount = (t: TradeRecord): number => {
    const shares = t.shares || 1000
    const sharesPerTranche = Math.floor(shares / 3)
    let total = 0
    // 第1批
    if (t.sold1Third && t.sellPrice1) {
      total += (t.sellPrice1 - t.buyPrice) * sharesPerTranche
    }
    // 第2批
    if (t.sold2Third && t.sellPrice2) {
      total += (t.sellPrice2 - t.buyPrice) * sharesPerTranche
    }
    // 剩余（sellPrice 是最后全部卖出/剩余仓位卖出价）
    const remainingShares = shares - (t.sold1Third ? sharesPerTranche : 0) - (t.sold2Third ? sharesPerTranche : 0)
    if (t.sellPrice) {
      total += (t.sellPrice - t.buyPrice) * remainingShares
    }
    return total
  }

  const totalProfitAmount = closedTrades.reduce((sum, t) => sum + getTradeProfitAmount(t), 0)

  const totalProfit = closedTrades.reduce((sum, t) => sum + t.profitPercent, 0)
  const avgProfit = closedTrades.length > 0 ? totalProfit / closedTrades.length : 0
  const winCount = closedTrades.filter(t => t.profitPercent > 0).length
  const winRate = closedTrades.length > 0 ? (winCount / closedTrades.length) * 100 : 0

  // ===== 交易流水：从所有 trades 提取平坦事件列表 =====
  type TimelineEvent = {
    id: string
    tradeId: string
    timestamp: number
    code: string
    name: string
    action: 'buy' | 'sell_1' | 'sell_2' | 'sell_all'
    actionLabel: string
    actionBadge: string  // 徽章文字
    badgeColor: string
    shares: number
    price: number
    profitAmount: number
    profitPercent: number
    tag?: string
  }

  const timelineEvents: TimelineEvent[] = []
  // 保留全部 trades（含持仓中和已卖出，展示完整交易流水）
  for (const t of trades) {
    const sh = t.shares || 1000
    const shPer = Math.floor(sh / 3)
    const remaining = sh - (t.sold1Third ? shPer : 0) - (t.sold2Third ? shPer : 0)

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
    })

    // 第①批卖出
    if (t.sold1Third && t.sellPrice1) {
      const pnl = (t.sellPrice1 - t.buyPrice) * shPer
      const pnlPct = ((t.sellPrice1 - t.buyPrice) / t.buyPrice) * 100
      timelineEvents.push({
        id: `${t.id}-sell1`,
        tradeId: t.id,
        timestamp: t.sellTime1 || t.buyTime,
        code: t.code,
        name: t.name,
        action: 'sell_1',
        actionLabel: '卖①',
        actionBadge: '卖',
        badgeColor: 'bg-[#3fb950]/20 text-[#3fb950]',
        shares: shPer,
        price: t.sellPrice1,
        profitAmount: pnl,
        profitPercent: pnlPct,
        tag: '+8%止盈',
      })
    }

    // 第②批卖出
    if (t.sold2Third && t.sellPrice2) {
      const pnl = (t.sellPrice2 - t.buyPrice) * shPer
      const pnlPct = ((t.sellPrice2 - t.buyPrice) / t.buyPrice) * 100
      timelineEvents.push({
        id: `${t.id}-sell2`,
        tradeId: t.id,
        timestamp: t.sellTime2 || t.buyTime,
        code: t.code,
        name: t.name,
        action: 'sell_2',
        actionLabel: '卖②',
        actionBadge: '卖',
        badgeColor: 'bg-[#3fb950]/20 text-[#3fb950]',
        shares: shPer,
        price: t.sellPrice2,
        profitAmount: pnl,
        profitPercent: pnlPct,
        tag: '+15%止盈',
      })
    }

    // 全部卖出 / 清仓
    if (t.status === 'sold' && t.sellPrice) {
      const pnl = (t.sellPrice - t.buyPrice) * remaining
      const pnlPct = ((t.sellPrice - t.buyPrice) / t.buyPrice) * 100
      timelineEvents.push({
        id: `${t.id}-sellAll`,
        tradeId: t.id,
        timestamp: t.sellTime || t.buyTime,
        code: t.code,
        name: t.name,
        action: 'sell_all',
        actionLabel: '清仓',
        actionBadge: '清',
        badgeColor: 'bg-[#f85149]/20 text-[#f85149]',
        shares: remaining,
        price: t.sellPrice,
        profitAmount: pnl,
        profitPercent: pnlPct,
        tag: t.sellReason?.slice(0, 10) || '全部卖出',
      })
    }
  }

  // 按时间倒序排列
  timelineEvents.sort((a, b) => b.timestamp - a.timestamp)

  // 请求桌面通知权限
  useEffect(() => { requestNotificationPermission() }, [])

  // 扫描完成时弹出友好提示 + 自动切换到行情 Tab
  useEffect(() => {
    if (!scanResult) return
    const { totalScanned, matchedCount } = scanResult
    if (matchedCount > 0) {
      toast.success(
        `扫描完成！已扫描 ${totalScanned.toLocaleString()} 只股票，符合条件的有 ${matchedCount} 只`,
        { duration: 5000 }
      )
    } else {
      toast.info(
        `扫描完成！已扫描 ${totalScanned.toLocaleString()} 只股票，未找到符合条件的信号`,
        { duration: 4000 }
      )
    }
    // 自动切换到行情 Tab 显示所有股票
    setActiveTab('quotes')
  }, [scanResult])

  // 一键忽略所有卖出提示
  const dismissAllAlerts = useCallback(() => {
    sellAlerts.forEach(a => dismissSellAlert(`${a.tradeId}-${a.alertType}`))
  }, [sellAlerts, dismissSellAlert])

  const [strategy, setStrategy] = useState<'boll_ene' | 'three_board' | 'ai_analysis'>('boll_ene')

  return (
    <div className="h-screen bg-[#0d1117] text-[#e6edf3] flex flex-col overflow-hidden">
      {/* 策略切换栏 — 固定在顶部 */}
      <div className="bg-[#161b22] border-b border-[#30363d] px-6 py-1.5 sticky top-0 z-20 shrink-0">
        <div className="max-w-6xl mx-auto flex items-center gap-1">
          {([
            { key: 'boll_ene', label: 'BOLL+ENE 策略', color: '#58a6ff' },
            { key: 'three_board', label: '三板递增量', color: '#f85149' },
            { key: 'ai_analysis', label: '🤖 AI分析', color: '#3fb950' },
          ] as const).map(s => (
            <button
              key={s.key}
              onClick={() => setStrategy(s.key)}
              className={`px-4 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                strategy === s.key
                  ? 'bg-[#21262d] text-white border-b-2'
                  : 'text-[#8b949e] hover:text-[#e6edf3] hover:bg-[#21262d] border-b-2 border-transparent'
              }`}
              style={{ borderBottomColor: strategy === s.key ? s.color : 'transparent' }}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {strategy === 'three_board' ? (
        <div className="flex-1 overflow-y-auto min-h-0">
          <Suspense fallback={<div className="text-center py-20 text-[#8b949e]">加载中...</div>}>
            <ThreeBoardPanel />
          </Suspense>
        </div>
      ) : strategy === 'ai_analysis' ? (
        <div className="mx-auto px-6 py-4 flex-1 flex flex-col min-h-0" style={{ width: 1000 }}>
          <AIAnalysisPanel />
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto min-h-0">
      {/* 主动弹出卖出售警弹窗 */}
      <SellAlertModal
        alerts={sellAlerts}
        onConfirmSell={confirmSellFromAlert}
        onDismiss={dismissSellAlert}
        onSell1Third={handleSell1Third}
        onSell2Third={handleSell2Third}
        onDismissAll={dismissAllAlerts}
      />

      <Toaster richColors closeButton />

      {/* 顶部标题栏 */}
      <div className="border-b border-[#30363d] px-6 py-4">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold bg-gradient-to-r from-[#58a6ff] to-[#bc8cff] bg-clip-text text-transparent">
              BOLL+ENE 策略选股扫描仪
            </h1>
            <p className="text-[#8b949e] text-xs mt-0.5">
              {stockPoolLoaded
                ? `${market === 'sh' ? '上证' : market === 'sz' ? '深证' : '全市场'} ${scanStatus.totalStocks.toLocaleString()} 只股票（已剔除 ST/退市/科创板688）· 两阶段扫描`
                : '请先加载股票池'}
            </p>
          </div>

          <div className="flex items-center gap-3">
            {/* 市场选择器 */}
            <div className="flex bg-[#161b22] border border-[#30363d] rounded-lg overflow-hidden">
              {(['all', 'sh', 'sz'] as const).map(m => (
                <button
                  key={m}
                  onClick={() => switchMarket(m)}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                    market === m
                      ? 'bg-[#58a6ff] text-white'
                      : 'text-[#8b949e] hover:text-[#e6edf3] hover:bg-[#21262d]'
                  }`}
                >
                  {m === 'all' ? '全部' : m === 'sh' ? '上证' : '深证'}
                </button>
              ))}
            </div>

            {/* 股票池状态 */}
            {stockPoolLoaded ? (
              <Badge variant="outline" className="text-[#3fb950] border-[#3fb950]/40 text-xs">
                {scanStatus.totalStocks.toLocaleString()} 只
              </Badge>
            ) : (
              <Button
                size="sm"
                onClick={() => loadStockPool()}
                disabled={scanStatus.isScanning}
                className="bg-[#58a6ff] hover:bg-[#4c96e8] text-white font-bold text-xs"
              >
                {scanStatus.isScanning ? (
                  <span className="flex items-center gap-1.5">
                    <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    扫描中...
                  </span>
                ) : (
                  `加载${market === 'all' ? '全市场' : market === 'sh' ? '上证' : '深证'}股票池`
                )}
              </Button>
            )}

            {/* 卖出提示角标 */}
            {sellAlerts.length > 0 && (
              <button
                onClick={() => setActiveTab('holding')}
                className="relative flex items-center gap-1 bg-[#f85149]/10 border border-[#f85149]/40 rounded-lg px-3 py-1.5 text-[#f85149] text-xs font-bold hover:bg-[#f85149]/20"
              >
                🔔 {sellAlerts.length} 个卖出提示
                <span className="absolute -top-1 -right-1 w-2 h-2 bg-[#f85149] rounded-full animate-ping" />
              </button>
            )}

            {/* 持仓监控状态 */}
            {hasHolding && (
              <Badge variant="outline" className="text-[#3fb950] border-[#3fb950]/40 text-xs flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 bg-[#3fb950] rounded-full animate-pulse" />
                持仓监控中 · 30s
              </Badge>
            )}

            {/* 扫描进度 */}
            {scanStatus.isScanning && (
              <div className="flex items-center gap-2 text-xs text-[#8b949e]">
                <div className="w-2 h-2 bg-[#58a6ff] rounded-full animate-pulse" />
                {scanStatus.scannedCount.toLocaleString()}/{scanStatus.totalStocks.toLocaleString()}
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
          <span className="shrink-0">上次扫描: {scanStatus.lastScanTime ? formatTime(scanStatus.lastScanTime) : '--'}</span>
          <span className="shrink-0">信号: <span className="text-[#58a6ff]">{scanStatus.signals.length}</span>
            {displaySignals.length !== scanStatus.signals.length && (
              <span className="text-[#d29922]">（显示 {displaySignals.length}）</span>
            )}
          </span>
          <span className="shrink-0">持仓: <span className="text-white">{holdingTrades.length}</span></span>
          <span className="shrink-0">已平仓: {closedTrades.length}</span>
          {sellAlerts.length > 0 && (
            <span className="shrink-0">
              <span className="text-[#f85149] font-bold animate-pulse">🔔 {sellAlerts.length} 个卖出提示</span>
            </span>
          )}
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
          <StockLookup
            lookupStock={lookupStock}
            lookupResult={lookupResult}
            lookupLoading={lookupLoading}
            onBuy={handleBuy}
            onScanAll={triggerScan}
            isScanning={scanStatus.isScanning}
          />
        </div>
      </div>

      {/* 主内容 */}
      <div className="max-w-6xl mx-auto px-6 py-6">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="bg-[#0d1117] border border-[#30363d] p-1 rounded-lg mb-6 gap-1">
            <TabsTrigger
              value="quotes"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              行情
              {allQuotes.length > 0 && (
                <Badge className="ml-2 bg-[#bc8cff] text-white text-[10px] px-1.5 py-0 h-4">
                  {allQuotes.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="signals"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors"
            >
              买入信号
              {scanStatus.signals.length > 0 && (
                <Badge className="ml-2 bg-[#f85149] text-white text-[10px] px-1.5 py-0 h-4">
                  {scanStatus.signals.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="holding"
              className="data-[state=active]:bg-[#21262d] data-[state=active]:text-[#e6edf3] data-[state=active]:shadow-sm text-[#8b949e] hover:text-[#c9d1d9] px-4 py-2 text-sm rounded-md transition-colors relative"
            >
              持仓追踪
              {holdingTrades.length > 0 && (
                <Badge className="ml-2 bg-[#58a6ff] text-white text-[10px] px-1.5 py-0 h-4">
                  {holdingTrades.length}
                </Badge>
              )}
              {sellAlerts.length > 0 && (
                <span className="ml-1 w-2 h-2 bg-[#f85149] rounded-full inline-block animate-pulse" />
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

          {/* 行情 Tab */}
          <TabsContent value="quotes">
            {scanStatus.isScanning ? (
              /* 扫描中 Loading */
              <div className="text-center py-20">
                <div className="inline-flex items-center gap-3 text-[#58a6ff] mb-4">
                  <svg className="animate-spin h-8 w-8" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                </div>
                <div className="text-lg text-[#e6edf3] mb-2 font-medium">
                  {scanStatus.scanPhase === 1 ? '阶段1：行情快筛...' : '阶段2：K线精筛...'}
                </div>
                <div className="text-sm text-[#8b949e]">
                  {scanStatus.scannedCount.toLocaleString()} / {scanStatus.totalStocks.toLocaleString()} 只股票
                </div>
                <div className="mt-4 mx-auto max-w-xs h-2 bg-[#161b22] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-[#58a6ff] to-[#bc8cff] rounded-full transition-all duration-300"
                    style={{ width: `${scanStatus.totalStocks > 0 ? (scanStatus.scannedCount / scanStatus.totalStocks) * 100 : 0}%` }}
                  />
                </div>
              </div>
            ) : allQuotes.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📊</div>
                <div className="text-lg mb-2">暂无行情数据</div>
                <div className="text-sm">点击「扫描市场」后，所有股票实时行情将在此展示</div>
              </div>
            ) : (
              <QuotesTable quotes={allQuotes} holdingCodes={new Set(holdingTrades.map(t => t.code))} />
            )}
          </TabsContent>

          {/* 买入信号 Tab */}
          <TabsContent value="signals">
            {scanStatus.isScanning ? (
              /* 扫描中 Loading */
              <div className="text-center py-20">
                <div className="inline-flex items-center gap-3 text-[#f85149] mb-4">
                  <svg className="animate-spin h-8 w-8" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                </div>
                <div className="text-lg text-[#e6edf3] mb-2 font-medium">
                  {scanStatus.scanPhase === 1 ? '阶段1：行情快筛...' : '阶段2：K线精筛...'}
                </div>
                <div className="text-sm text-[#8b949e]">
                  {scanStatus.scanPhase === 1
                    ? `行情快筛: ${scanStatus.scannedCount.toLocaleString()} / ${scanStatus.totalStocks.toLocaleString()} 只`
                    : `K线精筛: ${scanStatus.scannedCount.toLocaleString()} / ${scanStatus.totalStocks.toLocaleString()} 只`}
                </div>
                <div className="mt-4 mx-auto max-w-xs h-2 bg-[#161b22] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-[#f85149] to-[#f5a623] rounded-full transition-all duration-300"
                    style={{ width: `${scanStatus.totalStocks > 0 ? (scanStatus.scannedCount / scanStatus.totalStocks) * 100 : 0}%` }}
                  />
                </div>
              </div>
            ) : displaySignals.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">🔍</div>
                <div className="text-lg mb-2">暂无买入信号</div>
                <div className="text-sm">
                  {scanStatus.signals.length > 0
                    ? `${scanStatus.signals.length} 个信号综合评分均 < 80，已全部过滤`
                    : stockPoolLoaded
                      ? '在上方查询框留空点击「扫描市场」，或输入股票名称/代码进行单股分析'
                      : '股票列表加载中，请稍候...'}
                </div>
              </div>
            ) : (
              <div className="relative">
                <div id="signal-top" />
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {displaySignals.map(signal => (
                  <SignalCard
                    key={signal.code + signal.timestamp}
                    signal={signal}
                    onBuy={() => handleBuy(signal)}
                    aiScoreData={aiScores[signal.code]}
                    onAIScore={(score, rec) => handleAIScore(signal.code, score, rec)}
                  />
                ))}
                </div>
                {/* 回到顶部按钮 */}
                {displaySignals.length > 3 && (
                  <button
                    onClick={() => document.getElementById('signal-top')?.scrollIntoView({ behavior: 'smooth' })}
                    className="fixed bottom-6 right-6 z-50 w-10 h-10 rounded-full bg-[#21262d] border border-[#30363d] text-[#58a6ff] hover:bg-[#30363d] hover:text-white shadow-lg flex items-center justify-center transition-all duration-200"
                    title="回到顶部"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="18 15 12 9 6 15" />
                    </svg>
                  </button>
                )}
              </div>
            )}
          </TabsContent>

          {/* 持仓追踪 Tab */}
          <TabsContent value="holding">
            {/* 待处理卖出提示汇总 */}
            {sellAlerts.length > 0 && (
              <div className="mb-4 bg-[rgba(248,81,73,0.05)] border border-[#f85149]/30 rounded-xl p-4">
                <div className="text-[#f85149] font-bold text-sm mb-2">🔔 {sellAlerts.length} 个卖出提示（请在右上角浮窗中处理）</div>
                <div className="flex flex-col gap-1">
                  {sellAlerts.map(alert => (
                    <div key={`${alert.tradeId}-${alert.alertType}`} className="text-xs text-[#e6edf3] flex items-center gap-2">
                      <span className="text-[#f85149]">▶</span>
                      <span className="font-bold">{alert.name}</span>
                      <span className="text-[#8b949e]">{alert.reason.slice(0, 50)}...</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {holdingTrades.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📋</div>
                <div className="text-lg mb-2">暂无持仓记录</div>
                <div className="text-sm">在「买入信号」页点击「记录买入」即可追踪</div>
              </div>
            ) : (
              <>
                {/* 持仓实时盈亏汇总 */}
                <div className="mb-4 bg-[#161b22] border border-[#30363d] rounded-xl p-4 flex items-center gap-6">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-[rgba(88,166,255,0.1)] flex items-center justify-center text-lg">
                      📊
                    </div>
                    <div>
                      <div className="text-xs text-[#8b949e]">持仓市值</div>
                      <div className="text-white font-bold text-lg font-mono">
                        ¥{holdingTotalValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                      </div>
                    </div>
                  </div>
                  <div className="w-px h-10 bg-[#30363d]" />
                  <div>
                    <div className="text-xs text-[#8b949e]">持仓成本</div>
                    <div className="text-[#8b949e] font-bold text-lg font-mono">
                      ¥{holdingTotalCost.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </div>
                  </div>
                  <div className="w-px h-10 bg-[#30363d]" />
                  <div>
                    <div className="text-xs text-[#8b949e]">浮动盈亏</div>
                    <div className={`font-bold text-lg font-mono ${holdingProfitAmount >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                      {holdingProfitAmount >= 0 ? '+' : ''}¥{holdingProfitAmount.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </div>
                  </div>
                  <div className="w-px h-10 bg-[#30363d]" />
                  <div>
                    <div className="text-xs text-[#8b949e]">盈亏比例</div>
                    <div className={`font-bold text-lg font-mono ${holdingProfitPercent >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                      {holdingProfitPercent >= 0 ? '+' : ''}{holdingProfitPercent.toFixed(2)}%
                    </div>
                  </div>
                  <div className="ml-auto text-xs text-[#8b949e]">
                    持仓 {holdingTrades.length} 只
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {holdingTrades.map(trade => (
                  <TradeRow
                    key={trade.id}
                    trade={trade}
                    onSell={() => handleManualSell(trade.id)}
                    onSell1Third={() => handleSell1Third(trade.id)}
                    onSell2Third={() => handleSell2Third(trade.id)}
                    hasAlert={sellAlerts.some(a => a.tradeId === trade.id)}
                  />
                ))}
              </div>
              </>
            )}
          </TabsContent>

          {/* 历史记录 Tab */}
          <TabsContent value="history">
            {closedTrades.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📊</div>
                <div>暂无历史交易记录</div>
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

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {closedTrades.map(trade => (
                    <TradeRow
                      key={trade.id}
                      trade={trade}
                      onSell={() => {}}
                      onSell1Third={() => {}}
                      onSell2Third={() => {}}
                      hasAlert={false}
                    />
                  ))}
                </div>
              </>
            )}
          </TabsContent>

          {/* 交易流水 Tab */}
          <TabsContent value="timeline">
            {timelineEvents.length === 0 ? (
              <div className="text-center py-20 text-[#8b949e]">
                <div className="text-4xl mb-4">📋</div>
                <div className="text-lg mb-2">暂无交易流水</div>
                <div className="text-sm">买入信号后点击「买入」即可开始记录</div>
              </div>
            ) : (
              <div className="bg-[#161b22] border border-[#30363d] rounded-xl overflow-hidden">
                {/* 表头 */}
                <div className="flex items-center gap-3 px-4 py-2.5 bg-[#1c2128] border-b border-[#30363d] text-[10px] text-[#8b949e] font-medium uppercase tracking-wide">
                  <span className="w-24 shrink-0">时间</span>
                  <span className="w-6 shrink-0"></span>
                  <span className="w-28 shrink-0">股票</span>
                  <span className="w-16 shrink-0">操作</span>
                  <span className="w-16 shrink-0 text-right">股数</span>
                  <span className="w-20 shrink-0 text-right">成交价</span>
                  <span className="flex-1 text-right">盈亏金额</span>
                  <span className="w-20 shrink-0 text-right">涨跌幅</span>
                  <span className="w-20 shrink-0">备注</span>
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
                          <div className={`w-16 shrink-0 text-xs font-medium ${
                            ev.action === 'buy' ? 'text-[#f0883e]' :
                            ev.action === 'sell_all' ? 'text-[#f85149]' : 'text-[#3fb950]'
                          }`}>
                            {ev.actionLabel}
                          </div>

                          {/* 股数 */}
                          <div className="w-16 shrink-0 text-right text-[#8b949e]">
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
                          <div className="w-20 shrink-0 text-[10px] text-[#484f58] truncate">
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
            <Card className="bg-[#161b22] border-[#30363d]">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm text-[#58a6ff]">扫描日志</CardTitle>
              </CardHeader>
              <CardContent>
                <ScrollArea className="h-[500px]">
                  {scanLog.length === 0 ? (
                    <div className="text-[#8b949e] text-sm text-center py-8">暂无日志</div>
                  ) : (
                    <div className="space-y-1">
                      {scanLog.map((log, i) => (
                        <div key={i} className="text-xs font-mono text-[#8b949e] py-0.5 border-b border-[#30363d]/30">
                          {log}
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* 策略说明 */}
        <div className="mt-8 space-y-4">
          {/* ---- BOLL+ENE 策略 ---- */}
          <div className="bg-[rgba(210,153,34,0.05)] border border-[rgba(210,153,34,0.2)] rounded-xl p-4 text-xs text-[#8b949e] leading-relaxed">
            <div className="flex items-center gap-2 mb-3">
              <span className="text-[#d29922] font-bold text-sm">📊 BOLL+ENE 策略</span>
              <span className="bg-[#d29922]/20 text-[#d29922] text-[10px] px-1.5 py-0.5 rounded">v3</span>
            </div>

            {/* 扫描说明 */}
            <div className="mb-3 text-[#58a6ff] bg-[rgba(88,166,255,0.05)] rounded-lg p-2.5">
              ⚡ 两阶段扫描：行情快筛（过滤85%+无效股）→ K线精筛（候选股 5并发）
              · 约30秒/轮 · 已剔除 ST/退市 · 支持上证/深证筛选
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1.5">
              {/* 买入条件 */}
              <div className="col-span-2 pb-1.5 mb-1 border-b border-[#30363d]/50">
                <span className="text-[#e6edf3] font-semibold">🔍 买入条件</span>
                <span className="ml-3">价格在 ENE下轨±3% 且 BOLL中/下轨±6% 范围内，两个条件同时满足才触发共振信号</span>
              </div>

              {/* 卖出策略 */}
              <div className="col-span-2 pb-1.5 mb-1 border-b border-[#30363d]/50">
                <span className="text-[#e6edf3] font-semibold">💰 卖出策略</span>
              </div>

              <span>• <strong className="text-[#3fb950]">分批止盈</strong>：+8%卖333股（1/3）→ +15%再卖333股 → +25%清仓</span>
              <span>• <strong className="text-[#f85149]">动态止损</strong>：双均线共振上行-8% / 短线偏弱-7% / 共振下行-6%，自动调整</span>
              <span>• <strong className="text-[#f0883e]">跟踪止损</strong>：盈利 &lt; 8% 时宽止损8%，盈利 ≥ 8% 自动收窄至 4%</span>
              <span>• <strong className="text-[#bc8cff]">退出条件</strong>：突破 ENE 上轨（强阻力位）或持有超 25 个交易日到期退出</span>

              {/* 趋势判断 */}
              <div className="col-span-2 pb-1.5 mb-1 border-b border-[#30363d]/50">
                <span className="text-[#e6edf3] font-semibold">📈 趋势判断 v3（MA20主线 + MA60辅线）</span>
                <span className="ml-3 text-[#8b949e]">MA20斜率做主(10分) + MA60方向做辅(5分)，二元加法</span>
              </div>

              <span>• <strong className="text-[#f85149]">MA20上行 + MA60确认</strong>（MA20 &gt; 0 &amp; MA60 &gt; 0）：+15分（10+5），止损-8%</span>
              <span>• <strong className="text-[#f0883e]">仅MA20上行</strong>（MA20 &gt; 0 &amp; MA60 ≤ 0）：+10分（仅主线），止损-8%</span>
              <span>• <strong className="text-[#3fb950]">MA20下行</strong>（MA20 ≤ 0）：不加分，不推荐买入</span>

              {/* 质量过滤 */}
              <div className="col-span-2 pb-1.5 mb-1 border-b border-[#30363d]/50">
                <span className="text-[#e6edf3] font-semibold">🎯 质量过滤</span>
              </div>

              <span>• <strong className="text-[#f0883e]">成交量过滤</strong>：缩量（&lt; 5日均量）且 RSI ≥ 30 时跳过，防止无量阴跌</span>
              <span>• <strong className="text-[#d29922]">振幅筛选</strong>：优先 3%~8% 中等波动股，极端波（&gt;10%）或僵尸股（&lt;2%）过滤</span>
              <span>• <strong className="text-[#bc8cff]">RSI辅助打分</strong>：RSI &lt; 30 超卖+25分，RSI &lt; 20 仓位×1.5 倍</span>
              <span>• <strong className="text-[#d29922]">带宽自适应</strong>：BOLL带宽 10%~25% 正常，&lt; 10% 或 &gt; 25% 仓位减半并-5分</span>

              {/* 参数配置 */}
              <div className="col-span-2 pb-1.5 mb-1 border-b border-[#30363d]/50">
                <span className="text-[#e6edf3] font-semibold">⚙️ 自适应参数</span>
              </div>

              <span>• <strong className="text-[#bc8cff]">ENE参数适配</strong>：高波动股（振幅&gt;6%）→ (10, 13%, 11%)，低波动蓝筹 → (10, 8%, 7%)</span>
              <span>• <strong className="text-[#58a6ff]">BOLL参数固定</strong>：BOLL(20, 2)，20日均线±2倍标准差</span>
              <span>• <strong className="text-[#f0883e]">买入后默认</strong>：每只 1000 股，盈亏按金额（¥）实时显示</span>
            </div>
          </div>


          {/* ---- 风险提示 ---- */}
          <div className="text-[10px] text-[#8b949e] text-center opacity-70">
            ⚠️ 本工具仅作信号参考，不构成投资建议。投资有风险，入市需谨慎。历史表现不代表未来收益。
          </div>
        </div>
      </div>
      </div>
      )}
    </div>
  )
}
