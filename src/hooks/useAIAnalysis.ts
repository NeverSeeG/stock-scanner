import { useState, useCallback, useRef } from 'react'
import { searchStocks, fetchQuotes } from '@/lib/stockApi'
import type { AIAnalysisHistory, AIKeyLevel } from '@/types'

const HISTORY_KEY = 'ai_analysis_history'
const API_BASE = 'http://localhost:3001/api/ai/analyze'

interface AnalysisState {
  loading: boolean
  statusMsg: string
  content: string
  score: number
  recommendation: string
  recommendationColor: string
  keyLevels: AIKeyLevel[]
  error: string | null
  currentStock: { symbol: string; name: string; price: number } | null
}

export function useAIAnalysis() {
  const [state, setState] = useState<AnalysisState>({
    loading: false,
    statusMsg: '',
    content: '',
    score: 0,
    recommendation: '',
    recommendationColor: '#8b949e',
    keyLevels: [],
    error: null,
    currentStock: null,
  })

  const [history, setHistory] = useState<AIAnalysisHistory[]>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_KEY)
      return raw ? JSON.parse(raw) : []
    } catch {
      return []
    }
  })

  const abortRef = useRef<AbortController | null>(null)

  const saveToHistory = useCallback((item: AIAnalysisHistory) => {
    setHistory(prev => {
      const updated = [item, ...prev.filter(h => h.id !== item.id)].slice(0, 50)
      localStorage.setItem(HISTORY_KEY, JSON.stringify(updated))
      return updated
    })
  }, [])

  const clearHistory = useCallback(() => {
    localStorage.removeItem(HISTORY_KEY)
    setHistory([])
  }, [])

  const deleteHistoryItem = useCallback((id: string) => {
    setHistory(prev => {
      const updated = prev.filter(h => h.id !== id)
      localStorage.setItem(HISTORY_KEY, JSON.stringify(updated))
      return updated
    })
  }, [])

  const analyze = useCallback(async (keyword: string) => {
    if (!keyword.trim()) return

    // 取消之前的请求
    if (abortRef.current) {
      abortRef.current.abort()
    }
    const controller = new AbortController()
    abortRef.current = controller

    // 本地捕获 currentStock，避免 useState 异步更新问题
    let capturedStock: { symbol: string; name: string; price: number } | null = null

    setState(prev => ({
      ...prev,
      loading: true,
      statusMsg: `正在搜索 "${keyword}"...`,
      content: '',
      score: 0,
      recommendation: '',
      recommendationColor: '#8b949e',
      keyLevels: [],
      error: null,
      currentStock: null,
    }))

    try {
      // 1. 搜索股票
      const results = await searchStocks(keyword)
      if (controller.signal.aborted) return

      if (results.length === 0) {
        setState(prev => ({
          ...prev,
          loading: false,
          error: `未找到匹配股票: "${keyword}"\n\n💡 提示：\n1. 请确认后端服务已启动（cd app && node server/server.mjs）\n2. 中文名称搜索需后端运行\n3. 可尝试输入股票代码（如 000001）`,
        }))
        return
      }

      const match = results[0]
      setState(prev => ({
        ...prev,
        statusMsg: `找到 ${match.name}(${match.code})，正在获取行情...`,
      }))

      // 2. 获取实时行情
      const quotes = await fetchQuotes([match.code])
      if (controller.signal.aborted) return

      const quote = quotes.find(q => q.code === match.code)
      const currentPrice = quote?.price || 0

      capturedStock = { symbol: match.code, name: match.name, price: currentPrice }

      setState(prev => ({
        ...prev,
        statusMsg: `正在请求 AI 分析 ${match.name}...`,
        currentStock: capturedStock,
      }))

      // 3. 调用后端 AI 分析 API (SSE)
      const resp = await fetch(API_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: match.code, name: match.name, price: currentPrice }),
        signal: controller.signal,
      })

      if (!resp.ok) {
        const errText = await resp.text()
        throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 200)}`)
      }

      // 4. 读取 SSE 流
      const reader = resp.body?.getReader()
      if (!reader) throw new Error('无法读取响应流')

      const decoder = new TextDecoder()
      let buffer = ''
      let fullContent = ''
      let finalScore = 0
      let finalRec = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (controller.signal.aborted) { reader.cancel(); return }

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('event: ')) continue
          if (!line.startsWith('data: ')) continue

          try {
            const data = JSON.parse(line.slice(6))
            if (data.msg) {
              setState(prev => ({ ...prev, statusMsg: data.msg }))
            }
            if (data.text) {
              fullContent += data.text
              setState(prev => ({ ...prev, content: prev.content + data.text }))
            }
            if (data.score !== undefined) {
              finalScore = data.score
              finalRec = data.recommendation

              setState(prev => ({
                ...prev,
                score: data.score,
                recommendation: data.recommendation,
                recommendationColor: data.recommendationColor,
                keyLevels: data.keyLevels || [],
              }))
            }
            if (data.error) {
              throw new Error(data.error)
            }
          } catch (parseErr) {
            // 非JSON行跳过
          }
        }
      }

      // 5. 保存到历史（使用 capturedStock）
      if (fullContent && capturedStock) {
        const historyItem: AIAnalysisHistory = {
          id: `${Date.now()}_${capturedStock.symbol}`,
          symbol: capturedStock.symbol,
          name: capturedStock.name,
          price: capturedStock.price,
          score: finalScore,
          recommendation: finalRec,
          analysis: fullContent,
          timestamp: Date.now(),
        }
        saveToHistory(historyItem)
      }

      setState(prev => ({
        ...prev,
        loading: false,
        statusMsg: '',
      }))
    } catch (e: any) {
      if (e?.name === 'AbortError') return
      setState(prev => ({
        ...prev,
        loading: false,
        statusMsg: '',
        error: e.message || '分析请求失败',
      }))
    }
  }, [saveToHistory])

  const loadFromHistory = useCallback((item: AIAnalysisHistory) => {
    setState(prev => ({
      ...prev,
      loading: false,
      statusMsg: '',
      content: item.analysis,
      score: item.score,
      recommendation: item.recommendation,
      recommendationColor: item.recommendation === '买入' ? '#f85149' :
        item.recommendation === '卖出' ? '#3fb950' :
        item.recommendation === '持有' ? '#58a6ff' : '#d29922',
      keyLevels: [],
      error: null,
      currentStock: { symbol: item.symbol, name: item.name, price: item.price },
    }))
  }, [])

  return {
    ...state,
    history,
    analyze,
    loadFromHistory,
    clearHistory,
    deleteHistoryItem,
  }
}
