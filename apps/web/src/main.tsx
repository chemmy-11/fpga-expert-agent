import { createRoot } from 'react-dom/client'
import {
  useState,
  useEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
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
  X,
  ArrowUpRight,
  FlaskConical,
  Check,
  Copy,
  Terminal,
  Settings as SettingsIcon,
  GripVertical,
  Compass,
  BookOpen,
  Sparkles,
  Wrench,
  FileText,
} from 'lucide-react'
import {
  snapshot,
  message,
  sessionModel,
  type Message,
  type Snapshot,
  type Citation,
  type ModelChoice,
  type ReasoningEffort,
  type ToolTrace,
} from '../../../packages/contracts/src/index.ts'
import './style.css'
import './sidebar.css'
import './theme-light.css'
import { Workbench, workbenchSections } from './Workbench.tsx'
import { Explorer } from './Explorer.tsx'
import { Settings as SettingsPanel } from './Settings.tsx'
import { StartPage } from './StartPage.tsx'
import { RegressionPanel } from './Regression.tsx'
import { TerminalPanel } from './TerminalPanel.tsx'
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

const effortLabels: Record<ReasoningEffort, string> = {
  off: '关闭思考',
  low: '低',
  high: '高',
  max: '最高',
}
type ToolDisplay = {
  title: string
  subtitle: string
  icon: typeof Cpu
}
const toolDisplays: Record<string, ToolDisplay> = {
  mcp__expert_kb__amd_doc_search: {
    title: '本地 AMD 文档 RAG',
    subtitle: '官方文档依据 · 本机 127.0.0.1:8080',
    icon: BookOpen,
  },
  mcp__expert_kb__kb_search: {
    title: '工程知识库',
    subtitle: '团队规范与历史资料 · 仅外发允许片段',
    icon: FileText,
  },
  mcp__expert_kb__skill_list: {
    title: '专属技能',
    subtitle: '当前生效技能清单',
    icon: Sparkles,
  },
  mcp__expert_kb__skill_read: {
    title: '专属技能',
    subtitle: '读取本地适配约束与行动手册',
    icon: Sparkles,
  },
  mcp__expert_vivado__parse_xpr: {
    title: 'Vivado MCP · parse_xpr',
    subtitle: '离线只读解析 · 不启动 Vivado',
    icon: Wrench,
  },
  mcp__expert_vivado__xdc_lint: {
    title: 'Vivado MCP · xdc_lint',
    subtitle: 'XDC 静态检查 · 不修改约束',
    icon: Wrench,
  },
  mcp__expert_project__project_get: {
    title: '工程快照',
    subtitle: '读取本轮附加的 XPR 元数据',
    icon: FileCode2,
  },
}
const traceStatusLabels: Record<ToolTrace['status'], string> = {
  approval: '等待授权',
  approved: '已授权',
  running: '执行中',
  error: '执行失败',
  rejected: '已拒绝',
  done: '已完成',
}
function toolDisplay(name: string): ToolDisplay {
  return (
    toolDisplays[name] ?? {
      title: name.replace(/^mcp__/, '').replaceAll('_', ' '),
      subtitle: '受控本机工具',
      icon: Wrench,
    }
  )
}
function toolArgumentText(tool: string, args?: Record<string, unknown>) {
  if (!args || !Object.keys(args).length) return '无参数 · 只读'
  const value = (key: string) =>
    typeof args[key] === 'string'
      ? (args[key] as string)
      : JSON.stringify(args[key])
  if (tool === 'mcp__expert_kb__amd_doc_search')
    return '公开术语  ' + value('term')
  if (tool === 'mcp__expert_kb__kb_search') return '查询  ' + value('query')
  if (tool === 'mcp__expert_kb__skill_read') return '技能  ' + value('name')
  return JSON.stringify(args)
}
function ToolTraceDetail({ trace }: { trace: ToolTrace }) {
  const detail = trace.detail as any
  if (!detail) return null
  if (detail.kind === 'rag' && Array.isArray(detail.cards)) {
    return detail.cards.length ? (
      <div className="tool-trace-detail">
        {detail.cards.slice(0, 2).map((card: any, index: number) => (
          <div className="tool-evidence" key={index}>
            <div className="tool-evidence-meta">
              <span
                className={
                  'tool-chip ' +
                  (card.exact ? 'tool-chip-ok' : 'tool-chip-warn')
                }
              >
                {card.exact ? '2023.1 精确匹配' : '版本待核对'}
              </span>
              <span className="tool-evidence-version">
                {card.label ? card.label + ' · ' : ''}
                {card.versions ?? '版本未知'}
              </span>
            </div>
            {card.title && (
              <div className="tool-evidence-title">{card.title}</div>
            )}
            <p>{card.excerpt}</p>
          </div>
        ))}
      </div>
    ) : null
  }
  if (detail.kind === 'kb' && Array.isArray(detail.hits)) {
    return detail.hits.length ? (
      <div className="tool-trace-detail">
        {detail.hits.slice(0, 2).map((hit: any, index: number) => (
          <div className="tool-evidence" key={index}>
            <div className="tool-evidence-meta">
              <span className="tool-evidence-source">
                {hit.title} · {hit.locator}
              </span>
            </div>
            <p>{hit.excerpt}</p>
          </div>
        ))}
      </div>
    ) : null
  }
  if (detail.kind === 'skill') {
    return (
      <div className="tool-trace-detail">
        <div className="tool-evidence">
          <div className="tool-evidence-meta">
            <span className="tool-chip tool-chip-info">
              {detail.custom ? '本机原创 · 只读' : 'Ross 适配 · 只读'}
            </span>
            <span className="tool-evidence-version">{detail.name}</span>
          </div>
          {detail.excerpt && <p>{detail.excerpt}</p>}
        </div>
      </div>
    )
  }
  if (detail.kind === 'mcp' && detail.output) {
    return (
      <div className="tool-trace-detail">
        <pre className="tool-mcp-output">
          {String(detail.output).slice(0, 900)}
        </pre>
      </div>
    )
  }
  if (detail.kind === 'project' && detail.excerpt) {
    return (
      <div className="tool-trace-detail">
        <div className="tool-evidence">
          <p>{String(detail.excerpt).slice(0, 200)}</p>
        </div>
      </div>
    )
  }
  return null
}
function ToolApprovalCard({
  tool,
  args,
}: {
  tool: string
  args?: Record<string, unknown>
}) {
  const info = toolDisplay(tool)
  const Icon = info.icon
  return (
    <div className="approval-tool">
      <div className="approval-tool-title">
        <span className="tool-trace-icon">
          <Icon size={15} aria-hidden="true" />
        </span>
        <strong>允许本次只读工具调用？</strong>
      </div>
      <div className="approval-tool-meta">
        <span>{info.title}</span>
        <code>{toolArgumentText(tool, args)}</code>
      </div>
      <p>仅授权这一次调用；结果会作为受控数据返回模型，不会写入工程。</p>
    </div>
  )
}
type ModelPick = {
  providerId: string
  model: string
  effort?: ReasoningEffort
}
function choiceId(pick: { providerId: string; model: string } | undefined) {
  return pick ? pick.providerId + '::' + pick.model : ''
}
function initialEffort(
  choice: ModelChoice,
  requested?: ReasoningEffort,
): ReasoningEffort | undefined {
  if (choice.reasoningEfforts.length === 0) return undefined
  if (requested && choice.reasoningEfforts.includes(requested)) return requested
  return (
    choice.defaultReasoningEffort ??
    (choice.reasoningEfforts.includes('high')
      ? 'high'
      : choice.reasoningEfforts[0])
  )
}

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

