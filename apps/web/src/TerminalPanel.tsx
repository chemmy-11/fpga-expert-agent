import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type React from 'react'
import {
  CircleAlert,
  List,
  LoaderCircle,
  Power,
  RotateCcw,
  Send,
  Square,
  SquareTerminal,
  Terminal,
  Trash2,
} from 'lucide-react'
import './terminal.css'

export type TerminalPanelProps = {
  request: (path: string, body?: unknown, mock?: boolean) => Promise<any>
  mock?: boolean
  active?: boolean
}

type TerminalKind = 'shell' | 'mcp-vivado'
type TerminalEventType = 'input' | 'output' | 'system' | 'state' | 'exit'
type TerminalRunState = 'running' | 'exited' | 'closed'
type TerminalStream = 'stdout' | 'stderr' | 'system'

type TerminalEvent = {
  seq: number
  type: TerminalEventType
  text?: string
  stream?: TerminalStream
  state?: TerminalRunState
  busy?: boolean
  code?: number | null
  at: string
}

type TerminalSnapshot = {
  id: string
  kind: TerminalKind
  title: string
  state: TerminalRunState
  busy: boolean
  cwd: string
  createdAt: string
  updatedAt: string
  seq: number
  events: TerminalEvent[]
}

type PaneSession = {
  id: string
  state: TerminalRunState
  busy: boolean
  exitCode: number | null
}

type ConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting'

const KIND_ORDER: TerminalKind[] = ['shell', 'mcp-vivado']

const TAB_LABEL: Record<TerminalKind, string> = {
  shell: '日常命令',
  'mcp-vivado': 'MCP Vivado',
}

const KIND_LABEL: Record<TerminalKind, string> = {
  shell: 'PowerShell',
  'mcp-vivado': 'MCP Vivado',
}

const DESCRIPTION: Record<TerminalKind, string> = {
  shell: 'PowerShell 日常命令（仅本机，支持 docker、git 等）',
  'mcp-vivado': 'MCP Vivado 工具输出（本机 mcp_ctl.py，不弹出黑窗）',
}

const LOG_LABEL: Record<TerminalKind, string> = {
  shell: '日常终端输出',
  'mcp-vivado': 'MCP Vivado 输出',
}

const INPUT_LABEL: Record<TerminalKind, string> = {
  shell: '日常命令输入',
  'mcp-vivado': 'MCP Vivado 参数输入',
}

const INPUT_PLACEHOLDER: Record<TerminalKind, string> = {
  shell: '输入 PowerShell 命令，例如 docker ps',
  'mcp-vivado': '传给 mcp_ctl.py 的参数，例如 list',
}

const EMPTY_HINT: Record<TerminalKind, string> = {
  shell: '输入 PowerShell 命令开始使用，例如 docker ps。',
  'mcp-vivado': '等待 MCP Vivado 输出；首次连接会自动列出可用工具。',
}

const TERMINAL_EVENT_TYPES: TerminalEventType[] = [
  'input',
  'output',
  'system',
  'state',
  'exit',
]

function errorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error && typeof error === 'object') {
    const candidate = (error as { message?: unknown }).message
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate
    }
  }
  return '请求失败'
}

function normalizeEvent(value: unknown): TerminalEvent | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.seq !== 'number' || !Number.isFinite(raw.seq)) return null
  if (
    typeof raw.type !== 'string' ||
    !(TERMINAL_EVENT_TYPES as string[]).includes(raw.type)
  ) {
    return null
  }
  const event: TerminalEvent = {
    seq: raw.seq,
    type: raw.type as TerminalEventType,
    at: typeof raw.at === 'string' ? raw.at : '',
  }
  if (typeof raw.text === 'string') event.text = raw.text
  if (
    raw.stream === 'stdout' ||
    raw.stream === 'stderr' ||
    raw.stream === 'system'
  ) {
    event.stream = raw.stream
  }
  if (
    raw.state === 'running' ||
    raw.state === 'exited' ||
    raw.state === 'closed'
  ) {
    event.state = raw.state
  }
  if (typeof raw.busy === 'boolean') event.busy = raw.busy
  if (typeof raw.code === 'number' || raw.code === null) {
    event.code = raw.code
  }
  return event
}

