import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import wordDetailsMeta from './data/word-details-meta.json'
import corpusMeta from './data/corpus-meta.json'
import studyMeaningsMeta from './data/study-meanings-meta.json'
import { MasteredBookScreen } from './components/MasteredBookScreen'
import { SearchScreen } from './components/SearchScreen'
import { StudyScreen } from './components/StudyScreen'
import {
  completeGroup,
  createInitialState,
  currentGroupIds,
  dailyGroupCount,
  nextStudyDayBoundary,
  restartLearning,
  restoreMastered,
  rolloverToDate,
  roundRemaining,
  studyDateKey
} from './studyEngine'
import { downloadBackup, loadStudyState, parseBackupBundle, saveStudyState } from './storage'
import {
  loadMeaningOverrides,
  removeMeaningOverride,
  saveMeaningOverrides,
  upsertMeaningOverride
} from './meaningOverrides'
import type { MeaningOverrideV1, StudyStateV4, WordEntry } from './types'
import { checkPwaUpdate, subscribeToPwaUpdate, updatePwa } from './pwa'

const ClozeScreen = lazy(() => import('./components/ClozeScreen'))

type Screen = 'home' | 'study' | 'group-summary' | 'summary' | 'settings' | 'mastered' | 'search' | 'cloze'
type Toast = { id: number; message: string }
type GroupSummary = { reviewed: number; mastered: number; groupNumber: number }

function initializeState(allWordIds: number[]) {
  const now = new Date()
  const saved = loadStudyState(corpusMeta.fingerprint, allWordIds, now)
  return rolloverToDate(
    saved ?? createInitialState(allWordIds, corpusMeta.fingerprint, studyDateKey(now)),
    studyDateKey(now)
  )
}

function isIosSafari() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
  const standalone = window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  return ios && !standalone
}