const START_TAB_ID = 'start'

type StartTab = { id: typeof START_TAB_ID; kind: 'start'; label: string }
type SectionTab = {
  id: string
  kind: 'section'
  section: string
  label: string
  /** Answer text handed to this page only; cleared when the conversation changes. */
  seed?: string
  seedVersion?: number
  /** Job selected by an in-workbench "view job" navigation. */
  jobId?: string
  jobVersion?: number
}
type ReferenceTab = {
  id: string
  kind: 'reference'
  label: string
  citation: Citation
}
type DockTab = StartTab | SectionTab | ReferenceTab

const startTab: StartTab = { id: START_TAB_ID, kind: 'start', label: '开始' }

function sectionTabId(section: string) {
  return 'section:' + section
}
function referenceTabId(citation: Citation) {
  return 'reference:' + citation.id
}
function makeSectionTab(section: string, seed?: string): SectionTab {
  return {
    id: sectionTabId(section),
    kind: 'section',
    section,
    label: section,
    seed,
    seedVersion: seed === undefined ? undefined : 1,
  }
}
function makeReferenceTab(citation: Citation): ReferenceTab {
  return {
    id: referenceTabId(citation),
    kind: 'reference',
    label: '引用详情',
    citation,
  }
}
function tabDomId(id: string, part: 'tab' | 'panel') {
  return `${part}-${encodeURIComponent(id)}`
}
function tabIcon(tab: DockTab) {
  if (tab.kind === 'start') return Compass
  if (tab.kind === 'reference') return FileCode2
  return (
    workbenchSections.find(
      ([sectionName]) => sectionName === tab.section,
    )?.[1] ?? Compass
  )
}