function readSnapshot(value: unknown): TerminalSnapshot {
  if (!value || typeof value !== 'object') {
    throw new Error('终端服务返回了无效的会话数据')
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || raw.id === '') {
    throw new Error('终端服务返回的会话缺少标识')
  }
  const state: TerminalRunState =
    raw.state === 'exited' || raw.state === 'closed' ? raw.state : 'running'
  const events: TerminalEvent[] = []
  if (Array.isArray(raw.events)) {
    for (const item of raw.events) {
      const event = normalizeEvent(item)
      if (event) events.push(event)
    }
  }
  return {
    id: raw.id,
    kind: raw.kind === 'mcp-vivado' ? 'mcp-vivado' : 'shell',
    title: typeof raw.title === 'string' ? raw.title : '',
    state,
    busy: Boolean(raw.busy),
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    seq: typeof raw.seq === 'number' && Number.isFinite(raw.seq) ? raw.seq : 0,
    events,
  }
}

function parseTerminalEvent(text: string): TerminalEvent | null {
  if (text === '') return null
  try {
    return normalizeEvent(JSON.parse(text) as unknown)
  } catch {
    return null
  }
}

function parseSseBlock(lines: string[]): TerminalEvent[] {
  if (lines.length === 0) return []
  const whole = parseTerminalEvent(lines.join('\n').trim())
  if (whole) return [whole]
  // The backend may put one JSON event on each data: line instead of
  // splitting a single JSON document across lines. Accept both forms.
  const events: TerminalEvent[] = []
  for (const line of lines) {
    const event = parseTerminalEvent(line.trim())
    if (event) events.push(event)
  }
  return events
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const onAbort = () => {
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function renderTerminalEvent(
  kind: TerminalKind,
  event: TerminalEvent,
): React.JSX.Element | null {
  if (event.type === 'state') return null
  if (event.type === 'input') {
    const rawText = event.text ?? ''
    const command = rawText.startsWith('> ') ? rawText.slice(2) : rawText
    return (
      <div
        key={event.seq}
        className="terminal-event"
        data-type="input"
        data-seq={event.seq}
      >
        <span className="terminal-prompt">
          {kind === 'shell' ? 'PS> ' : '> '}
        </span>
        <span className="terminal-command">{command}</span>
      </div>
    )
  }
  if (event.type === 'output') {
    const stream =
      event.stream === 'stderr' || event.stream === 'system'
        ? event.stream
        : 'stdout'
    return (
      <div
        key={event.seq}
        className="terminal-event"
        data-type="output"
        data-stream={stream}
        data-seq={event.seq}
      >
        {stream === 'stderr' && (
          <span className="terminal-stream-tag">stderr</span>
        )}
        <span className="terminal-output-text">{event.text ?? ''}</span>
      </div>
    )
  }
  if (event.type === 'system') {
    return (
      <div
        key={event.seq}
        className="terminal-event"
        data-type="system"
        data-seq={event.seq}
      >
        {event.text ?? ''}
      </div>
    )
  }
  if (event.type === 'exit') {
    const code = event.code ?? null
    return (
      <div
        key={event.seq}
        className="terminal-event"
        data-type="exit"
        data-seq={event.seq}
        data-exit-code={code === null ? '' : String(code)}
      >
        {`[退出码 ${code === null ? '未知' : code}]`}
      </div>
    )
  }
  return null
}

type TerminalPaneProps = {
  kind: TerminalKind
  request: TerminalPanelProps['request']
  visible: boolean
  selected: boolean
  tabId: string
  panelId: string
}

function TerminalPane({
  kind,
  request,
  visible,
  selected,
  tabId,
  panelId,
}: TerminalPaneProps): React.JSX.Element {
  const [session, setSession] = useState<PaneSession | null>(null)
  const [events, setEvents] = useState<TerminalEvent[]>([])
  const [connection, setConnection] = useState<ConnectionState>('idle')
  const [streamError, setStreamError] = useState<string | null>(null)
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [restarting, setRestarting] = useState(false)
  const [sending, setSending] = useState(false)
  const [interrupting, setInterrupting] = useState(false)
  const [quickListing, setQuickListing] = useState(false)
  const [cleared, setCleared] = useState(false)
  const [streamEpoch, setStreamEpoch] = useState(0)

  const requestRef = useRef(request)
  requestRef.current = request
  const sessionRef = useRef<PaneSession | null>(null)
  const seenRef = useRef<Set<number>>(new Set())
  const lastSeqRef = useRef(0)
  const operationRef = useRef(false)
  const autoStartedRef = useRef(false)
  const unmountedRef = useRef(false)
  const streamRunRef = useRef(0)
  const sendingRef = useRef(false)
  const interruptRef = useRef(false)
  const quickListRef = useRef(false)
  const generationRef = useRef(0)
  const logRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const stickToBottomRef = useRef(true)

  const closeQuietly = useCallback((id: string) => {
    try {
      const pending = requestRef.current(
        'terminals/' + encodeURIComponent(id) + '/close',
        {},
        false,
      )
      void Promise.resolve(pending).catch(() => {})
    } catch {
      // Closing is best effort when the component is going away.
    }
  }, [])

  const detachSession = useCallback(() => {
    sessionRef.current = null
    seenRef.current = new Set()
    lastSeqRef.current = 0
    stickToBottomRef.current = true
    setSession(null)
    setEvents([])
    setCleared(false)
    setConnection('idle')
    setStreamError(null)
    setActionError(null)
    setInput('')
  }, [])

  const applySnapshot = useCallback((snapshot: TerminalSnapshot) => {
    const seen = new Set<number>()
    let lastSeq = snapshot.seq
    let exitCode: number | null = null
    const visibleEvents: TerminalEvent[] = []
    for (const event of [...snapshot.events].sort((a, b) => a.seq - b.seq)) {
      if (seen.has(event.seq)) continue
      seen.add(event.seq)
      if (event.seq > lastSeq) lastSeq = event.seq
      if (event.type === 'state') continue
      if (event.type === 'exit') exitCode = event.code ?? null
      visibleEvents.push(event)
    }
    const next: PaneSession = {
      id: snapshot.id,
      state: snapshot.state,
      busy: snapshot.state === 'running' ? snapshot.busy : false,
      exitCode: snapshot.state === 'exited' ? exitCode : null,
    }
    sessionRef.current = next
    seenRef.current = seen
    lastSeqRef.current = lastSeq
    stickToBottomRef.current = true
    setSession(next)
    setEvents(visibleEvents)
    setCleared(false)
    setFatalError(null)
    setStreamError(null)
    setConnection('connecting')
    setStreamEpoch((value) => value + 1)
  }, [])

  const applyIncoming = useCallback(
    (incoming: TerminalEvent[], expectedId: string) => {
      if (sessionRef.current?.id !== expectedId) return
      const fresh: TerminalEvent[] = []
      for (const event of incoming) {
        const current: PaneSession | null = sessionRef.current
        if (!current || current.id !== expectedId) return
        if (seenRef.current.has(event.seq)) continue
        seenRef.current.add(event.seq)
        if (event.seq > lastSeqRef.current) lastSeqRef.current = event.seq
        if (event.type === 'state') {
          const nextState = event.state ?? current.state
          let nextBusy = current.busy
          if (nextState !== 'running') nextBusy = false
          else if (typeof event.busy === 'boolean') nextBusy = event.busy
          if (nextState !== current.state || nextBusy !== current.busy) {
            const next: PaneSession = {
              ...current,
              state: nextState,
              busy: nextBusy,
            }
            sessionRef.current = next
            setSession(next)
          }
          if (nextState === 'closed') setStreamError(null)
          continue
        }
        if (event.type === 'exit' && current.state === 'exited') {
          // An exit event only reports the command's exit code. The backend
          // also emits exit events when an MCP call finishes while the session
          // stays running; session lifecycle is driven by state events alone.
          const nextCode = event.code ?? null
          if (current.exitCode !== nextCode) {
            const next: PaneSession = { ...current, exitCode: nextCode }
            sessionRef.current = next
            setSession(next)
          }
        }
        fresh.push(event)
      }
      if (fresh.length > 0) {
        fresh.sort((a, b) => a.seq - b.seq)
        setEvents((previous) => [...previous, ...fresh])
        setCleared(false)
      }
    },
    [],
  )

  const startOrRestart = useCallback(async () => {
    if (operationRef.current) return
    operationRef.current = true
    const token = ++generationRef.current
    setRestarting(true)
    setFatalError(null)
    setActionError(null)
    try {
      const previous = sessionRef.current
      if (previous && previous.state !== 'closed') {
        try {
          await requestRef.current(
            'terminals/' + encodeURIComponent(previous.id) + '/close',
            {},
            false,
          )
        } catch (error) {
          if (token === generationRef.current && !unmountedRef.current) {
            setFatalError(
              '重启失败：无法关闭当前终端（' + errorMessage(error) + '）',
            )
          }
          return
        }
        if (token !== generationRef.current || unmountedRef.current) return
      }
      if (token !== generationRef.current || unmountedRef.current) return
      detachSession()
      let snapshot: TerminalSnapshot
      try {
        const raw = await requestRef.current('terminals', { kind }, false)
        snapshot = readSnapshot(raw)
      } catch (error) {
        if (token === generationRef.current && !unmountedRef.current) {
          setFatalError(
            KIND_LABEL[kind] + ' 终端启动失败：' + errorMessage(error),
          )
        }
        return
      }
      if (token !== generationRef.current || unmountedRef.current) {
        // The request completed after the pane went away; do not leak a process.
        closeQuietly(snapshot.id)
        return
      }
      applySnapshot(snapshot)
    } finally {
      if (token === generationRef.current && !unmountedRef.current) {
        operationRef.current = false
        setRestarting(false)
      }
    }
  }, [applySnapshot, closeQuietly, detachSession, kind])

  useEffect(() => {
    if (!visible || autoStartedRef.current) return
    autoStartedRef.current = true
    void startOrRestart()
  }, [startOrRestart, visible])

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      const current = sessionRef.current
      sessionRef.current = null
      if (current && current.state !== 'closed') closeQuietly(current.id)
    }
  }, [closeQuietly])

  const sessionId = session?.id ?? null
  const closed = session?.state === 'closed'

  useEffect(() => {
    if (!sessionId || closed) return
    const run = streamRunRef.current + 1
    streamRunRef.current = run
    const controller = new AbortController()
    let stopped = false
    const isCurrent = () =>
      !stopped &&
      !controller.signal.aborted &&
      streamRunRef.current === run &&
      sessionRef.current?.id === sessionId
    let failures = 0

    const readResponse = async (body: ReadableStream<Uint8Array>) => {
      const reader = body.getReader()
      const decoder = new TextDecoder()
      let textBuffer = ''
      let dataLines: string[] = []

      const applyParsed = (parsed: TerminalEvent[]) => {
        if (parsed.length > 0 && isCurrent()) {
          applyIncoming(parsed, sessionId)
        }
      }
      const dispatchBlock = () => {
        if (dataLines.length === 0) return
        const lines = dataLines
        dataLines = []
        applyParsed(parseSseBlock(lines))
      }
      const handleLine = (line: string) => {
        if (line === '') {
          dispatchBlock()
          return
        }
        if (line.startsWith(':')) return
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        if (field !== 'data') return
        let value = colon === -1 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        dataLines.push(value)
      }
      const feed = (text: string, final: boolean) => {
        textBuffer += text
        let match = /\r\n|\r|\n/.exec(textBuffer)
        while (match) {
          const at = match.index
          if (!final && match[0] === '\r' && at === textBuffer.length - 1) {
            break
          }
          const line = textBuffer.slice(0, at)
          textBuffer = textBuffer.slice(at + match[0].length)
          handleLine(line)
          match = /\r\n|\r|\n/.exec(textBuffer)
        }
        if (final) {
          if (textBuffer.length > 0) {
            handleLine(textBuffer)
            textBuffer = ''
          }
          dispatchBlock()
        }
      }

      try {
        for (;;) {
          const chunk = await reader.read()
          if (!isCurrent()) return
          if (chunk.done) break
          feed(decoder.decode(chunk.value, { stream: true }), false)
        }
        if (!isCurrent()) return
        feed(decoder.decode(), true)
      } finally {
        try {
          reader.releaseLock()
        } catch {
          // The stream is already closed or aborted.
        }
      }
    }

    const connectLoop = async () => {
      while (isCurrent()) {
        if (failures === 0) setConnection('connecting')
        try {
          const response = await fetch(
            '/api/v1/terminals/' +
              encodeURIComponent(sessionId) +
              '/stream?after=' +
              lastSeqRef.current,
            { credentials: 'same-origin', signal: controller.signal },
          )
          if (!isCurrent()) return
          if (!response.ok) {
            failures += 1
            setConnection('reconnecting')
            setStreamError(
              '终端输出连接失败（HTTP ' + response.status + '），正在重连…',
            )
          } else if (!response.body) {
            failures += 1
            setConnection('reconnecting')
            setStreamError('终端输出连接中断，正在重连…')
          } else {
            failures = 0
            setConnection('open')
            setStreamError(null)
            await readResponse(response.body)
            if (!isCurrent()) return
            if (sessionRef.current?.state === 'closed') return
            failures += 1
            setConnection('reconnecting')
            setStreamError('终端输出连接已中断，正在重连…')
          }
        } catch (error) {
          if (!isCurrent()) return
          if (sessionRef.current?.state === 'closed') return
          failures += 1
          setConnection('reconnecting')
          setStreamError(
            '终端输出连接中断（' + errorMessage(error) + '），正在重连…',
          )
        }
        if (!isCurrent()) return
        await waitForRetry(failures <= 1 ? 1000 : 2000, controller.signal)
      }
    }

    void connectLoop()
    return () => {
      stopped = true
      controller.abort()
    }
  }, [applyIncoming, closed, sessionId, streamEpoch])

  useEffect(() => {
    if (!visible || !stickToBottomRef.current) return
    const element = logRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [
    actionError,
    cleared,
    events,
    fatalError,
    restarting,
    session?.state,
    streamError,
    visible,
  ])

  const handleLogScroll = () => {
    const element = logRef.current
    if (!element) return
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight
    stickToBottomRef.current = distance <= 48
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const current = sessionRef.current
    if (
      !current ||
      current.state !== 'running' ||
      current.busy ||
      operationRef.current ||
      sendingRef.current
    ) {
      return
    }
    const text = input
    if (text.trim() === '') return
    sendingRef.current = true
    setSending(true)
    setActionError(null)
    setInput('')
    stickToBottomRef.current = true
    inputRef.current?.focus()
    try {
      await requestRef.current(
        'terminals/' + encodeURIComponent(current.id) + '/input',
        { text },
        false,
      )
    } catch (error) {
      if (!unmountedRef.current && sessionRef.current?.id === current.id) {
        setActionError('发送失败：' + errorMessage(error))
        setInput((previous) => (previous === '' ? text : previous))
        stickToBottomRef.current = true
      }
    } finally {
      sendingRef.current = false
      if (!unmountedRef.current) {
        setSending(false)
        const element = inputRef.current
        if (element && !element.disabled) element.focus()
      }
    }
  }

  const handleInterrupt = async () => {
    const current = sessionRef.current
    if (
      !current ||
      current.state !== 'running' ||
      operationRef.current ||
      interruptRef.current
    ) {
      return
    }
    interruptRef.current = true
    setInterrupting(true)
    setActionError(null)
    try {
      await requestRef.current(
        'terminals/' + encodeURIComponent(current.id) + '/interrupt',
        {},
        false,
      )
    } catch (error) {
      if (!unmountedRef.current && sessionRef.current?.id === current.id) {
        setActionError('中断失败：' + errorMessage(error))
        stickToBottomRef.current = true
      }
    } finally {
      interruptRef.current = false
      if (!unmountedRef.current) setInterrupting(false)
    }
  }

  const handleQuickList = async () => {
    const current = sessionRef.current
    if (
      kind !== 'mcp-vivado' ||
      !current ||
      current.state !== 'running' ||
      current.busy ||
      operationRef.current ||
      quickListRef.current ||
      sendingRef.current
    ) {
      return
    }
    quickListRef.current = true
    setQuickListing(true)
    setActionError(null)
    stickToBottomRef.current = true
    try {
      await requestRef.current(
        'terminals/' + encodeURIComponent(current.id) + '/input',
        { text: 'list' },
        false,
      )
    } catch (error) {
      if (!unmountedRef.current && sessionRef.current?.id === current.id) {
        setActionError('快速列出工具失败：' + errorMessage(error))
      }
    } finally {
      quickListRef.current = false
      if (!unmountedRef.current) setQuickListing(false)
    }
  }

  const clearDisplay = () => {
    setEvents([])
    setActionError(null)
    setCleared(true)
    stickToBottomRef.current = true
  }

  const runState: TerminalRunState | 'idle' = session?.state ?? 'idle'
  const running = runState === 'running'
  const busy = running && Boolean(session?.busy)
  const canOperate = Boolean(session) && running && !busy && !restarting
  const canSubmit = canOperate && !sending && input.trim() !== ''
  const canInterrupt =
    Boolean(session) && running && !restarting && !interrupting
  const canQuickList =
    kind === 'mcp-vivado' && canOperate && !sending && !quickListing
  const ended =
    Boolean(session) && (runState === 'exited' || runState === 'closed')
  const showEnded = ended && !fatalError && !restarting

  let statusKey = 'pending'
  let statusLabel = '待启动'
  if (restarting) {
    statusKey = session ? 'restarting' : 'starting'
    statusLabel = session ? '重启中' : '启动中'
  } else if (!session) {
    if (fatalError) {
      statusKey = 'failed'
      statusLabel = '启动失败'
    }
  } else if (runState === 'closed') {
    statusKey = 'closed'
    statusLabel = '已关闭'
  } else if (runState === 'exited') {
    statusKey = 'ended'
    statusLabel = '已结束'
  } else if (connection === 'connecting' || connection === 'idle') {
    statusKey = 'connecting'
    statusLabel = '连接中'
  } else if (connection === 'reconnecting') {
    statusKey = 'reconnecting'
    statusLabel = '重连中'
  } else if (busy) {
    statusKey = 'busy'
    statusLabel = '执行中'
  } else {
    statusKey = 'running'
    statusLabel = '运行中'
  }

  const endedText =
    runState === 'closed'
      ? '终端会话已关闭，可重新启动终端。'
      : session?.exitCode !== null && session?.exitCode !== undefined
        ? '终端会话已结束（退出码 ' + session.exitCode + '），可重新启动终端。'
        : '终端会话已结束，可重新启动终端。'
  const connectionNote =
    streamError && runState !== 'closed' ? streamError : null
  const starting = restarting && !session

  return (
    <div
      className="terminal-pane"
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={!selected}
      data-kind={kind}
      data-session-id={session?.id ?? ''}
      data-session-state={runState}
      data-busy={busy ? 'true' : 'false'}
      data-connection={connection}
    >
      <div className="terminal-pane-top">
        <div className="terminal-heading">
          <div className="terminal-desc">{DESCRIPTION[kind]}</div>
          <span
            className="terminal-chip"
            data-status={statusKey}
            title="当前终端状态"
          >
            <span className="terminal-chip-dot" aria-hidden="true" />
            {statusLabel}
          </span>
        </div>
        <div className="terminal-toolbar">
          {kind === 'mcp-vivado' && (
            <button
              type="button"
              className="terminal-btn"
              data-action="quick-list"
              onClick={() => void handleQuickList()}
              disabled={!canQuickList}
              title="向当前会话发送只读 list 参数"
            >
              <List aria-hidden="true" />
              <span>快速列出工具</span>
            </button>
          )}
          <button
            type="button"
            className="terminal-btn"
            data-action="restart"
            onClick={() => void startOrRestart()}
            disabled={restarting}
            title="关闭当前会话并新建终端"
          >
            <RotateCcw aria-hidden="true" />
            <span>重启终端</span>
          </button>
          <button
            type="button"
            className="terminal-btn"
            data-action="interrupt"
            onClick={() => void handleInterrupt()}
            disabled={!canInterrupt}
            title="向当前运行中的终端发送中断"
          >
            <Square aria-hidden="true" />
            <span>中断当前命令</span>
          </button>
          <button
            type="button"
            className="terminal-btn"
            data-action="clear"
            onClick={clearDisplay}
            title="仅清空本地显示，不关闭会话"
          >
            <Trash2 aria-hidden="true" />
            <span>清空显示</span>
          </button>
        </div>
      </div>
      <div className="terminal-screen">
        <div
          className="terminal-log"
          role="log"
          aria-label={LOG_LABEL[kind]}
          tabIndex={0}
          ref={logRef}
          onScroll={handleLogScroll}
          data-kind={kind}
        >
          {events.map((event) => renderTerminalEvent(kind, event))}
          {events.length === 0 && !fatalError && (
            <div className="terminal-empty">
              {starting ? (
                <>
                  <LoaderCircle
                    className="terminal-spinner"
                    aria-hidden="true"
                  />
                  <span className="terminal-empty-hint">
                    {'正在启动 ' + KIND_LABEL[kind] + ' 终端…'}
                  </span>
                </>
              ) : cleared && session ? (
                <span className="terminal-empty-hint">
                  显示已清空，新的输出会继续显示。
                </span>
              ) : (
                <span className="terminal-empty-hint">{EMPTY_HINT[kind]}</span>
              )}
            </div>
          )}
          {actionError && (
            <div className="terminal-local-error" role="alert">
              {actionError}
            </div>
          )}
        </div>
        <div className="terminal-dock">
          {fatalError && (
            <div className="terminal-banner terminal-banner-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span className="terminal-banner-text">{fatalError}</span>
              <button
                type="button"
                className="terminal-retry"
                data-action="retry"
                onClick={() => void startOrRestart()}
                disabled={restarting}
              >
                <RotateCcw aria-hidden="true" />
                <span>重新启动终端</span>
              </button>
            </div>
          )}
          {showEnded && (
            <div
              className="terminal-banner terminal-banner-ended"
              role="status"
            >
              <Power aria-hidden="true" />
              <span className="terminal-banner-text">{endedText}</span>
              <button
                type="button"
                className="terminal-retry"
                data-action="retry"
                onClick={() => void startOrRestart()}
                disabled={restarting}
              >
                <RotateCcw aria-hidden="true" />
                <span>重新启动终端</span>
              </button>
            </div>
          )}
          {connectionNote && (
            <div className="terminal-conn" role="status">
              <LoaderCircle className="terminal-spinner" aria-hidden="true" />
              <span>{connectionNote}</span>
            </div>
          )}
          <form
            className="terminal-inputbar"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <span className="terminal-input-prompt" aria-hidden="true">
              {kind === 'shell' ? 'PS>' : '>'}
            </span>
            <input
              ref={inputRef}
              className="terminal-input"
              type="text"
              aria-label={INPUT_LABEL[kind]}
              placeholder={INPUT_PLACEHOLDER[kind]}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              disabled={!canOperate}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="send"
              data-kind={kind}
            />
            <button
              type="submit"
              className="terminal-send"
              data-action="send"
              disabled={!canSubmit}
              title="发送到当前终端"
            >
              <Send aria-hidden="true" />
              <span>发送</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

export function TerminalPanel({
  request,
  mock = false,
  active = true,
}: TerminalPanelProps): React.JSX.Element {
  const [selected, setSelected] = useState<TerminalKind>('shell')
  const rawId = useId()
  const idBase = rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'terminal'
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % KIND_ORDER.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + KIND_ORDER.length) % KIND_ORDER.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = KIND_ORDER.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    setSelected(KIND_ORDER[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  if (mock) {
    return (
      <div
        className="terminal-panel terminal-panel-mock"
        data-selected-kind={selected}
        data-active={active ? 'true' : 'false'}
      >
        <div className="terminal-mock" role="status">
          <Terminal aria-hidden="true" />
          <div className="terminal-mock-title">终端仅在真实本机工作台可用</div>
          <div className="terminal-mock-hint">
            切换到真实本机工作台后，可在此运行 PowerShell 日常命令并查看 MCP
            Vivado 工具输出。
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      className="terminal-panel"
      data-selected-kind={selected}
      data-active={active ? 'true' : 'false'}
    >
      <div className="terminal-tabs" role="tablist" aria-label="终端类型">
        {KIND_ORDER.map((kind, index) => {
          const isSelected = selected === kind
          return (
            <button
              key={kind}
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              type="button"
              role="tab"
              id={'terminal-tab-' + idBase + '-' + kind}
              aria-selected={isSelected}
              aria-controls={'terminal-panel-' + idBase + '-' + kind}
              tabIndex={isSelected ? 0 : -1}
              className="terminal-tab"
              data-kind={kind}
              onClick={() => setSelected(kind)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {kind === 'shell' ? (
                <Terminal aria-hidden="true" />
              ) : (
                <SquareTerminal aria-hidden="true" />
              )}
              <span className="terminal-tab-label">{TAB_LABEL[kind]}</span>
            </button>
          )
        })}
      </div>
      <div className="terminal-panes">
        {KIND_ORDER.map((kind) => (
          <TerminalPane
            key={kind}
            kind={kind}
            request={request}
            tabId={'terminal-tab-' + idBase + '-' + kind}
            panelId={'terminal-panel-' + idBase + '-' + kind}
            selected={selected === kind}
            visible={active && selected === kind}
          />
        ))}
      </div>
    </div>
  )
}
