import { useState, useRef, useCallback, useEffect } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useAIAnalysis } from '@/hooks/useAIAnalysis'
import type { AIKeyLevel } from '@/types'

/**
 * 简单的 Markdown 渲染（支持标题、粗体、列表、代码块）
 */
function SimpleMarkdown({ content }: { content: string }) {
  const renderLine = (line: string, _i: number): string => {
    if (line.startsWith('### ')) return `<h3 class="text-sm font-bold text-[#bc8cff] mt-3 mb-1">${line.slice(4)}</h3>`
    if (line.startsWith('## ')) return `<h2 class="text-base font-bold text-[#58a6ff] mt-4 mb-2">${line.slice(3)}</h2>`
    if (line.startsWith('# ')) return `<h1 class="text-lg font-bold text-[#58a6ff] mt-4 mb-2">${line.slice(2)}</h1>`
    if (line.trim() === '---') return '<hr class="border-[#30363d] my-2" />'

    let processed = line.replace(/\*\*(.+?)\*\*/g, '<strong class="text-[#e6edf3] font-bold">$1</strong>')
    processed = processed.replace(/`(.+?)`/g, '<code class="bg-[#0d1117] text-[#f0883e] px-1 rounded text-xs">$1</code>')

    return `<div class="text-xs leading-relaxed text-[#c9d1d9]">${processed || '&nbsp;'}</div>`
  }

  const html = content.split('\n').map(renderLine).join('')
  return <div dangerouslySetInnerHTML={{ __html: html }} />
}

/** 关键价位卡片 */
function KeyLevelCard({ levels }: { levels: AIKeyLevel[] }) {
  if (levels.length === 0) return null

  const resistances = levels.filter(l => l.type === 'resistance')
  const supports = levels.filter(l => l.type === 'support')

  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="bg-[rgba(248,81,73,0.08)] border border-[#f85149]/20 rounded-lg p-3">
        <div className="text-[10px] text-[#f85149] mb-2 font-bold">🔴 压力位</div>
        <div className="space-y-1.5">
          {resistances.length > 0 ? resistances.map((l, i) => (
            <div key={i} className="flex justify-between items-center text-xs">
              <span className="text-[#8b949e]">{l.label}</span>
              <span className="text-[#f85149] font-mono font-bold">{l.price.toFixed(2)}</span>
            </div>
          )) : (
            <div className="text-xs text-[#8b949e]">AI 未识别压力位</div>
          )}
        </div>
      </div>
      <div className="bg-[rgba(63,185,80,0.08)] border border-[#3fb950]/20 rounded-lg p-3">
        <div className="text-[10px] text-[#3fb950] mb-2 font-bold">🟢 支撑位</div>
        <div className="space-y-1.5">
          {supports.length > 0 ? supports.map((l, i) => (
            <div key={i} className="flex justify-between items-center text-xs">
              <span className="text-[#8b949e]">{l.label}</span>
              <span className="text-[#3fb950] font-mono font-bold">{l.price.toFixed(2)}</span>
            </div>
          )) : (
            <div className="text-xs text-[#8b949e]">AI 未识别支撑位</div>
          )}
        </div>
      </div>
    </div>
  )
}