function ReferenceDetails({
  reference,
  onCompare,
}: {
  reference: Citation
  onCompare: (reference: Citation) => void
}) {
  const [copiedKey, setCopiedKey] = useState('')
  const contentKey = [
    reference.id,
    reference.sha,
    reference.locator,
    reference.title,
    reference.text.length,
    reference.text.slice(0, 64),
  ].join(':')
  const copied = copiedKey === contentKey
  return (
    <div className="details side-details">
      <small>{reference.locator}</small>
      <h3>{reference.title}</h3>
      <pre>{reference.text}</pre>
      {reference.mountId && (
        <button onClick={() => onCompare(reference)}>对比当前源码</button>
      )}
      <small>片段 SHA-256</small>
      <code>{reference.sha}</code>
      <button
        onClick={async () => {
          await navigator.clipboard.writeText(reference.text)
          setCopiedKey(contentKey)
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? '已复制' : '复制片段'}
      </button>
    </div>
  )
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
  const [tabs, setTabs] = useState<DockTab[]>(() => [startTab])
  const [activeTabId, setActiveTabId] = useState(START_TAB_ID)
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
  const [modelPick, setModelPick] = useState<ModelPick | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [online, setOnline] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const leftNavRef = useRef<HTMLElement>(null)
  const leftOpenRef = useRef<HTMLButtonElement>(null)
  const rightDockRef = useRef<HTMLDivElement>(null)
  const rightOpenRef = useRef<HTMLButtonElement>(null)
  const activeTabRef = useRef<HTMLButtonElement>(null)
  const current = store.sessions.find((s) => s.id === sid)
  const pid = current?.projectId ?? project
  const kind = current?.mode ?? mode
  const drafts = useRef(new Map<string, string>())
  const draftKey = sid || pid + kind
  const options = store.projects.find((p) => p.id === pid)
  const choices = store.modelSelections ?? []
  const choicesSignature = choices
    .map((choice) => choice.id + ':' + choice.ready)
    .join('|')
  const activeChoice = choices.find(
    (choice) =>
      choice.providerId === modelPick?.providerId &&
      choice.model === modelPick?.model,
  )
  const activeEffort = activeChoice
    ? initialEffort(activeChoice, modelPick?.effort)
    : undefined
  const [preview, setPreview] = useState<Omit<Citation, 'id'>>()
  const [estimate, setEstimate] = useState('')
  const [plan, setPlan] = useState<ContextPlan>(emptyPlan)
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
  function widthLimit() {
    return Math.min(
      760,
      Math.max(320, window.innerWidth - (left ? 244 : 0) - 320),
    )
  }
  function nudgeWidth(delta: number) {
    setRightWidth((width) =>
      Math.round(Math.min(widthLimit(), Math.max(320, width + delta))),
    )
  }
  function activateStart() {
    setActiveTabId(START_TAB_ID)
    setRight(true)
    if (innerWidth < 960) setLeft(false)
  }
  function showSection(section: string, jobId?: string) {
    if (store.mock || !section) {
      activateStart()
      return
    }
    const id = sectionTabId(section)
    setTabs((previous) => {
      const existing = previous.find((tab) => tab.id === id)
      if (!existing) {
        const next = makeSectionTab(section)
        if (jobId) {
          next.jobId = jobId
          next.jobVersion = 1
        }
        return [...previous, next]
      }
      if (!jobId) return previous
      return previous.map((tab) =>
        tab.id === id && tab.kind === 'section'
          ? { ...tab, jobId, jobVersion: (tab.jobVersion ?? 0) + 1 }
          : tab,
      )
    })
    setActiveTabId(id)
    setRight(true)
    if (innerWidth < 960) setLeft(false)
  }
  function openReferenceTab(citation: Citation) {
    const id = referenceTabId(citation)
    setTabs((previous) => {
      const existing = previous.find((tab) => tab.id === id)
      if (!existing) return [...previous, makeReferenceTab(citation)]
      return previous.map((tab) =>
        tab.id === id && tab.kind === 'reference' ? { ...tab, citation } : tab,
      )
    })
    setActiveTabId(id)
    setRight(true)
  }
  function openDraft(text: string, section: string) {
    if (store.mock) {
      activateStart()
      return
    }
    const id = sectionTabId(section)
    setTabs((previous) => {
      if (previous.some((tab) => tab.id === id))
        return previous.map((tab) =>
          tab.id === id && tab.kind === 'section'
            ? { ...tab, seed: text, seedVersion: (tab.seedVersion ?? 0) + 1 }
            : tab,
        )
      return [...previous, makeSectionTab(section, text)]
    })
    setActiveTabId(id)
    setRight(true)
    if (innerWidth < 960) setLeft(false)
  }
  function focusTab(id: string) {
    document.getElementById(tabDomId(id, 'tab'))?.focus()
  }
  function closeTab(id: string) {
    const index = tabs.findIndex((tab) => tab.id === id)
    if (index < 0 || tabs[index].kind === 'start') return
    const nextTabs = tabs.filter((tab) => tab.id !== id)
    let nextActive = activeTabId
    if (activeTabId === id) {
      // Prefer the tab on the right; fall back to the left, then to 开始.
      nextActive =
        nextTabs[index]?.id ?? nextTabs[index - 1]?.id ?? START_TAB_ID
      setActiveTabId(nextActive)
    }
    setTabs(nextTabs)
    focusTab(nextActive)
  }
  function onTabKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let next = -1
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft')
      next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    else return
    event.preventDefault()
    const target = tabs[next]
    if (!target) return
    setActiveTabId(target.id)
    focusTab(target.id)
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
    const switching = id !== sid || p !== pid || m !== kind
    if (sid !== id) setMessages([])
    setProject(p)
    setMode(m)
    setSid(id)
    location.hash = id
    if (switching)
      setTabs((previous) =>
        previous.map((tab) =>
          tab.kind === 'section'
            ? {
                ...tab,
                seed: undefined,
                seedVersion: 0,
                jobId: undefined,
                jobVersion: undefined,
              }
            : tab,
        ),
      )
    if (innerWidth < 1280) setRight(false)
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
    if (!right) return
    activeTabRef.current?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    })
  }, [activeTabId, tabs.length, right])
  useEffect(() => {
    applyTheme(theme)
    saveTheme(theme)
    return watchSystemTheme(theme, () => applyTheme('system'))
  }, [theme])
  useEffect(() => {
    if (!resizing) return
    const move = (event: PointerEvent) => {
      const width = window.innerWidth - event.clientX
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
    if (store.mock || store.model === 'offline') return
    if (choices.length === 0) {
      setModelPick(undefined)
      return
    }
    const fallbackChoice =
      choices.find(
        (choice) =>
          choice.providerId === store.providerId &&
          choice.model === store.model,
      ) ??
      choices.find((choice) => choice.ready) ??
      choices[0]
    const fallback = (): ModelPick => ({
      providerId: fallbackChoice.providerId,
      model: fallbackChoice.model,
      effort: initialEffort(fallbackChoice),
    })
    if (!sid) {
      setModelPick(fallback())
      return
    }
    let stale = false
    request('sessions/' + encodeURIComponent(sid) + '/model', undefined, false)
      .then((raw) => {
        if (stale) return
        const data = sessionModel.parse(raw)
        const choice = choices.find(
          (item) =>
            item.providerId === data.providerId && item.model === data.model,
        )
        if (!choice) {
          setModelPick(fallback())
          return
        }
        setModelPick({
          providerId: choice.providerId,
          model: choice.model,
          effort: initialEffort(choice, data.reasoningEffort),
        })
      })
      .catch(() => {
        if (!stale) setModelPick(fallback())
      })
    return () => {
      stale = true
    }
  }, [
    sid,
    store.mock,
    store.model === 'offline' ? 'offline' : '',
    store.providerId,
    store.model,
    choicesSignature,
  ])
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
    if (store.modelReady === false || (!store.mock && !activeChoice)) {
      setSettingsOpen(true)
      setError('请先在设置中选择可用的模型供应商')
      return
    }
    if (!store.mock && activeChoice && !activeChoice.ready) {
      setSettingsOpen(true)
      setError(
        '当前模型未配置密钥，请设置环境变量 DEEPSEEK_API_KEY 或在设置中选择其他模型',
      )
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
        {
          text,
          context: store.mock ? undefined : plan,
          ...(!store.mock && activeChoice
            ? {
                providerId: activeChoice.providerId,
                model: activeChoice.model,
                ...(activeEffort !== undefined &&
                activeChoice.reasoningEfforts.includes(activeEffort)
                  ? { reasoningEffort: activeEffort }
                  : {}),
              }
            : {}),
        },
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
  const welcomeLine =
    kind === 'build'
      ? '把每一步改动，写成可复核的证据。'
      : '把工程里的疑问，聊成可验证的答案。'
  const modelLabel = store.mock
    ? 'Mock'
    : store.model === 'offline'
      ? '仅本机工程'
      : activeChoice
        ? activeChoice.label
        : store.modelReady === false
          ? '未配置模型'
          : (store.provider ?? 'DeepSeek 官方')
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
              <p className="welcome-line" data-mode={kind}>
                {welcomeLine}
              </p>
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
                  {m.tools && m.tools.length > 0 && (
                    <div className="tool-traces" aria-label="专家工具调用轨迹">
                      {m.tools.map((trace) => {
                        const info = toolDisplay(trace.tool)
                        const Icon = info.icon
                        return (
                          <div
                            key={trace.id}
                            className={'tool-trace tool-trace-' + trace.status}
                            data-tool={trace.tool}
                            data-status={trace.status}
                          >
                            <div className="tool-trace-head">
                              <span className="tool-trace-icon">
                                <Icon size={15} aria-hidden="true" />
                              </span>
                              <div className="tool-trace-title">
                                <strong>{info.title}</strong>
                                <span>{info.subtitle}</span>
                              </div>
                              <span className="tool-trace-state">
                                {traceStatusLabels[trace.status]}
                              </span>
                            </div>
                            <div className="tool-trace-args">
                              {toolArgumentText(trace.tool, trace.args)}
                            </div>
                            {trace.summary && (
                              <div className="tool-trace-summary">
                                {trace.status === 'running' && (
                                  <span
                                    className="tool-trace-spinner"
                                    aria-hidden="true"
                                  />
                                )}
                                {trace.summary}
                              </div>
                            )}
                            <ToolTraceDetail trace={trace} />
                          </div>
                        )
                      })}
                    </div>
                  )}
                  <div>
                    {m.text.split(/(\[REF:[^\]\n]+\])/g).map((s, j) => {
                      const r = m.refs?.find((f) => '[REF:' + f.id + ']' === s)
                      return r ? (
                        <button
                          key={j}
                          className="inline-ref"
                          onClick={() => {
                            openReferenceTab(r)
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
                          openReferenceTab(f)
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
                        if (m.ref) openReferenceTab(m.ref)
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
                <ToolApprovalCard tool={r.tool} args={r.toolArgs} />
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
                    openReferenceTab({ ...preview, id: 'preview' })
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
              {store.mock || store.model === 'offline' ? (
                <span title={modelLabel}>{modelLabel}</span>
              ) : (
                <div className="model-controls">
                  <label className="model-pick model-pick--model">
                    <span className="model-caption">模型</span>
                    <select
                      className="model-select"
                      aria-label="选择模型"
                      title="选择本会话使用的模型"
                      value={choiceId(activeChoice)}
                      disabled={!activeChoice || busy || running}
                      onChange={(event) => {
                        const choice = choices.find(
                          (item) => item.id === event.target.value,
                        )
                        if (!choice) return
                        setModelPick({
                          providerId: choice.providerId,
                          model: choice.model,
                          effort: initialEffort(choice),
                        })
                      }}
                    >
                      {!choices.length && <option value="">未配置模型</option>}
                      {choices.map((choice) => (
                        <option
                          key={choice.id}
                          value={choice.id}
                          disabled={!choice.ready}
                        >
                          {choice.label}
                          {choice.ready ? '' : '（未配置密钥）'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="model-pick model-pick--effort">
                    <span className="model-caption">思考</span>
                    <select
                      className="model-select"
                      aria-label="思考深度"
                      title={
                        activeChoice?.reasoningEfforts.length
                          ? '调整本会话的思考深度'
                          : '当前模型使用自身默认思考参数'
                      }
                      value={activeEffort ?? ''}
                      disabled={
                        !activeChoice?.reasoningEfforts.length ||
                        busy ||
                        running
                      }
                      onChange={(event) => {
                        if (!activeChoice) return
                        const effort = event.target.value as ReasoningEffort
                        if (!activeChoice.reasoningEfforts.includes(effort))
                          return
                        setModelPick({
                          providerId: activeChoice.providerId,
                          model: activeChoice.model,
                          effort,
                        })
                      }}
                    >
                      {activeChoice?.reasoningEfforts.length ? (
                        activeChoice.reasoningEfforts.map((effort) => (
                          <option key={effort} value={effort}>
                            {effortLabels[effort]}
                          </option>
                        ))
                      ) : (
                        <option value="">默认</option>
                      )}
                    </select>
                  </label>
                </div>
              )}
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
                  : (activeChoice
                      ? activeChoice.providerName +
                        (activeChoice.reasoningEfforts.length && activeEffort
                          ? ' · 思考：' + effortLabels[activeEffort]
                          : '')
                      : (store.provider ?? 'DeepSeek 官方')) +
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
            onDoubleClick={() => setRightWidth(Math.min(420, widthLimit()))}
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
          <div className="dock-top">
            <div
              className="dock-tab-list"
              role="tablist"
              aria-label="工作台页面"
            >
              {tabs.map((tab, index) => {
                const selected = activeTabId === tab.id
                const TabIcon = tabIcon(tab)
                return (
                  <div
                    key={tab.id}
                    className={'dock-tab-item' + (selected ? ' active' : '')}
                    role="presentation"
                    data-kind={tab.kind}
                  >
                    <button
                      ref={selected ? activeTabRef : undefined}
                      type="button"
                      role="tab"
                      id={tabDomId(tab.id, 'tab')}
                      aria-selected={selected}
                      aria-controls={tabDomId(tab.id, 'panel')}
                      tabIndex={selected ? 0 : -1}
                      className="dock-tab"
                      data-tab-id={tab.id}
                      title={
                        tab.kind === 'reference'
                          ? `${tab.citation.title} · ${tab.citation.locator}`
                          : tab.label
                      }
                      onClick={() => setActiveTabId(tab.id)}
                      onKeyDown={(event) => onTabKeyDown(event, index)}
                    >
                      <TabIcon aria-hidden="true" />
                      <span className="dock-tab-label">{tab.label}</span>
                    </button>
                    {tab.kind !== 'start' && (
                      <button
                        type="button"
                        className="dock-tab-close"
                        aria-label={`关闭${tab.label}页面`}
                        title={`关闭${tab.label}页面`}
                        onClick={(event) => {
                          event.stopPropagation()
                          closeTab(tab.id)
                        }}
                      >
                        <X aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            <button
              type="button"
              className="dock-tab-add"
              aria-label="打开开始页面"
              title="开始页面"
              onClick={activateStart}
            >
              <Plus aria-hidden="true" />
            </button>
            <div className="dock-top-actions">
              <button
                type="button"
                className="dock-collapse"
                aria-label="收起侧栏"
                title="收起侧栏"
                onClick={collapseRight}
              >
                <PanelRightClose aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="side-content">
            {tabs.map((tab) => {
              const selected = activeTabId === tab.id
              return (
                <div
                  key={tab.id}
                  id={tabDomId(tab.id, 'panel')}
                  className="side-page"
                  role="tabpanel"
                  aria-labelledby={tabDomId(tab.id, 'tab')}
                  data-tab-id={tab.id}
                  hidden={!selected}
                >
                  {tab.kind === 'start' ? (
                    <StartPage mock={store.mock} onSelect={showSection} />
                  ) : tab.kind === 'reference' ? (
                    <ReferenceDetails
                      reference={tab.citation}
                      onCompare={(reference) => {
                        setCompare(reference)
                        setExplorer('文件')
                      }}
                    />
                  ) : tab.section === '终端' ? (
                    <TerminalPanel
                      request={request}
                      mock={store.mock}
                      active={right && selected}
                    />
                  ) : tab.section === '回归' ? (
                    <RegressionPanel
                      pid={pid}
                      request={request}
                      active={right && selected}
                    />
                  ) : (
                    <Workbench
                      key={`${tab.id}:${pid}:${sid}:${kind}`}
                      pid={pid}
                      sid={sid}
                      mode={kind}
                      seed={tab.seed ?? draft}
                      fromAnswer={tab.seed !== undefined}
                      initial={tab.section}
                      initialJobId={tab.jobId}
                      jobVersion={tab.jobVersion}
                      onSection={showSection}
                      seedVersion={tab.seedVersion ?? 0}
                      active={right && selected}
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
                  )}
                </div>
              )
            })}
          </div>
        </aside>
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
          version="1.1.1"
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
