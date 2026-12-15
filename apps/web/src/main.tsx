import { createRoot } from 'react-dom/client'
import { useState, useEffect, useRef, type CSSProperties } from 'react'
import {
  Square,
  Cpu,
  PanelLeft,
  PanelRightClose,
  PanelRightOpen,
  SquarePen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  ArrowUp,
  FileCode2,
  MessageSquare,
  Plus,
  ArrowUpRight,
  FlaskConical,
  Check,
  Copy,
  Terminal,
  Layers,
  ScanLine,
  CircuitBoard,
  Settings as SettingsIcon,
  GripVertical,
  Compass,
} from 'lucide-react'
import {
  snapshot,
  message,
  type Message,
  type Snapshot,
  type Citation,
} from '../../../packages/contracts/src/index.ts'
import './style.css'
import './sidebar.css'
import './theme-light.css'
import { Workbench, workbenchSections } from './Workbench.tsx'
import { Explorer } from './Explorer.tsx'
import { Settings as SettingsPanel } from './Settings.tsx'
import { StartPage } from './StartPage.tsx'
import {
  applyTheme,
  readTheme,
  saveTheme,
  watchSystemTheme,
  type ThemeMode,
} from './theme.ts'
import type { ContextPlan } from '../../../packages/contracts/src/index.ts'
const emptyPlan: ContextPlan = { items: [], budget: 6000, intent: 'auto' }
applyTheme(readTheme())

