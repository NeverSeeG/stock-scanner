/**
 * K线图模态框组件
 * 点击持仓股票名称时弹出，显示完整日K线走势图
 */
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { fetchKlines } from '@/lib/stockApi'
import type { KlineBar } from '@/types'

interface KLineModalProps {
  code: string
  name: string
  buyPrice?: number
  buyTime?: number
  onClose: () => void
}

export default function KLineModal({ code, name, buyPrice, buyTime, onClose }: KLineModalProps) {
  const [klines, setKlines] = useState<KlineBar[]>([])
  const [loading, setLoading] = useState(true)
  const [showBOLL, setShowBOLL] = useState(false)
  const [showENE, setShowENE] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    // 获取更多 K 线数据用于完整图表展示
    fetchKlines(code, 120).then(bars => {
      if (!cancelled) {
        setKlines(bars)
        setLoading(false)
      }
    }).catch(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [code])

  // 计算 BOLL（20,2）和 ENE
  const chartData = useMemo(() => {
    if (klines.length < 20) return []
    return klines.map((bar, idx, arr) => {
      // BOLL
      const ma20 = idx >= 19
        ? arr.slice(idx - 19, idx + 1).reduce((s, b) => s + b.close, 0) / 20
        : 0
      const std20 = idx >= 19
        ? Math.sqrt(arr.slice(idx - 19, idx + 1).reduce((s, b) => s + Math.pow(b.close - ma20, 2), 0) / 20)
        : 0
      const upper = ma20 + 2 * std20
      const lower = ma20 - 2 * std20

      // MA10, MA60
      const ma10 = idx >= 9
        ? arr.slice(idx - 9, idx + 1).reduce((s, b) => s + b.close, 0) / 10
        : 0
      const ma60 = idx >= 59
        ? arr.slice(idx - 59, idx + 1).reduce((s, b) => s + b.close, 0) / 60
        : 0

      // ENE (10/11/9)
      const eneUpper = ma10 > 0 ? ma10 * 1.11 : 0
      const eneLower = ma10 > 0 ? ma10 * 0.91 : 0

      // 成交量柱颜色：涨红跌绿（A股惯例）
      const volumeColor = bar.close >= bar.open ? '#f85149' : '#3fb950'

      return {
        date: bar.date,
        open: bar.open,
        close: bar.close,
        high: bar.high,
        low: bar.low,
        volume: bar.volume,
        volumeColor,
        ma10: ma10 > 0 ? ma10 : undefined,
        ma60: ma60 > 0 ? ma60 : undefined,
        bollUpper: upper > 0 ? upper : undefined,
        bollMid: ma20 > 0 ? ma20 : undefined,
        bollLower: lower > 0 ? lower : undefined,
        eneUpper: eneUpper > 0 ? eneUpper : undefined,
        eneLower: eneLower > 0 ? eneLower : undefined,
      }
    })
  }, [klines])

  // 最近价格变动
  const latestPrice = klines.length > 0 ? klines[klines.length - 1].close : 0
  const prevPrice = klines.length > 1 ? klines[klines.length - 2].close : latestPrice
  const priceChange = latestPrice - prevPrice
  const priceChangePercent = prevPrice > 0 ? (priceChange / prevPrice) * 100 : 0

  const formatDate = (d: string) => {
    if (!d) return ''
    // 2024-05-30 → 05-30
    return d.length >= 10 ? d.slice(5, 10) : d
  }

  const formatVolume = (v: number) => {
    if (v >= 1e8) return `${(v / 1e8).toFixed(1)}亿`
    if (v >= 1e4) return `${(v / 1e4).toFixed(0)}万`
    return v.toString()
  }

  // 买入日期格式化
  const buyDateStr = buyTime
    ? new Date(buyTime).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    : ''

  // ---- 纯 SVG K 线图渲染 ----
  const chartContainerRef = useRef<HTMLDivElement>(null)
  const [chartDims, setChartDims] = useState({ w: 800, h: 420 })
  const [tooltipIdx, setTooltipIdx] = useState<number | null>(null)

  // 响应式尺寸
  useEffect(() => {
    const el = chartContainerRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      if (entry) {
        setChartDims({ w: entry.contentRect.width, h: entry.contentRect.height })
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [chartData.length > 0])

  // 图表布局常量
  const MARGIN_L = 50  // 左侧：成交量轴
  const MARGIN_R = 50  // 右侧：价格轴
  const MARGIN_T = 12
  const MARGIN_B = 24  // 底部：日期轴

  const chartW = Math.max(chartDims.w - MARGIN_L - MARGIN_R, 100)
  const chartH = Math.max(chartDims.h - MARGIN_T - MARGIN_B, 100)
  const volH = chartH * 0.22   // 成交量区域高度
  const priceH = chartH - volH // 价格区域高度

  // 价格范围
  const priceRange = useMemo(() => {
    const prices = chartData.flatMap((d: any) => [d.high, d.low])
    const max = Math.max(...prices)
    const min = Math.min(...prices)
    const pad = Math.max((max - min) * 0.05, 0.1)
    return { max: max + pad, min: min - pad, range: max - min + 2 * pad || 1 }
  }, [chartData])

  // 成交量范围
  const volRange = useMemo(() => {
    const vols = chartData.map((d: any) => d.volume)
    const max = Math.max(...vols, 1) * 5
    return { max, range: max || 1 }
  }, [chartData])

  // 坐标映射
  const toX = useCallback((i: number) => {
    return MARGIN_L + (chartW / chartData.length) * i + chartW / chartData.length / 2
  }, [chartW, chartData.length])

  const toPriceY = useCallback((v: number) => {
    return MARGIN_T + priceH - ((v - priceRange.min) / priceRange.range) * priceH
  }, [priceH, priceRange])

  const toVolY = useCallback((v: number) => {
    return MARGIN_T + priceH + volH - (v / volRange.max) * volH
  }, [priceH, volH, volRange])

  // Y轴刻度
  const priceTicks = useMemo(() => {
    const ticks: number[] = []
    const step = priceRange.range / 5
    for (let i = 0; i <= 5; i++) {
      ticks.push(priceRange.min + step * i)
    }
    return ticks
  }, [priceRange])

  const volTicks = useMemo(() => {
    const ticks: number[] = []
    const step = volRange.max / 3
    for (let i = 0; i <= 3; i++) {
      ticks.push(step * i)
    }
    return ticks
  }, [volRange])

  // X轴日期刻度（约6个）
  const xTicks = useMemo(() => {
    const n = chartData.length
    if (n <= 6) return chartData.map((_, i) => i)
    const step = Math.ceil(n / 6)
    const ticks: number[] = []
    for (let i = 0; i < n; i += step) ticks.push(i)
    if (ticks[ticks.length - 1] !== n - 1) ticks.push(n - 1)
    return ticks
  }, [chartData])

  // 鼠标事件
  const handleChartMouseMove = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    const svg = e.currentTarget
    const rect = svg.getBoundingClientRect()
    const mx = e.clientX - rect.left - MARGIN_L
    const idx = Math.round((mx / chartW) * (chartData.length - 1))
    if (idx >= 0 && idx < chartData.length) {
      setTooltipIdx(idx)
    }
  }, [chartW, chartData.length])

  const handleChartMouseLeave = useCallback(() => {
    setTooltipIdx(null)
  }, [])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-[#0d1117] border border-[#30363d] rounded-2xl w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl shadow-blue-900/20"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between p-4 border-b border-[#30363d] shrink-0">
          <div className="flex items-center gap-3">
            <span className="text-white font-bold text-lg">{name}</span>
            <span className="text-[#8b949e] text-sm">{code}</span>
            <div className="flex items-center gap-2 ml-2">
              <span className={`text-lg font-bold ${priceChange >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                ¥{latestPrice.toFixed(2)}
              </span>
              <span className={`text-xs ${priceChange >= 0 ? 'text-[#f85149]' : 'text-[#3fb950]'}`}>
                {priceChange >= 0 ? '+' : ''}{priceChange.toFixed(2)} ({priceChangePercent >= 0 ? '+' : ''}{priceChangePercent.toFixed(2)}%)
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {buyPrice && (
              <div className="text-xs text-[#8b949e] mr-2">
                <span>买入价 </span>
                <span className="text-white font-bold">{buyPrice.toFixed(2)}</span>
                {buyDateStr && <span className="ml-1">| {buyDateStr}</span>}
              </div>
            )}
            {/* BOLL / ENE 切换 */}
            <button
              onClick={() => setShowBOLL(!showBOLL)}
              className={`text-xs px-2 py-1 rounded border transition-colors ${
                showBOLL
                  ? 'bg-[#58a6ff]/20 border-[#58a6ff]/40 text-[#58a6ff]'
                  : 'border-[#30363d] text-[#8b949e] hover:border-[#58a6ff]/40'
              }`}
            >
              BOLL
            </button>
            <button
              onClick={() => setShowENE(!showENE)}
              className={`text-xs px-2 py-1 rounded border transition-colors ${
                showENE
                  ? 'bg-[#d29922]/20 border-[#d29922]/40 text-[#d29922]'
                  : 'border-[#30363d] text-[#8b949e] hover:border-[#d29922]/40'
              }`}
            >
              ENE
            </button>
            <button onClick={onClose}
              className="text-[#8b949e] hover:text-white text-xl leading-none px-2 py-1"
            >
              ✕
            </button>
          </div>
        </div>

        {/* 图表区域 */}
        <div ref={chartContainerRef} className="flex-1 min-h-0 p-1 overflow-hidden relative"
          style={{ minHeight: '280px' }}
        >
          {loading ? (
            <div className="h-full flex items-center justify-center text-[#8b949e]">
              <div className="text-center">
                <div className="animate-spin text-2xl mb-2">⏳</div>
                <div className="text-sm">加载K线数据...</div>
              </div>
            </div>
          ) : chartData.length === 0 ? (
            <div className="h-full flex items-center justify-center text-[#8b949e]">
              <div className="text-center">
                <div className="text-3xl mb-2">📊</div>
                <div>暂无K线数据</div>
              </div>
            </div>
          ) : (
            <svg
              width="100%"
              height="100%"
              viewBox={`0 0 ${chartDims.w} ${chartDims.h}`}
              preserveAspectRatio="xMidYMid meet"
              style={{ display: 'block' }}
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleChartMouseLeave}
            >
              {/* 背景 */}
              <rect x={0} y={0} width={chartDims.w} height={chartDims.h} fill="#0d1117" />

              {/* 网格线 — 价格区域 */}
              {priceTicks.map((v, i) => {
                const y = toPriceY(v)
                return (
                  <line key={`pg${i}`} x1={MARGIN_L} y1={y} x2={MARGIN_L + chartW} y2={y}
                    stroke="#21262d" strokeDasharray="3 3" strokeWidth={0.5} />
                )
              })}
              {/* 网格线 — 成交量区域 */}
              {volTicks.map((v, i) => {
                if (i === 0) return null
                const y = toVolY(v)
                return (
                  <line key={`vg${i}`} x1={MARGIN_L} y1={y} x2={MARGIN_L + chartW} y2={y}
                    stroke="#21262d" strokeDasharray="3 3" strokeWidth={0.5} />
                )
              })}

              {/* 分隔线（价格/成交量） */}
              <line x1={MARGIN_L} y1={MARGIN_T + priceH} x2={MARGIN_L + chartW} y2={MARGIN_T + priceH}
                stroke="#30363d" strokeWidth={1} />

              {/* X轴 */}
              <line x1={MARGIN_L} y1={MARGIN_T + chartH} x2={MARGIN_L + chartW} y2={MARGIN_T + chartH}
                stroke="#30363d" strokeWidth={1} />
              {/* Y轴（价格，右侧） */}
              <line x1={MARGIN_L + chartW} y1={MARGIN_T} x2={MARGIN_L + chartW} y2={MARGIN_T + priceH}
                stroke="#30363d" strokeWidth={1} />
              {/* Y轴（成交量，左侧） */}
              <line x1={MARGIN_L} y1={MARGIN_T + priceH} x2={MARGIN_L} y2={MARGIN_T + chartH}
                stroke="#30363d" strokeWidth={1} />

              {/* 成交量柱 */}
              {chartData.map((d: any, i: number) => {
                const bw = Math.max(chartW / chartData.length * 0.7, 1)
                const bx = toX(i) - bw / 2
                const by = toVolY(d.volume)
                const bh = MARGIN_T + chartH - by
                const color = d.close >= d.open ? '#f85149' : '#3fb950'
                return (
                  <rect key={`v${i}`} x={bx} y={by} width={bw} height={Math.max(bh, 0.5)}
                    fill={color} opacity={0.5} />
                )
              })}

              {/* 蜡烛图 */}
              {chartData.map((d: any, i: number) => {
                const cx = toX(i)
                const cw = Math.max(chartW / chartData.length * 0.6, 1.5)
                const isUp = d.close >= d.open
                const color = isUp ? '#f85149' : '#3fb950'
                const yo = toPriceY(d.open)
                const yc = toPriceY(d.close)
                const yh = toPriceY(d.high)
                const yl = toPriceY(d.low)
                const bodyH = Math.abs(yc - yo) || 1
                const bodyY = Math.min(yo, yc)
                const bodyX = cx - cw / 2
                return (
                  <g key={`c${i}`}>
                    {/* 影线 */}
                    <line x1={cx} y1={yh} x2={cx} y2={yl} stroke={color} strokeWidth={1} />
                    {/* 实体 */}
                    <rect x={bodyX} y={bodyY} width={cw} height={bodyH}
                      fill={isUp ? color : '#0d1117'} stroke={color} strokeWidth={0.5} />
                  </g>
                )
              })}

              {/* MA10 */}
              {chartData.map((d: any, i: number) => {
                if (d.ma10 === undefined) return null
                const x = toX(i)
                return i === 0 ? null : (
                  <line key={`ma10_${i}`}
                    x1={toX(i - 1)} y1={toPriceY(chartData[i - 1].ma10!)}
                    x2={x} y2={toPriceY(d.ma10)}
                    stroke="#d29922" strokeWidth={1} />
                )
              })}

              {/* MA60 */}
              {chartData.map((d: any, i: number) => {
                if (d.ma60 === undefined) return null
                const x = toX(i)
                const prev = i > 0 && chartData[i - 1]?.ma60 !== undefined
                  ? chartData[i - 1].ma60 : null
                return !prev ? null : (
                  <line key={`ma60_${i}`}
                    x1={toX(i - 1)} y1={toPriceY(chartData[i - 1].ma60!)}
                    x2={x} y2={toPriceY(d.ma60)}
                    stroke="#a371f7" strokeWidth={1} />
                )
              })}

              {/* BOLL */}
              {showBOLL && ['bollUpper', 'bollMid', 'bollLower'].map(key => {
                const colors: Record<string, string> = { bollUpper: '#58a6ff', bollMid: '#58a6ff', bollLower: '#58a6ff' }
                const dash: Record<string, string> = { bollUpper: '4 2', bollMid: '', bollLower: '4 2' }
                return chartData.map((d: any, i: number) => {
                  if (d[key] === undefined || i === 0) return null
                  const prev = (chartData[i - 1] as any)?.[key]
                  if (prev === undefined) return null
                  return (
                    <line key={`${key}_${i}`}
                      x1={toX(i - 1)} y1={toPriceY(prev)}
                      x2={toX(i)} y2={toPriceY((d as any)[key])}
                      stroke={colors[key]} strokeWidth={key === 'bollMid' ? 1.5 : 1}
                      strokeDasharray={dash[key] || undefined} />
                  )
                })
              })}

              {/* ENE */}
              {showENE && ['eneUpper', 'eneLower'].map(key => {
                const colors: Record<string, string> = { eneUpper: '#3fb950', eneLower: '#f85149' }
                return chartData.map((d: any, i: number) => {
                  if (d[key] === undefined || i === 0) return null
                  const prev = (chartData[i - 1] as any)?.[key]
                  if (prev === undefined) return null
                  return (
                    <line key={`ene_${i}`}
                      x1={toX(i - 1)} y1={toPriceY(prev)}
                      x2={toX(i)} y2={toPriceY((d as any)[key])}
                      stroke={colors[key]} strokeWidth={1} strokeDasharray="3 3" />
                  )
                })
              })}

              {/* 买入参考线 */}
              {buyPrice && (
                <>
                  <line x1={MARGIN_L} y1={toPriceY(buyPrice)} x2={MARGIN_L + chartW} y2={toPriceY(buyPrice)}
                    stroke="#d29922" strokeWidth={1.5} strokeDasharray="5 3" />
                  <text x={MARGIN_L + chartW + 2} y={toPriceY(buyPrice) + 4}
                    fill="#d29922" fontSize={10} textAnchor="start">
                    {`买入 ¥${buyPrice.toFixed(2)}`}
                  </text>
                </>
              )}

              {/* Crosshair */}
              {tooltipIdx !== null && tooltipIdx >= 0 && tooltipIdx < chartData.length && (() => {
                const d = chartData[tooltipIdx]
                const cx = toX(tooltipIdx)
                return (
                  <>
                    <line x1={cx} y1={MARGIN_T} x2={cx} y2={MARGIN_T + priceH}
                      stroke="#8b949e" strokeWidth={0.5} strokeDasharray="2 2" />
                    <line x1={MARGIN_L} y1={toPriceY(d.close)} x2={MARGIN_L + chartW} y2={toPriceY(d.close)}
                      stroke="#8b949e" strokeWidth={0.5} strokeDasharray="2 2" />
                    {/* Tooltip 浮框 */}
                    <rect x={cx + 8 > MARGIN_L + chartW - 160 ? cx - 168 : cx + 8}
                      y={MARGIN_T + 4} width={160} height={72}
                      rx={6} fill="#161b22" stroke="#30363d" strokeWidth={1} />
                    <text x={cx + 8 > MARGIN_L + chartW - 160 ? cx - 160 : cx + 16}
                      y={MARGIN_T + 18} fill="#e6edf3" fontSize={11}>
                      📅 {d.date}
                    </text>
                    <text x={cx + 8 > MARGIN_L + chartW - 160 ? cx - 160 : cx + 16}
                      y={MARGIN_T + 33} fill="#e6edf3" fontSize={11}>
                      O: {d.open?.toFixed(2)} H: {d.high?.toFixed(2)}
                    </text>
                    <text x={cx + 8 > MARGIN_L + chartW - 160 ? cx - 160 : cx + 16}
                      y={MARGIN_T + 48} fill="#e6edf3" fontSize={11}>
                      L: {d.low?.toFixed(2)} C: <tspan fill={d.close >= d.open ? '#f85149' : '#3fb950'}>{d.close?.toFixed(2)}</tspan>
                    </text>
                    <text x={cx + 8 > MARGIN_L + chartW - 160 ? cx - 160 : cx + 16}
                      y={MARGIN_T + 63} fill="#8b949e" fontSize={11}>
                      VOL: {formatVolume(d.volume)}
                    </text>
                  </>
                )
              })()}

              {/* X轴日期标签 */}
              {xTicks.map(i => {
                const d = chartData[i]
                if (!d) return null
                const x = toX(i)
                return (
                  <text key={`xt${i}`} x={x} y={MARGIN_T + chartH + 16}
                    fill="#8b949e" fontSize={10} textAnchor="middle">
                    {formatDate(d.date)}
                  </text>
                )
              })}

              {/* Y轴价格标签（右侧） */}
              {priceTicks.map((v, i) => (
                <text key={`yt${i}`} x={MARGIN_L + chartW + 4} y={toPriceY(v) + 4}
                  fill="#8b949e" fontSize={10} textAnchor="start">
                  {v.toFixed(1)}
                </text>
              ))}

              {/* Y轴成交量标签（左侧） */}
              {volTicks.map((v, i) => (
                <text key={`vt${i}`} x={MARGIN_L - 4} y={toVolY(v) + 4}
                  fill="#8b949e" fontSize={10} textAnchor="end">
                  {formatVolume(v)}
                </text>
              ))}
            </svg>
          )}
        </div>

        {/* 底部信息栏 */}
        <div className="flex items-center justify-between p-3 border-t border-[#30363d] text-xs text-[#8b949e] shrink-0">
          <div className="flex items-center gap-4">
            <span>
              <span className="text-[#d29922]">━</span> MA10
            </span>
            <span>
              <span className="text-[#a371f7]">━</span> MA60
            </span>
            {showBOLL && (
              <span>
                <span className="text-[#58a6ff]">┅</span> BOLL(20,2)
              </span>
            )}
            {showENE && (
              <span>
                <span className="text-[#3fb950]">┅</span> ENE(10,11,9)
              </span>
            )}
          </div>
          <span>共 {klines.length} 根K线</span>
        </div>
      </div>
    </div>
  )
}
