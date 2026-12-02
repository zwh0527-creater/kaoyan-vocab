import { useMemo, useState } from 'react'
import rawWords from '../data/cloze-words.json'
import './cloze.css'

const words = rawWords.map(([word, meaning]) => ({ word, meaning }))
const validWords = new Set(words.map(({ word }) => word))
const STORAGE_KEY = 'kaoyan-vocab.cloze-eliminated.v1'

function loadEliminated(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter((word): word is string => typeof word === 'string' && validWords.has(word)))
  } catch {
    return new Set()
  }
}

export default function ClozeScreen({ onBack, onNotify }: {
  onBack: () => void
  onNotify: (message: string) => void
}) {
  const [eliminated, setEliminated] = useState(loadEliminated)
  const [mode, setMode] = useState<'remaining' | 'eliminated' | 'all'>('remaining')
  const [query, setQuery] = useState('')
  const [showMeanings, setShowMeanings] = useState(true)
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set())
  const [lastChange, setLastChange] = useState<{ word: string; wasEliminated: boolean } | null>(null)
  const [limit, setLimit] = useState(100)
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return words.filter(({ word, meaning }) =>
      (mode === 'all' || (mode === 'eliminated' ? eliminated.has(word) : !eliminated.has(word))) &&
      (!needle || word.toLowerCase().includes(needle) || meaning.includes(needle)))
  }, [eliminated, mode, query])

  function save(next: Set<string>) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]))
      setEliminated(next)
      return true
    } catch {
      onNotify('保存失败，请检查浏览器存储空间')
      return false
    }
  }

  function toggle(word: string) {
    const next = new Set(eliminated)
    const wasEliminated = next.has(word)
    if (wasEliminated) next.delete(word)
    else next.add(word)
    if (save(next)) setLastChange({ word, wasEliminated })
  }

  function undo() {
    if (!lastChange) return
    const next = new Set(eliminated)
    if (lastChange.wasEliminated) next.add(lastChange.word)
    else next.delete(lastChange.word)
    if (save(next)) setLastChange(null)
  }

  function reveal(word: string) {
    setRevealed(current => {
      const next = new Set(current)
      if (next.has(word)) next.delete(word)
      else next.add(word)
      return next
    })
  }

  return (
    <main className="page cloze-page">
      <header className="cloze-header">
        <button className="back-button" type="button" onClick={onBack}>‹ 返回</button>
        <strong>完形词汇筛选</strong>
        <button className="text-button" type="button" onClick={undo} disabled={!lastChange}>撤销</button>
      </header>
      <section className="cloze-intro">
        <p className="round-label">2017—2026 · 英语一 / 英语二</p>
        <h1>会的词，直接划掉。</h1>
        <p>勾选即移出待记列表，无每日任务、无复习轮次。</p>
        <div className="cloze-counts" aria-live="polite">
          <span>剩余 <b>{words.length - eliminated.size}</b></span>
          <span>已消除 {eliminated.size} / {words.length}</span>
        </div>
        <div className="progress-track" aria-hidden="true"><span style={{ width: (eliminated.size / words.length * 100) + '%' }} /></div>
      </section>
      <div className="cloze-controls">
        <div className="cloze-tabs" aria-label="词汇范围">
          {([['remaining', '待记'], ['eliminated', '已消除'], ['all', '全部']] as const).map(([value, label]) =>
            <button key={value} type="button" aria-pressed={mode === value} onClick={() => { setMode(value); setLimit(100) }}>{label}</button>
          )}
        </div>
        <div className="cloze-search">
          <input type="search" aria-label="搜索完形词汇" placeholder="搜索单词或释义" value={query} onChange={e => { setQuery(e.target.value); setLimit(100) }} />
          <button type="button" className="text-button" onClick={() => { setShowMeanings(!showMeanings); setRevealed(new Set()) }}>{showMeanings ? '隐藏释义' : '显示释义'}</button>
        </div>
      </div>
      <p className="search-count">当前 {filtered.length} 词 · {mode === 'eliminated' ? '取消勾选即可恢复' : '掌握后点击右侧勾选'}</p>
      <div className="cloze-list">
        {filtered.slice(0, limit).map(({ word, meaning }) => (
          <article className="cloze-row" key={word}>
            <div className="cloze-word">
              <strong>{word}</strong>
              {showMeanings ? <span>{meaning}</span> :
                <button type="button" className="cloze-meaning" aria-expanded={revealed.has(word)} onClick={() => reveal(word)}>{revealed.has(word) ? meaning : '点击查看释义'}</button>}
            </div>
            <label className="cloze-check">
              <input type="checkbox" checked={eliminated.has(word)} onChange={() => toggle(word)} aria-label={(eliminated.has(word) ? '恢复 ' : '消除 ') + word} />
            </label>
          </article>
        ))}
      </div>
      {filtered.length > limit && <button className="secondary-button cloze-more" type="button" onClick={() => setLimit(n => n + 100)}>显示更多（还有 {filtered.length - limit} 词）</button>}
      {filtered.length === 0 && <p className="search-message">{query.trim() ? '没有匹配的词汇。' : mode === 'remaining' ? '待记词汇已全部消除。' : '这里暂时没有词汇。'}</p>}
      <p className="cloze-note">进度独立保存在当前设备，与大纲词库互不影响。词表沿用此前整理版，尚未逐项核验原卷。</p>
    </main>
  )
}