function App({ words }: { words: WordEntry[] }) {
  const allWordIds = useMemo(() => words.map((word) => word.id), [words])
  const [state, setState] = useState<StudyStateV4>(() => initializeState(allWordIds))
  const [meaningOverrides, setMeaningOverrides] = useState<MeaningOverrideV1[]>(
    () => loadMeaningOverrides(corpusMeta.fingerprint, allWordIds)
  )
  const overrideMap = useMemo(
    () => new Map(meaningOverrides.map((entry) => [entry.wordId, entry.meaning])),
    [meaningOverrides]
  )
  const personalizedWords = useMemo(
    () => words.map((word) => {
      const personalMeaning = overrideMap.get(word.id)
      return personalMeaning ? { ...word, personalMeaning } : word
    }),
    [overrideMap, words]
  )
  const wordMap = useMemo(
    () => new Map(personalizedWords.map((word) => [word.id, word])),
    [personalizedWords]
  )
  const [screen, setScreen] = useState<Screen>('home')
  const [groupSummary, setGroupSummary] = useState<GroupSummary | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [updateReady, setUpdateReady] = useState(false)
  const [showInstallGuide, setShowInstallGuide] = useState(
    () => isIosSafari() && localStorage.getItem('kaoyan-vocab.install-guide-dismissed') !== '1'
  )
  const toastCounter = useRef(0)

  const notify = useCallback((message: string) => {
    const id = ++toastCounter.current
    setToasts((current) => [...current, { id, message }])
    window.setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 2800)
  }, [])

  useEffect(() => {
    try {
      saveStudyState(state)
    } catch {
      notify('进度保存失败，请导出备份后检查浏览器存储')
    }
  }, [notify, state])

  useEffect(() => {
    try {
      saveMeaningOverrides(corpusMeta.fingerprint, meaningOverrides)
    } catch {
      notify('个人释义保存失败，请导出备份后检查浏览器存储')
    }
  }, [meaningOverrides, notify])

  useEffect(() => {
    let boundaryTimer = 0
    const scheduleBoundary = () => {
      window.clearTimeout(boundaryTimer)
      const now = new Date()
      boundaryTimer = window.setTimeout(() => {
        setState((current) => rolloverToDate(current, studyDateKey()))
        scheduleBoundary()
      }, nextStudyDayBoundary(now).getTime() - now.getTime())
    }
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        setState((current) => rolloverToDate(current, studyDateKey()))
        scheduleBoundary()
      }
    }
    scheduleBoundary()
    document.addEventListener('visibilitychange', handleResume)
    window.addEventListener('pageshow', handleResume)
    return () => {
      window.clearTimeout(boundaryTimer)
      document.removeEventListener('visibilitychange', handleResume)
      window.removeEventListener('pageshow', handleResume)
    }
  }, [])

  useEffect(() => {
    const handleUpdate = () => {
      setUpdateReady(true)
      notify('新版本已准备好，可在首页更新')
    }
    const handleOffline = () => notify('离线内容已准备好')
    const unsubscribeUpdate = subscribeToPwaUpdate(handleUpdate)
    window.addEventListener('kaoyan-offline-ready', handleOffline)
    return () => {
      unsubscribeUpdate()
      window.removeEventListener('kaoyan-offline-ready', handleOffline)
    }
  }, [notify])

  const dismissInstallGuide = () => {
    localStorage.setItem('kaoyan-vocab.install-guide-dismissed', '1')
    setShowInstallGuide(false)
  }

  const finishGroup = () => {
    const group = currentGroupIds(state)
    const pending = new Set(state.pendingMasteredIds)
    const next = completeGroup(state)
    if (next === state) return
    setGroupSummary({
      reviewed: group.length,
      mastered: group.filter((id) => pending.has(id)).length,
      groupNumber: state.completedGroups + 1
    })
    setState(next)
    setScreen(next.completedToday ? 'summary' : 'group-summary')
  }

  const importBackup = async (file: File) => {
    try {
      const now = new Date()
      const restored = parseBackupBundle(await file.text(), corpusMeta.fingerprint, allWordIds, now)
      setState(rolloverToDate(restored.state, studyDateKey(now)))
      if (restored.meaningOverrides !== null) setMeaningOverrides(restored.meaningOverrides)
      setScreen('home')
      notify(restored.meaningOverrides === null ? '学习进度已恢复，现有个人释义已保留' : '进度和个人释义已恢复')
    } catch (error) {
      notify(error instanceof Error ? error.message : '备份无法导入')
    }
  }

  const resetProgress = () => {
    setState((current) => restartLearning(current, allWordIds, studyDateKey()))
    setScreen('home')
    notify('已重新开始第 1 轮，熟词本已保留')
  }

  const restoreWord = (wordId: number) => {
    setState((current) => restoreMastered(current, wordId, allWordIds))
    notify(`${wordMap.get(wordId)?.word ?? '这个词'} 已放回下一轮`)
  }

  const savePersonalMeaning = useCallback((wordId: number, meaning: string) => {
    try {
      setMeaningOverrides((current) => upsertMeaningOverride(current, wordId, meaning))
      notify(`${wordMap.get(wordId)?.word ?? '这个词'} 的个人释义已保存`)
    } catch (error) {
      notify(error instanceof Error ? error.message : '个人释义无法保存')
    }
  }, [notify, wordMap])

  const restoreDefaultMeaning = useCallback((wordId: number) => {
    setMeaningOverrides((current) => removeMeaningOverride(current, wordId))
    notify(`${wordMap.get(wordId)?.word ?? '这个词'} 已恢复默认释义`)
  }, [notify, wordMap])

  return (
    <div className="app-shell">
      {screen === 'home' ? (
        <HomeScreen
          state={state}
          showInstallGuide={showInstallGuide}
          onDismissInstallGuide={dismissInstallGuide}
          onStudy={() => setScreen('study')}
          onSearch={() => setScreen('search')}
          onMastered={() => setScreen('mastered')}
          onCloze={() => setScreen('cloze')}
          onSettings={() => setScreen('settings')}
          onUpdate={() => void updatePwa()}
          updateReady={updateReady}
        />
      ) : null}
      {screen === 'cloze' ? (
        <Suspense fallback={<main className="bootstrap-screen"><span>正在载入完形词汇…</span><button className="text-button" type="button" onClick={() => setScreen('home')}>返回首页</button></main>}>
          <ClozeScreen onBack={() => setScreen('home')} onNotify={notify} />
        </Suspense>
      ) : null}
      {screen === 'study' ? (
        <StudyScreen
          state={state}
          wordMap={wordMap}
          onStateChange={setState}
          onBack={() => setScreen('home')}
          onCompleteGroup={finishGroup}
          onNotify={notify}
          onSavePersonalMeaning={savePersonalMeaning}
          onRestoreDefaultMeaning={restoreDefaultMeaning}
        />
      ) : null}
      {screen === 'search' ? (
        <SearchScreen
          words={personalizedWords}
          masteredIds={state.masteredIds}
          pendingMasteredIds={state.pendingMasteredIds}
          onBack={() => setScreen('home')}
          onNotify={notify}
          onSavePersonalMeaning={savePersonalMeaning}
          onRestoreDefaultMeaning={restoreDefaultMeaning}
        />
      ) : null}
      {screen === 'group-summary' && groupSummary ? (
        <GroupSummaryScreen
          summary={groupSummary}
          nextGroup={state.completedGroups + 1}
          totalGroups={dailyGroupCount(state)}
          onContinue={() => setScreen('study')}
          onHome={() => setScreen('home')}
        />
      ) : null}
      {screen === 'summary' ? <SummaryScreen state={state} onHome={() => setScreen('home')} /> : null}
      {screen === 'mastered' ? (
        <MasteredBookScreen
          masteredIds={state.masteredIds}
          words={personalizedWords}
          onBack={() => setScreen('home')}
          onRestore={restoreWord}
        />
      ) : null}
      {screen === 'settings' ? (
        <SettingsScreen
          state={state}
          onBack={() => setScreen('home')}
          onExport={() => downloadBackup(state, meaningOverrides)}
          onImport={importBackup}
          onCheckUpdate={() => {
            void checkPwaUpdate().then((checked) => {
              notify(checked ? '已检查更新；有新版时首页会显示更新按钮' : '暂时无法检查，请联网后再试')
            })
          }}
          onReset={resetProgress}
        />
      ) : null}
      <div className="toast-region" aria-live="polite" aria-atomic="true">
        {toasts.map((toast) => <div className="toast" key={toast.id}>{toast.message}</div>)}
      </div>
    </div>
  )
}