/** 历史记录面板（右侧固定） */
function HistoryPanel({
  history,
  onSelect,
  onClear,
  onDelete,
}: {
  history: any[]
  onSelect: (item: any) => void
  onClear: () => void
  onDelete: (id: string) => void
}) {
  if (history.length === 0) {
    return (
      <div className="w-56 shrink-0 bg-[#161b22] border border-[#30363d] rounded-xl p-4 flex flex-col items-center justify-center text-center">
        <div className="text-3xl mb-2 opacity-40">📋</div>
        <div className="text-xs text-[#484f58]">暂无分析记录</div>
        <div className="text-[10px] text-[#30363d] mt-1">分析后自动保存</div>
      </div>
    )
  }

  return (
    <div className="w-56 shrink-0 bg-[#161b22] border border-[#30363d] rounded-xl flex flex-col overflow-hidden">
      {/* 标题栏 */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#30363d] shrink-0">
        <div className="text-xs text-[#e6edf3] font-bold">📋 历史记录</div>
        <button
          onClick={onClear}
          className="text-[#8b949e] hover:text-[#f85149] text-[10px] transition-colors"
        >
          清空
        </button>
      </div>

      {/* 列表 */}
      <ScrollArea className="flex-1">
        <div className="divide-y divide-[#30363d]/50">
          {history.map(item => {
            const timeStr = new Date(item.timestamp).toLocaleString('zh-CN', {
              month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
            })
            const recColor = item.recommendation === '买入' ? 'text-[#f85149]' :
              item.recommendation === '卖出' ? 'text-[#3fb950]' :
              item.recommendation === '持有' ? 'text-[#58a6ff]' : 'text-[#d29922]'

            return (
              <div
                key={item.id}
                className="px-3 py-2.5 hover:bg-[#1c2128] cursor-pointer transition-colors group"
                onClick={() => onSelect(item)}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-white text-xs font-medium truncate max-w-[100px]">{item.name}</span>
                  <button
                    onClick={(e) => { e.stopPropagation(); onDelete(item.id) }}
                    className="text-[#8b949e] hover:text-[#f85149] opacity-0 group-hover:opacity-100 transition-all text-[10px]"
                    title="删除"
                  >
                    ✕
                  </button>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-[#8b949e] mb-1">
                  <span className="font-mono">{item.symbol.replace(/^(sh|sz)/, '')}</span>
                  <span>{timeStr}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-[10px] font-bold ${recColor}`}>
                    {item.recommendation}
                  </span>
                  <span className={`text-[10px] font-mono font-bold ${item.score >= 70 ? 'text-[#f85149]' : item.score >= 40 ? 'text-[#d29922]' : 'text-[#3fb950]'}`}>
                    {item.score}分
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      </ScrollArea>
    </div>
  )
}

export default function AIAnalysisPanel() {
  const {
    loading, statusMsg, content, score, recommendation, recommendationColor,
    keyLevels, error, currentStock, history,
    analyze, loadFromHistory, clearHistory, deleteHistoryItem,
  } = useAIAnalysis()

  const [keyword, setKeyword] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // 自动滚动到底部（流式输出时）
  useEffect(() => {
    if (scrollRef.current && loading) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [content, loading])

  const handleAnalyze = useCallback(() => {
    if (keyword.trim()) {
      analyze(keyword)
    }
  }, [keyword, analyze])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleAnalyze()
  }, [handleAnalyze])

  const handleQuickAnalyze = useCallback((stock: string) => {
    setKeyword(stock)
    analyze(stock)
  }, [analyze])

  return (
    <div className="flex gap-4 flex-1 min-h-0">
      {/* ====== 左侧主区域 ====== */}
      <div className="flex-1 min-w-0 flex flex-col gap-3 min-h-0">
        {/* 搜索栏 */}
        <div className="flex items-center gap-3 shrink-0 w-full">
          <div className="relative flex-1">
            <Input
              ref={inputRef}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="输入股票代码或名称，AI 为您深度分析..."
              className="bg-[#161b22] border-[#30363d] text-[#e6edf3] placeholder:text-[#484f58] h-10 text-sm pr-10"
              disabled={loading}
            />
            {keyword && !loading && (
              <button
                onClick={() => { setKeyword(''); inputRef.current?.focus() }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#8b949e] hover:text-[#e6edf3] text-sm"
              >
                ✕
              </button>
            )}
          </div>
          <Button
            onClick={handleAnalyze}
            disabled={loading || !keyword.trim()}
            className="bg-gradient-to-r from-[#bc8cff] to-[#58a6ff] hover:from-[#a87fff] hover:to-[#4c96e8] text-white font-bold text-sm h-10 px-6 shrink-0"
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                AI 分析中
              </span>
            ) : (
              <span className="flex items-center gap-1.5">
                🤖 AI 智能分析
              </span>
            )}
          </Button>
        </div>

        {/* ====== 初始化状态 / 欢迎引导 ====== */}
        {!currentStock && !loading && !error && !content && (
          <div className="bg-[#161b22] border border-[#30363d] rounded-xl flex-1 w-full flex flex-col min-h-0 overflow-hidden">
            {/* 顶部标题栏（与结果页保持一致的结构） */}
            <div className="bg-gradient-to-r from-[#1c2128] to-[#161b22] border-b border-[#30363d] p-4 shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-white font-bold text-base">🤖 AI 智能分析</span>
                <span className="text-[#484f58] text-[11px]">— 阿里云百炼 qwen-plus</span>
              </div>
            </div>

            {/* 中间引导区 */}
            <div className="flex-1 flex items-center justify-center p-8 min-h-0">
              <div className="text-center max-w-md">
                <div className="text-5xl mb-4 opacity-30">🤖</div>
                <div className="text-sm text-[#e6edf3] font-bold mb-2">AI 驱动的股票技术分析</div>
                <div className="text-xs text-[#8b949e] leading-relaxed mb-6">
                  结合历史K线、当日走势和多项技术指标，<br />
                  由阿里云百炼大模型为您提供专业的买卖建议、压力支撑位和风险提示
                </div>

                {/* 快速示例 */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span className="text-[10px] text-[#484f58]">试试分析：</span>
                  {['平安银行', '贵州茅台', '宁德时代', '襄阳轴承'].map(s => (
                    <button
                      key={s}
                      onClick={() => handleQuickAnalyze(s)}
                      className="bg-[#0d1117] border border-[#30363d] rounded-lg px-3 py-1.5 text-xs text-[#c9d1d9] hover:border-[#58a6ff] hover:text-[#58a6ff] hover:bg-[rgba(88,166,255,0.06)] transition-all"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 错误提示 */}
        {error && (
          <div className="bg-[#161b22] border border-[#30363d] rounded-xl flex-1 w-full flex flex-col min-h-0 overflow-hidden">
            <div className="bg-gradient-to-r from-[#1c2128] to-[#161b22] border-b border-[#30363d] p-4 shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-white font-bold text-base">🤖 AI 智能分析</span>
              </div>
            </div>
            <div className="flex-1 flex items-center justify-center p-8">
              <div className="bg-[#0d1117] border border-[#f85149]/20 rounded-lg p-6 max-w-lg w-full">
                <div className="flex items-center gap-2 text-[#f85149] text-sm mb-2">
                  <span>⚠️</span>
                  <span className="font-bold">分析失败</span>
                </div>
                <div className="text-xs text-[#c9d1d9] leading-relaxed whitespace-pre-wrap">{error}</div>
              </div>
            </div>
          </div>
        )}

        {/* 加载状态 */}
        {loading && (
          <div className="bg-[#161b22] border border-[#30363d] rounded-xl flex-1 w-full flex flex-col min-h-0 overflow-hidden">
            <div className="bg-gradient-to-r from-[#1c2128] to-[#161b22] border-b border-[#30363d] p-4 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-5 h-5 rounded-full border-2 border-[#bc8cff] border-t-transparent animate-spin" />
                <span className="text-sm text-[#e6edf3] font-bold">{statusMsg || '正在分析...'}</span>
              </div>
            </div>
            {content ? (
              <div ref={scrollRef} className="p-4 flex-1 overflow-y-auto min-h-0">
                <SimpleMarkdown content={content} />
                <span className="inline-block w-2 h-4 bg-[#bc8cff] animate-pulse ml-0.5 align-middle" />
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center p-8">
                <div className="text-center">
                  <div className="w-10 h-10 mx-auto mb-3 rounded-full border-2 border-[#bc8cff] border-t-transparent animate-spin" />
                  <div className="text-sm text-[#8b949e]">正在连接阿里云百炼 AI...</div>
                  <div className="text-[10px] text-[#484f58] mt-1">请稍候，分析通常需要 10-30 秒</div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 分析结果 */}
        {!loading && content && currentStock && (
          <div className="bg-[#161b22] border border-[#30363d] rounded-xl flex-1 w-full flex flex-col min-h-0 overflow-hidden">
            <div className="bg-gradient-to-r from-[#1c2128] to-[#161b22] border-b border-[#30363d] p-3 shrink-0">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-white font-bold text-base">{currentStock.name}</span>
                  <span className="text-[#8b949e] text-[11px] font-mono">{currentStock.symbol}</span>
                  <span className="text-[#58a6ff] text-sm font-mono">¥{currentStock.price.toFixed(2)}</span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-center">
                    <div className="text-[10px] text-[#8b949e]">综合评分</div>
                    <div className={`text-xl font-black ${score >= 70 ? 'text-[#f85149]' : score >= 40 ? 'text-[#d29922]' : 'text-[#3fb950]'}`}>
                      {score}/100
                    </div>
                  </div>
                  <div
                    className="px-3 py-1.5 rounded-lg text-xs font-bold"
                    style={{
                      backgroundColor: `${recommendationColor}15`,
                      color: recommendationColor,
                      border: `1px solid ${recommendationColor}40`,
                    }}
                  >
                    {recommendation || '观望'}
                  </div>
                </div>
              </div>
            </div>

            {/* 关键价位 */}
            {keyLevels.length > 0 && (
              <div className="p-3 border-b border-[#30363d] shrink-0">
                <div className="text-[11px] text-[#8b949e] mb-2 font-bold">🎯 AI 识别的关键价位</div>
                <KeyLevelCard levels={keyLevels} />
              </div>
            )}

            {/* AI 详细分析 */}
            <div className="p-3 flex-1 flex flex-col min-h-0">
              <div className="text-[11px] text-[#8b949e] mb-1.5 font-bold shrink-0">📈 AI 详细分析报告</div>
              <div className="bg-[#0d1117] rounded-lg p-4 flex-1 overflow-y-auto min-h-0">
                <SimpleMarkdown content={content} />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ====== 右侧历史记录面板 ====== */}
      <HistoryPanel
        history={history}
        onSelect={loadFromHistory}
        onClear={clearHistory}
        onDelete={deleteHistoryItem}
      />
    </div>
  )
}