let csrf = ''
async function request(path: string, body?: unknown, mock = true) {
  const r = await fetch(
    '/api/v1/' + path,
    body
      ? {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-FPE-CSRF': csrf,
            'X-FPE-Action': 'user',
            'X-FPE': mock ? 'mock' : 'local',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        }
      : {},
  )
  const json = await r.json()
  if (!r.ok) throw Error(json.error?.message ?? '请求失败')
  return json.data
}
function App() {
  const [store, setStore] = useState<Snapshot>({
    cursor: 0,
    projects: [],
    sessions: [],
    mock: true,
  })
  const [sid, setSid] = useState(location.hash.slice(1))
  const [project, setProject] = useState('prj13')
  const [mode, setMode] = useState<'chat' | 'build'>('chat')
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [left, setLeft] = useState(window.innerWidth >= 960)
  const [right, setRight] = useState(false)
  const [rightWidth, setRightWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('fpe.right.width'))
      return Number.isFinite(saved) && saved >= 320 && saved <= 760
        ? saved
        : 420
    } catch {
      return 420
    }
  })
  const [resizing, setResizing] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>(() => readTheme())
  const [reference, setReference] = useState<Citation>()
  const [busy, setBusy] = useState(false)
  const [online, setOnline] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const leftNavRef = useRef<HTMLElement>(null)
  const leftOpenRef = useRef<HTMLButtonElement>(null)
  const rightDockRef = useRef<HTMLDivElement>(null)
  const rightOpenRef = useRef<HTMLButtonElement>(null)
  const current = store.sessions.find((s) => s.id === sid)
  const pid = current?.projectId ?? project
  const kind = current?.mode ?? mode
  const drafts = useRef(new Map<string, string>())
  const draftKey = sid || pid + kind
  const options = store.projects.find((p) => p.id === pid)
  const [preview, setPreview] = useState<Omit<Citation, 'id'>>()
  const [estimate, setEstimate] = useState('')
  const [plan, setPlan] = useState<ContextPlan>(emptyPlan)
  const [answerSeed, setAnswerSeed] = useState('')
  const [answerSeedVersion, setAnswerSeedVersion] = useState(0)
  const [panel, setPanel] = useState('')
  const [explorer, setExplorer] = useState('')
  const [compare, setCompare] = useState<Citation>()
  const [attached, setAttached] = useState(false)
  const last = messages.at(-1)
  const running = last?.streaming
  const pending = store.requests?.filter((r) => r.sessionId === sid) ?? []
  useEffect(() => {
    let stale = false
    setPlan({ ...emptyPlan, items: [] })
    if (sid && !store.mock)
      request('sessions/' + encodeURIComponent(sid) + '/context')
        .then((p) => {
          if (!stale) setPlan(p)
        })
        .catch(() => {})
    setAttached(false)
    setPreview(undefined)
    if (!store.mock && !sid)
      request('projects/' + pid + '/context')
        .then((v) => {
          if (!stale) setPreview(v)
        })
        .catch(() => {})
    return () => {
      stale = true
    }
  }, [pid, sid, store.mock])
  useEffect(() => {
    setEstimate('')
    if (
      store.mock ||
      (!plan.items.length && !plan.knowledge?.length) ||
      running
    )
      return
    let stale = false
    const timer = setTimeout(() => {
      request(
        'projects/' + pid + '/preview',
        {
          context: plan,
          text: draft,
          sessionId: sid || undefined,
          include: attached,
        },
        false,
      )
        .then((m) => {
          if (!stale)
            setEstimate(
              '估算 ' +
                m.estimate +
                ' / ' +
                m.budget +
                (m.omitted.length
                  ? ' · ' + m.omitted.map((v: any) => v.reason).join('、')
                  : ''),
            )
        })
        .catch((e) => {
          if (!stale) setEstimate(e.message)
        })
    }, 350)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [plan, pid, sid, draft, attached, running, store.mock])
  const prompts = [
    ['工程概览', '工程的顶层和器件是什么？', Layers],
    ['约束检查', 'XDC 约束文件在哪里？', ScanLine],
    ...(store.mock && pid === 'prj13'
      ? [['仿真判据', '仲裁器仿真如何判定通过？', FlaskConical]]
      : []),
  ] as const
  function widthLimit() {
    return Math.min(
      760,
      Math.max(320, window.innerWidth - 48 - (left ? 244 : 0) - 320),
    )
  }
  function nudgeWidth(delta: number) {
    setRightWidth((width) =>
      Math.round(Math.min(widthLimit(), Math.max(320, width + delta))),
    )
  }
  function showSection(section: string) {
    setReference(undefined)
    setAnswerSeed('')
    setPanel(section)
    setRight(true)
    if (innerWidth < 960) setLeft(false)
  }
  function openDraft(text: string, section: string) {
    setAnswerSeed(text)
    setAnswerSeedVersion((version) => version + 1)
    setReference(undefined)
    setPanel(section)
    setRight(true)
    if (innerWidth < 960) setLeft(false)
  }
  function closeLeftNav() {
    const restoreFocus = !!leftNavRef.current?.contains(document.activeElement)
    setLeft(false)
    if (restoreFocus) requestAnimationFrame(() => leftOpenRef.current?.focus())
  }
  function collapseRight() {
    const restoreFocus = !!rightDockRef.current?.contains(
      document.activeElement,
    )
    setRight(false)
    setAnswerSeed('')
    if (restoreFocus) requestAnimationFrame(() => rightOpenRef.current?.focus())
  }
  function toggleRight() {
    if (right) collapseRight()
    else {
      setRight(true)
      if (innerWidth < 960) setLeft(false)
    }
  }
  async function refreshStore() {
    const data = snapshot.parse(await request('bootstrap'))
    setStore((prev) => (data.cursor >= prev.cursor ? data : prev))
  }
  function select(id: string, p = pid, m = kind) {
    if (sid !== id) setMessages([])
    setProject(p)
    setMode(m)
    setSid(id)
    location.hash = id
    setReference(undefined)
    if (innerWidth < 1280) {
      setRight(false)
      setAnswerSeed('')
    }
    setError('')
    if (innerWidth < 960) setLeft(false)
    input.current?.focus()
  }
  useEffect(() => {
    const onHash = () => {
      if (location.hash.slice(1) !== sid) select(location.hash.slice(1))
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if (e.ctrlKey && e.key.toLowerCase() === 'k' && !store.mock) {
        e.preventDefault()
        showSection('任务')
      }
      if (e.key === 'Escape') {
        collapseRight()
        if (innerWidth < 960) closeLeftNav()
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        if (left) closeLeftNav()
        else setLeft(true)
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        toggleRight()
      }
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('keydown', onKey)
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('fpe.right.width', String(rightWidth))
    } catch {
      /* The sidebar still resizes when storage is unavailable. */
    }
  }, [rightWidth])
  useEffect(() => {
    const clamp = () => {
      setRightWidth((width) =>
        Math.round(Math.min(widthLimit(), Math.max(320, width))),
      )
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [left, right])
  useEffect(() => {
    applyTheme(theme)
    saveTheme(theme)
    return watchSystemTheme(theme, () => applyTheme('system'))
  }, [theme])
  useEffect(() => {
    if (!resizing) return
    const move = (event: PointerEvent) => {
      const width = window.innerWidth - event.clientX - 48
      setRightWidth(Math.round(Math.min(widthLimit(), Math.max(320, width))))
    }
    const stop = () => setResizing(false)
    document.body.classList.add('resizing-panel')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      document.body.classList.remove('resizing-panel')
    }
  }, [resizing, left])
  useEffect(() => {
    let live = true,
      stream: EventSource | undefined
    async function refresh() {
      const data = snapshot.parse(await request('bootstrap'))
      if (!live) return
      setStore((prev) => (data.cursor >= prev.cursor ? data : prev))
      if (!stream) {
        stream = new EventSource('/api/v1/events?after=' + data.cursor)
        stream.onopen = () => setOnline(true)
        stream.onerror = () => setOnline(false)
        for (const key of [
          'project.changed',
          'session.created',
          'turn.message',
          'turn.delta',
          'turn.finished',
          'approval.changed',
          'reset.required',
        ])
          stream.addEventListener(key, () =>
            refresh().catch(() => setOnline(false)),
          )
      }
    }
    refresh().catch(() => setError('连接失败，请刷新页面'))
    return () => {
      live = false
      stream?.close()
    }
  }, [])
  useEffect(() => {
    setDraft(drafts.current.get(draftKey) ?? '')
  }, [draftKey])
  useEffect(() => {
    if (!sid) return
    let live = true
    request('sessions/' + encodeURIComponent(sid) + '/turns')
      .then((r) => {
        if (live) setMessages(message.array().parse(r))
      })
      .catch((e) => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [sid, store.cursor])
  useEffect(() => {
    bottom.current?.scrollIntoView()
  }, [messages.length, last?.text])
  async function ask(text: string) {
    if (store.model === 'offline') {
      showSection('任务')
      return
    }
    if (store.modelReady === false) {
      setSettingsOpen(true)
      setError('请先在设置中选择可用的模型供应商')
      return
    }
    if (!text.trim() || busy || running || !online) return
    setBusy(true)
    setError('')
    try {
      const key =
        sid ||
        (
          await request(
            'sessions',
            {
              projectId: pid,
              mode: kind,
              snapshotSha: attached ? preview?.sha : undefined,
            },
            store.mock,
          )
        ).id
      await request(
        'sessions/' + key + '/turns',
        { text, context: store.mock ? undefined : plan },
        store.mock,
      )
      setPlan((p) => ({
        ...p,
        knowledge: [],
        items: p.items.filter((f) => f.pinned || f.exclude),
      }))
      drafts.current.delete(draftKey)
      setDraft('')
      if (!sid) select(key)
      const data = snapshot.parse(await request('bootstrap'))
      setStore((prev) => (data.cursor >= prev.cursor ? data : prev))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      input.current?.focus()
    }
  }
  const shownPanel = store.mock ? '' : panel
  const SectionIcon =
    workbenchSections.find(
      ([sectionName]) => sectionName === shownPanel,
    )?.[1] ?? Compass
  const modelLabel = store.mock
    ? 'Mock'
    : store.model === 'offline'
      ? '仅本机工程'
      : store.modelReady === false
        ? '未配置模型'
        : (store.provider ??
          (store.model === 'deepseek-v4.1-flash'
            ? 'DeepSeek Flash'
            : (store.model ?? '')))
  const dockStyle = { '--right-width': `${rightWidth}px` } as CSSProperties
  return (
    <div className="flex h-dvh app-shell">
      {explorer && (
        <Explorer
          pid={pid}
          name={options?.name ?? pid}
          plan={plan}
          update={setPlan}
          initial={explorer}
          reference={compare}
          request={request}
          close={() => {
            setExplorer('')
            setCompare(undefined)
          }}
          open={(p) => {
            setExplorer('')
            setCompare(undefined)
            select('', p)
          }}
        />
      )}
      <nav
        ref={leftNavRef}
        className={'side-left' + (left ? ' open' : ' collapsed')}
        aria-label="主导航"
        aria-hidden={!left || undefined}
        inert={!left || undefined}
      >
        <div className="brand">
          <Cpu size={22} /> FPGA Expert{' '}
          <button aria-label="收起导航" onClick={closeLeftNav}>
            <PanelLeft />
          </button>
        </div>
        <div className="mode-switch" role="group" aria-label="会话模式">
          {(['chat', 'build'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={m === kind ? 'active' : ''}
              aria-pressed={m === kind}
              title="切换模式会新建会话"
              onClick={() => {
                if (m !== kind) select('', pid, m)
              }}
            >
              {m === 'chat' ? <MessageSquare /> : <Terminal />}
              <span>{m === 'chat' ? 'Chat' : 'Build'}</span>
            </button>
          ))}
        </div>
        <div className="side-actions">
          <button className="new" onClick={() => select('')}>
            <SquarePen />
            新会话
          </button>
          {!store.mock && (
            <>
              <button onClick={() => setExplorer('挂载')}>
                <FolderOpen />
                挂载工程
              </button>
              <button onClick={() => setExplorer('文件')}>
                <FileCode2 />
                工程文件
              </button>
            </>
          )}
        </div>
        <small className="nav-section-label">项目</small>
        {store.projects.map((p) => (
          <div key={p.id}>
            <button
              className={'project ' + (pid === p.id ? 'picked' : '')}
              onClick={() => select('', p.id)}
            >
              <FolderOpen />
              {p.name}
              {pid === p.id ? <ChevronDown /> : <ChevronRight />}
            </button>
            {pid === p.id && (
              <div className="history">
                {store.sessions
                  .filter((s) => s.projectId === pid)
                  .map((s) => (
                    <button
                      key={s.id}
                      title={s.title}
                      className={sid === s.id ? 'active' : ''}
                      onClick={() => select(s.id)}
                    >
                      {s.mode === 'chat' ? <MessageSquare /> : <Terminal />}
                      <span>{s.title}</span>
                    </button>
                  ))}
                {!store.sessions.some((s) => s.projectId === pid) && (
                  <div>暂无会话</div>
                )}
              </div>
            )}
          </div>
        ))}
        <div className="nav-bottom">
          <button
            className="settings-entry"
            aria-label="设置"
            title="设置"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon />
            设置
          </button>
          <footer>
            <FlaskConical />
            {store.mock
              ? '模拟环境'
              : store.model === 'offline'
                ? '本机工程'
                : 'DSH Runtime'}{' '}
            <i className={online ? 'ok' : ''} />
            {online ? '已连接' : '连接中'}
          </footer>
        </div>
      </nav>
      <main>
        <header>
          {!left && (
            <button
              ref={leftOpenRef}
              aria-label="展开导航"
              onClick={() => setLeft(true)}
            >
              <PanelLeft />
            </button>
          )}
          <span>{options?.name}</span>
          <ChevronRight />
          <b>{current?.title ?? '新会话'}</b>
          <button
            ref={rightOpenRef}
            aria-label={right ? '收起工作台' : '展开工作台'}
            aria-expanded={right}
            title="右侧工作台"
            onClick={toggleRight}
          >
            {right ? <PanelRightClose /> : <PanelRightOpen />}
          </button>
        </header>
        <section>
          {!messages.length ? (
            <div className="welcome">
              <div className="hero">
                <CircuitBoard size={34} />
              </div>
              <h1>从工程里找答案</h1>
              <p>
                {options?.name} ·{' '}
                {store.mock
                  ? '只读示例，回答附带来源'
                  : attached
                    ? '将随问题发送下方工程快照'
                    : '默认仅发送对话，可选择附加工程快照'}
              </p>
              <div className="prompts">
                {prompts.map(([name, q, Icon]: any) => (
                  <button
                    key={name}
                    onClick={() =>
                      store.mock || attached ? ask(q) : setDraft(q)
                    }
                    disabled={busy}
                  >
                    <Icon />
                    <strong>{name}</strong>
                    <span>{q}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <article>
              {messages.map((m, i) => (
                <div className={m.role} key={i}>
                  {m.role === 'assistant' && (
                    <strong>
                      <Cpu />
                      FPGA Expert
                    </strong>
                  )}
                  <div>
                    {m.text.split(/(\[REF:[^\]\n]+\])/g).map((s, j) => {
                      const r = m.refs?.find((f) => '[REF:' + f.id + ']' === s)
                      return r ? (
                        <button
                          key={j}
                          className="inline-ref"
                          onClick={() => {
                            setReference(r)
                            setRight(true)
                          }}
                        >
                          {r.title} {r.start ? 'L' + r.start : ''}
                        </button>
                      ) : (
                        s
                      )
                    })}
                    {m.streaming && (
                      <span className="stream">
                        {m.text ? ' ▍' : '正在等待模型…'}
                      </span>
                    )}
                  </div>
                  {m.refs
                    ?.filter((f) => f.mountId || f.sourceId)
                    .map((f) => (
                      <button
                        key={f.id}
                        className="ref"
                        onClick={() => {
                          setReference(f)
                          setRight(true)
                          setCopied(false)
                        }}
                      >
                        <FileCode2 />
                        {f.sourceId
                          ? f.locator
                          : f.title + ' · L' + f.start + '–' + f.end}
                        <ArrowUpRight />
                      </button>
                    ))}
                  {!store.mock &&
                    m.role === 'assistant' &&
                    !m.streaming &&
                    m.text && (
                      <div className="answer-actions">
                        <button onClick={() => openDraft(m.text, '任务')}>
                          起草任务
                        </button>
                        {kind === 'build' &&
                          /\x60{3}(?:verilog|systemverilog|vhdl|xdc|tcl|sv|v)?[ \t]*\r?\n/i.test(
                            m.text,
                          ) && (
                            <button onClick={() => openDraft(m.text, '编辑')}>
                              预览代码建议
                            </button>
                          )}
                      </div>
                    )}
                  {m.manifest &&
                    !!(m.manifest.estimate || m.manifest.omitted.length) && (
                      <details className="usage">
                        <summary>
                          上下文估算 {m.manifest.estimate} / {m.manifest.budget}{' '}
                          · 未附加 {m.manifest.omitted.length}
                        </summary>
                        {m.manifest.omitted.map((o, i) => (
                          <p key={i}>
                            {o.reason} · {o.id}
                          </p>
                        ))}
                      </details>
                    )}
                  {m.ref && (
                    <button
                      className="ref"
                      onClick={() => {
                        setReference(m.ref)
                        setCopied(false)
                        setRight(true)
                      }}
                    >
                      <FileCode2 />
                      {m.ref.title}
                      <ArrowUpRight />
                    </button>
                  )}
                </div>
              ))}
              <div ref={bottom} />
            </article>
          )}
        </section>
        <div className="composer">
          {error && <div role="alert">{error}</div>}
          {pending.map((r) => (
            <form
              key={r.id}
              className="approval"
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                const outcome = (
                  e.nativeEvent as SubmitEvent
                ).submitter?.getAttribute('value')
                const body = outcome
                  ? { outcome }
                  : {
                      answers: r.questions?.map((q, n) => ({
                        id: q.id,
                        selected: f.getAll('q' + n),
                        custom: f.get('c' + n),
                      })),
                    }
                request('approvals/' + r.id, body, false).catch((err) =>
                  setError(err.message),
                )
              }}
            >
              {r.tool ? (
                <strong>仅本次允许调用 {r.tool}？</strong>
              ) : (
                r.questions?.map((q, n) => (
                  <fieldset key={q.id}>
                    <legend>{q.question}</legend>
                    {q.options?.map((o) => (
                      <label key={o.label}>
                        <input
                          name={'q' + n}
                          value={o.label}
                          type={q.multiSelect ? 'checkbox' : 'radio'}
                        />
                        {o.label}
                      </label>
                    ))}
                    <input
                      type="text"
                      placeholder="补充回答"
                      name={'c' + n}
                      maxLength={2000}
                    />
                  </fieldset>
                ))
              )}
              <button value={r.tool ? 'allowed-once' : ''}>
                {r.tool ? '允许一次' : '提交'}
              </button>
              <button value={r.tool ? 'rejected' : 'cancelled'}>
                {r.tool ? '拒绝' : '取消'}
              </button>
            </form>
          ))}
          {!store.mock && (
            <div className="context">
              <button onClick={() => setExplorer('上下文')}>
                <Plus />
                上下文 ·{' '}
                {plan.items.filter((f) => !f.exclude).length +
                  (plan.knowledge?.length ?? 0)}{' '}
                个片段
              </button>
              <button onClick={() => setExplorer('约束')}>XDC</button>
              <button onClick={() => setExplorer('搜索')}>搜索源码</button>
              {estimate && <small>{estimate}</small>}
              {sid && messages.some((m) => m.ref) && (
                <label>
                  <input
                    type="checkbox"
                    checked={plan.summary !== false}
                    onChange={(e) =>
                      setPlan({ ...plan, summary: e.target.checked })
                    }
                  />
                  继续附加工程摘要
                </label>
              )}
            </div>
          )}
          {!store.mock && !sid && (
            <div className="context">
              <label>
                <input
                  type="checkbox"
                  checked={attached}
                  disabled={!preview}
                  onChange={(e) => setAttached(e.target.checked)}
                />
                {preview
                  ? '本会话附加 ' + preview.title + ' 快照'
                  : '未找到可用 XPR'}
              </label>
              {preview && (
                <button
                  onClick={() => {
                    setReference({ ...preview, id: 'preview' })
                    setRight(true)
                  }}
                >
                  预览发送内容
                </button>
              )}
            </div>
          )}
          <div className="box">
            <textarea
              ref={input}
              placeholder="询问当前工程…"
              maxLength={4000}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value)
                drafts.current.set(draftKey, e.target.value)
              }}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault()
                  ask(draft)
                }
              }}
            />
            <div className="bar">
              <button
                aria-label="新会话"
                title="新会话"
                onClick={() => select('')}
              >
                <Plus />
              </button>
              <span
                title={
                  store.provider
                    ? store.provider + ' · ' + (store.model ?? '')
                    : store.model
                }
              >
                {modelLabel}
              </span>
              {running ? (
                <button
                  className="send"
                  aria-label="停止回答"
                  onClick={() =>
                    request(
                      'sessions/' + sid + '/stop',
                      { turnId: last?.turnId },
                      false,
                    ).catch((e) => setError(e.message))
                  }
                >
                  <Square />
                </button>
              ) : (
                <button
                  className="send"
                  aria-label="发送"
                  disabled={!draft.trim() || busy || !online}
                  onClick={() => ask(draft)}
                >
                  <ArrowUp />
                </button>
              )}
            </div>
          </div>
          <p>
            {store.mock
              ? '本地模拟 · 不会运行 Vivado 或操作板卡'
              : store.model === 'offline'
                ? '仅本机工程 · 发送键打开任务草稿 · 模型关闭'
                : store.modelReady === false
                  ? '未配置模型 · 请在左下角“设置”中添加或选择供应商'
                  : (store.provider ?? 'OpenCode Go') +
                    ' · ' +
                    (plan.knowledge?.length
                      ? '将发送所选资料' +
                        (plan.items.some((i) => !i.exclude) ? '与源码' : '')
                      : plan.items.some((i) => !i.exclude)
                        ? '将发送所选源码'
                        : sid
                          ? last?.ref && plan.summary !== false
                            ? '已附加 XPR 快照'
                            : '仅对话'
                          : attached
                            ? '将发送所选快照'
                            : '仅对话') +
                    ' · 构建需工作台审批 · 硬件关闭'}
          </p>
        </div>
      </main>
      <div
        ref={rightDockRef}
        className={'right-dock' + (right ? ' open' : ' collapsed')}
        style={dockStyle}
        aria-hidden={!right || undefined}
        inert={!right || undefined}
      >
        <aside
          className="right-side"
          style={{ width: rightWidth }}
          aria-label="右侧栏"
        >
          <div
            className="resize-grip"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整右侧栏宽度"
            aria-valuemin={320}
            aria-valuemax={760}
            aria-valuenow={rightWidth}
            tabIndex={0}
            title="拖动调整宽度，双击恢复默认"
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.preventDefault()
              e.currentTarget.setPointerCapture(e.pointerId)
              setResizing(true)
            }}
            onLostPointerCapture={() => setResizing(false)}
            onDoubleClick={() => setRightWidth(420)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault()
                nudgeWidth(16)
              } else if (e.key === 'ArrowRight') {
                e.preventDefault()
                nudgeWidth(-16)
              } else if (e.key === 'Home') {
                e.preventDefault()
                setRightWidth(320)
              } else if (e.key === 'End') {
                e.preventDefault()
                setRightWidth(widthLimit())
              }
            }}
          >
            <GripVertical />
          </div>
          <div className="side-head">
            <div className="side-title">
              {reference ? <FileCode2 /> : <SectionIcon />}
              <b>{reference ? '引用详情' : shownPanel || '开始'}</b>
            </div>
            <div className="side-head-actions">
              <button
                aria-label="收起侧栏"
                title="收起侧栏"
                onClick={collapseRight}
              >
                <PanelRightClose />
              </button>
            </div>
          </div>
          <div className="side-content">
            {reference ? (
              <div className="details side-details">
                <small>{reference.locator}</small>
                <h3>{reference.title}</h3>
                <pre>{reference.text}</pre>
                {reference.mountId && (
                  <button
                    onClick={() => {
                      setCompare(reference)
                      setExplorer('文件')
                    }}
                  >
                    对比当前源码
                  </button>
                )}
                <small>片段 SHA-256</small>
                <code>{reference.sha}</code>
                <button
                  onClick={async () => {
                    await navigator.clipboard.writeText(reference.text)
                    setCopied(true)
                  }}
                >
                  {copied ? <Check /> : <Copy />}
                  {copied ? '已复制' : '复制片段'}
                </button>
              </div>
            ) : shownPanel ? (
              <Workbench
                key={`${pid}:${sid}:${kind}`}
                pid={pid}
                sid={sid}
                mode={kind}
                seed={answerSeed || draft}
                fromAnswer={!!answerSeed}
                initial={shownPanel}
                onSection={setPanel}
                seedVersion={answerSeedVersion}
                active={right}
                request={request}
                plan={plan}
                update={setPlan}
                createBuild={async () => {
                  const s = await request(
                    'sessions',
                    { projectId: pid, mode: 'build' },
                    false,
                  )
                  setStore(snapshot.parse(await request('bootstrap')))
                  select(s.id, pid, 'build')
                }}
              />
            ) : (
              <StartPage mock={store.mock} onSelect={showSection} />
            )}
          </div>
        </aside>
        <div className="side-rail" role="toolbar" aria-label="工作台分区">
          <button
            aria-label="打开开始页面"
            title="开始"
            aria-pressed={right && !reference && shownPanel === ''}
            className={right && !reference && shownPanel === '' ? 'active' : ''}
            onClick={() => {
              if (right && !reference && shownPanel === '') collapseRight()
              else showSection('')
            }}
          >
            <Compass />
          </button>
          {!store.mock &&
            workbenchSections.map(([sectionName, Icon]) => {
              const selected = right && !reference && shownPanel === sectionName
              return (
                <button
                  key={sectionName}
                  aria-label={'打开' + sectionName + '面板'}
                  title={sectionName}
                  aria-pressed={selected}
                  className={selected ? 'active' : ''}
                  onClick={() => {
                    if (selected) collapseRight()
                    else showSection(sectionName)
                  }}
                >
                  <Icon />
                </button>
              )
            })}
        </div>
      </div>
      {settingsOpen && (
        <SettingsPanel
          request={request}
          mock={store.mock}
          close={() => setSettingsOpen(false)}
          onChanged={() =>
            void refreshStore().catch((e) => setError((e as Error).message))
          }
          theme={theme}
          onThemeChange={setTheme}
          version="1.0.2"
        />
      )}
    </div>
  )
}
async function boot() {
  const root = createRoot(document.getElementById('root')!)
  const grant = location.hash.match(/^#launch=([a-f0-9]{64})$/)?.[1]
  if (grant) history.replaceState(null, '', location.pathname)
  try {
    const r = await fetch(
      '/api/v1/access',
      grant
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-FPE': 'local' },
            body: JSON.stringify({ code: grant }),
          }
        : {},
    )
    if (!r.ok && r.status !== 404) throw Error()
    csrf = r.headers.get('x-fpe-csrf') ?? ''
    root.render(<App />)
  } catch {
    root.render(
      <div className="welcome">
        <h2>需要本机授权</h2>
        <p>请在工作台目录运行 Open-Workbench.ps1，使用新的启动链接。</p>
      </div>,
    )
  }
}
void boot()