interface HomeProps {
  state: StudyStateV4
  showInstallGuide: boolean
  onDismissInstallGuide: () => void
  onStudy: () => void
  onSearch: () => void
  onMastered: () => void
  onCloze: () => void
  onSettings: () => void
  onUpdate: () => void
  updateReady: boolean
}

function HomeScreen({
  state,
  showInstallGuide,
  onDismissInstallGuide,
  onStudy,
  onSearch,
  onMastered,
  onCloze,
  onSettings,
  onUpdate,
  updateReady
}: HomeProps) {
  const completedGroups = state.completedToday ? state.lastSummary?.groups ?? 0 : state.completedGroups
  const totalGroups = state.completedToday ? state.lastSummary?.groups ?? 0 : dailyGroupCount(state)
  const completedWords = state.completedToday
    ? state.lastSummary?.reviewed ?? 0
    : state.completedGroups * 20 + state.groupSeenCount
  const totalWords = state.completedToday ? state.lastSummary?.reviewed ?? 0 : state.dailyBatch.length
  const progress = totalGroups === 0 ? 100 : Math.round((completedGroups / totalGroups) * 100)
  const buttonLabel = state.allCompleted ? '全部过完' : state.completedToday
    ? '今天已完成'
    : state.completedGroups > 0 || state.groupSeenCount > 0
      ? `继续第 ${state.completedGroups + 1} 组`
      : '开始第 1 组'

  return (
    <main className="home-page page">
      <header className="topbar">
        <div className="brand-mark" aria-hidden="true">词</div>
        <div className="topbar-actions">
          <button className="text-button" type="button" onClick={onSearch}>查词</button>
          <button className="text-button" type="button" onClick={onSettings}>设置</button>
        </div>
      </header>

      {showInstallGuide ? (
        <section className="install-guide" aria-label="安装说明">
          <button className="guide-close" type="button" onClick={onDismissInstallGuide} aria-label="关闭安装说明">×</button>
          <strong>把它放到 iPhone 主屏幕</strong>
          <p>点 Safari 底部的“分享”，再选“添加到主屏幕”。首次打开成功后即可离线使用。</p>
        </section>
      ) : null}

      <section className="hero-block">
        <p className="round-label">第 {state.round} 轮</p>
        <h1>考研单词</h1>
        <p className="method-note">每天十五组，每组二十词。每日中午 12:00 刷新。</p>
      </section>

      <section className="today-panel" aria-label="今日进度">
        <div className="progress-copy">
          <span>今日进度</span>
          <strong>{completedGroups}<small> / {totalGroups} 组</small></strong>
        </div>
        <div className="progress-track" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
        <div className="progress-meta">
          <span>{completedWords} / {totalWords} 词</span>
          <span>本轮还剩 {roundRemaining(state)} 词</span>
          <span>下一轮已留下 {state.nextRoundQueue.length} 词</span>
        </div>
      </section>

      <button
        className="primary-button home-action"
        type="button"
        onClick={onStudy}
        disabled={state.completedToday || state.allCompleted || state.dailyBatch.length === 0}
      >
        {buttonLabel}
      </button>
      <button className="book-link" type="button" onClick={onMastered}>
        <span><strong>熟词本</strong><small>只收你确认已经吃透的词</small></span>
        <b>{state.masteredIds.length} 词</b>
      </button>
      <button className="book-link" type="button" onClick={onCloze}>
        <span><strong>完形词汇筛选</strong><small>2017—2026 · 英语一 / 二 · 只消除，不分轮次</small></span>
        <b>进入 ›</b>
      </button>
      {updateReady ? <button className="update-link" type="button" onClick={onUpdate}>应用已下载的新版本</button> : null}
    </main>
  )
}

function GroupSummaryScreen({
  summary,
  nextGroup,
  totalGroups,
  onContinue,
  onHome
}: {
  summary: GroupSummary
  nextGroup: number
  totalGroups: number
  onContinue: () => void
  onHome: () => void
}) {
  return (
    <main className="summary-page page group-summary-page">
      <p className="round-label">第 {summary.groupNumber} 组完成</p>
      <h1>{summary.reviewed} 词</h1>
      <p className="summary-lead">其中 {summary.mastered} 个词已进入熟词本，其余词会在整轮结束后再见。</p>
      <button className="primary-button" type="button" onClick={onContinue}>继续第 {nextGroup} / {totalGroups} 组</button>
      <button className="text-button summary-home" type="button" onClick={onHome}>先回首页</button>
    </main>
  )
}

function SummaryScreen({ state, onHome }: { state: StudyStateV4; onHome: () => void }) {
  const summary = state.lastSummary
  return (
    <main className="summary-page page">
      <p className="round-label">今天结束</p>
      <h1>{summary?.groups ?? 0} 组</h1>
      <p className="summary-lead">今天完成 {summary?.reviewed ?? 0} 词，标为熟词 {summary?.mastered ?? 0} 个。</p>
      <dl className="summary-list">
        <div><dt>今日学习</dt><dd>{summary?.reviewed ?? 0} 词</dd></div>
        <div><dt>本轮还剩</dt><dd>{summary?.roundRemaining ?? 0}</dd></div>
        <div><dt>熟词本</dt><dd>{state.masteredIds.length}</dd></div>
      </dl>
      {summary?.roundCompleted && !state.allCompleted ? <p className="round-complete">这一轮已经完成，下一轮从下次中午 12 点刷新后开始。</p> : null}
      {state.allCompleted ? <p className="round-complete">当前学习池已经全部过完。</p> : null}
      <button className="primary-button" type="button" onClick={onHome}>返回首页</button>
    </main>
  )
}

interface SettingsProps {
  state: StudyStateV4
  onBack: () => void
  onExport: () => void
  onImport: (file: File) => Promise<void>
  onCheckUpdate: () => void
  onReset: () => void
}

function SettingsScreen({ state, onBack, onExport, onImport, onCheckUpdate, onReset }: SettingsProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [resetStep, setResetStep] = useState<0 | 1 | 2>(0)

  return (
    <main className="settings-page page">
      <header className="settings-header">
        <button className="back-button" type="button" onClick={onBack}>返回</button>
        <h1>设置</h1>
      </header>

      <section className="settings-group">
        <h2>学习进度</h2>
        <button className="settings-row" type="button" onClick={onExport}>
          <span><strong>导出备份</strong><small>保存进度、熟词本和个人校订释义</small></span><b>导出</b>
        </button>
        <button className="settings-row" type="button" onClick={() => inputRef.current?.click()}>
          <span><strong>导入备份</strong><small>新版恢复个人释义；旧备份不会清空现有校订</small></span><b>选择文件</b>
        </button>
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          accept="application/json,.json"
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void onImport(file)
            event.target.value = ''
          }}
        />
      </section>

      <section className="settings-group">
        <h2>应用更新</h2>
        <button className="settings-row" type="button" onClick={onCheckUpdate}>
          <span><strong>检查新版本</strong><small>有新版时回到首页更新，学习进度不会清空</small></span><b>检查</b>
        </button>
      </section>

      <section className="settings-group">
        <h2>词表</h2>
        <div className="source-note">
          <strong>PDF 实际收录 {corpusMeta.wordCount} 条词条</strong>
          <p>前 116 页各 47 条，末页 41 条；两个 coordinate 条目释义不同，按原书保留。全部 {studyMeaningsMeta.wordCount} 个词以考研大纲释义为底，并用 ECDICT 核对词头；其中 {studyMeaningsMeta.qwertyCrossCheck.coveredWords} 个又与 Qwerty Learner 公开考研词表交叉检查，{studyMeaningsMeta.crossCheck.coveredWords} 个与另一份独立考研词库复核，{studyMeaningsMeta.statusCounts.curated} 个冲突、缺项或常见义问题经过人工校订。同一词条会参考公开考研词库，把基础义、常见义排在前面；自动程序只重排大纲已有义项，不擅自添加释义。自动交叉检查只说明词头和已有义项相符，不代表常见义已经完整；发现遗漏会继续人工补正。红宝书扫描释义不作为主释义。另收录 {wordDetailsMeta.collocationCount} 条红宝书固定搭配、{wordDetailsMeta.examEntryCount} 个英语一真题词条。App 不包含原 PDF。</p>
        </div>
      </section>

      <section className="settings-group danger-zone">
        <h2>重新开始</h2>
        <button className="danger-button" type="button" onClick={() => setResetStep(1)}>重新学习未熟词</button>
      </section>

      {resetStep > 0 ? (
        <div className="modal-backdrop" role="presentation">
          <section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="reset-title">
            {resetStep === 1 ? (
              <>
                <h2 id="reset-title">先留一份备份</h2>
                <p>当前轮次和小组位置会重置，熟词本不会清空。建议先导出备份。</p>
                <button className="secondary-button" type="button" onClick={onExport}>导出备份</button>
                <button className="danger-button" type="button" onClick={() => setResetStep(2)}>继续重置</button>
              </>
            ) : (
              <>
                <h2 id="reset-title">确定从第 1 轮重来？</h2>
                <p>未标熟词会从第 1 轮重新开始；熟词本保持不变。</p>
                <button className="danger-button solid" type="button" onClick={onReset}>确认重新学习</button>
              </>
            )}
            <button className="text-button modal-cancel" type="button" onClick={() => setResetStep(0)}>取消</button>
          </section>
        </div>
      ) : null}
    </main>
  )
}

export default App
