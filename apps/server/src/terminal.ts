import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

export type TerminalKind = 'shell' | 'mcp-vivado'
export type TerminalEventType = 'input' | 'output' | 'system' | 'state' | 'exit'

export type TerminalEvent = {
  seq: number
  type: TerminalEventType
  text?: string
  stream?: 'stdout' | 'stderr' | 'system'
  state?: 'running' | 'exited' | 'closed'
  busy?: boolean
  code?: number | null
  at: string
}

export type TerminalSnapshot = {
  id: string
  kind: TerminalKind
  title: string
  state: 'running' | 'exited' | 'closed'
  busy: boolean
  cwd: string
  createdAt: string
  updatedAt: string
  seq: number
  events: TerminalEvent[]
}

export type TerminalSummary = Omit<TerminalSnapshot, 'events'>

export type TerminalManager = {
  list(): TerminalSummary[]
  create(kind: TerminalKind): TerminalSnapshot
  snapshot(id: string, after?: number): TerminalSnapshot
  input(id: string, text: string): { id: string; seq: number; accepted: true }
  interrupt(id: string): { id: string }
  close(id: string): { id: string; closed: true }
  subscribe(
    id: string,
    after: number,
    listener: (event: TerminalEvent) => void,
  ): () => void
  closeAll(): void
}

type Options = { env?: NodeJS.ProcessEnv; cwd?: string; now?: () => string }
type TerminalState = TerminalSnapshot['state']
type HttpError = Error & { statusCode: number }
type ShellMode = 'powershell' | 'cmd'
type ShellChoice = { command: string; label: string; mode: ShellMode }
type Proc = {
  token: number
  child: ChildProcess
  out: StringDecoder
  err: StringDecoder
  mode: ShellMode
}
type McpConfig = {
  python: string
  ctl: string
  cwd: string
  missing: string[]
  available: boolean
}
type McpRun = {
  token: number
  child: ChildProcess
  out: StringDecoder
  err: StringDecoder
  finalized: boolean
}
type Subscription = { deliver: (event: TerminalEvent) => void; end: () => void }
type Session = {
  id: string
  kind: TerminalKind
  title: string
  state: TerminalState
  busy: boolean
  cwd: string
  createdAt: string
  updatedAt: string
  seq: number
  events: TerminalEvent[]
  bytes: number
  token: number
  listeners: Set<Subscription>
  proc: Proc | null
  run: McpRun | null
  mcpIssue: string | null
  mcpConfig: McpConfig | null
}

const MAX_EVENTS = 2000
const MAX_BUFFER_BYTES = 2 * 1024 * 1024
const EVENT_OVERHEAD_BYTES = 256
const IS_WINDOWS = process.platform === 'win32'
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
)
const DEFAULT_MCP_PY = 'D:\\vivado-mcp\\venv\\Scripts\\python.exe'
const DEFAULT_MCP_CTL = 'D:\\vivado-mcp\\mcp_ctl.py'
const MCP_CWD_CANDIDATES = ['D:\\FPGA', 'D:\\vivado-mcp']
const MCP_BUSY_MESSAGE = 'MCP 终端正在运行，请稍候'

function httpError(message: string, statusCode: number): HttpError {
  return Object.assign(new Error(message), { statusCode })
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function envGet(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name]
  const lower = name.toLowerCase()
  const key = Object.keys(env).find((k) => k.toLowerCase() === lower)
  return key ? env[key] : undefined
}

function envSet(
  base: NodeJS.ProcessEnv,
  values: Record<string, string>,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...base }
  for (const [name, value] of Object.entries(values)) {
    const lower = name.toLowerCase()
    for (const key of Object.keys(out))
      if (key.toLowerCase() === lower && key !== name) delete out[key]
    out[name] = value
  }
  return out
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function comparablePath(path: string): string {
  const cleaned = path
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .replace(/[\\/]+$/, '')
  return IS_WINDOWS ? cleaned.toLowerCase() : cleaned
}

function findExecutable(
  env: NodeJS.ProcessEnv,
  names: string[],
): string | null {
  const pathValue = envGet(env, 'PATH') ?? ''
  for (const entry of pathValue.split(delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function portableNodeDirs(): string[] {
  const tools = join(REPO_ROOT, '.tools')
  const preferred = join(tools, 'node-v24.24.0-win-x64')
  const found: string[] = []
  if (existsSync(join(preferred, 'node.exe'))) found.push(preferred)
  try {
    for (const name of readdirSync(tools).sort()) {
      if (!name.startsWith('node-')) continue
      const dir = join(tools, name)
      if (dir === preferred) continue
      if (existsSync(join(dir, 'node.exe'))) found.push(dir)
    }
  } catch {
    // 便携 Node 目录不存在时忽略，不影响终端使用系统 Node。
  }
  return found
}

function shellEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const extra: string[] = []
  const localAppData = envGet(base, 'LOCALAPPDATA')
  if (localAppData)
    extra.push(
      join(localAppData, 'Programs', 'DockerDesktop', 'resources', 'bin'),
    )
  const programFiles = envGet(base, 'ProgramFiles')
  if (programFiles)
    extra.push(join(programFiles, 'Docker', 'Docker', 'resources', 'bin'))
  extra.push(...portableNodeDirs())

  const currentPath = envGet(base, 'PATH') ?? ''
  const seen = new Set(
    currentPath.split(delimiter).filter(Boolean).map(comparablePath),
  )
  const prepend: string[] = []
  for (const dir of extra) {
    if (!existsSync(dir)) continue
    const key = comparablePath(dir)
    if (seen.has(key)) continue
    seen.add(key)
    prepend.push(dir)
  }

  let out = envSet(base, { NO_COLOR: '1' })
  if (prepend.length > 0) {
    const pathKey =
      Object.keys(out).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    for (const key of Object.keys(out))
      if (key.toLowerCase() === 'path') delete out[key]
    out = {
      ...out,
      [pathKey]: [...prepend, currentPath].filter(Boolean).join(delimiter),
    }
  }
  return out
}

function resolveShell(env: NodeJS.ProcessEnv): ShellChoice {
  if (IS_WINDOWS) {
    const programFiles =
      envGet(env, 'ProgramFiles') ?? envGet(env, 'ProgramW6432')
    const localAppData = envGet(env, 'LOCALAPPDATA')
    const pwshCandidates = [
      findExecutable(env, ['pwsh.exe', 'pwsh']),
      programFiles
        ? join(programFiles, 'PowerShell', '7', 'pwsh.exe')
        : undefined,
      programFiles
        ? join(programFiles, 'PowerShell', '7-preview', 'pwsh.exe')
        : undefined,
      localAppData
        ? join(localAppData, 'Microsoft', 'WindowsApps', 'pwsh.exe')
        : undefined,
    ]
    for (const candidate of pwshCandidates)
      if (candidate && existsSync(candidate))
        return { command: candidate, label: 'PowerShell 7', mode: 'powershell' }

    const systemRoot =
      envGet(env, 'SystemRoot') ?? envGet(env, 'windir') ?? 'C:\\Windows'
    const winPsCandidates = [
      join(
        systemRoot,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      ),
      findExecutable(env, ['powershell.exe', 'powershell']),
    ]
    for (const candidate of winPsCandidates)
      if (candidate && existsSync(candidate))
        return {
          command: candidate,
          label: 'Windows PowerShell',
          mode: 'powershell',
        }

    const comSpec = nonEmpty(envGet(env, 'ComSpec'))
    const cmdCandidates = [
      comSpec,
      join(systemRoot, 'System32', 'cmd.exe'),
      findExecutable(env, ['cmd.exe', 'cmd']),
    ]
    for (const candidate of cmdCandidates)
      if (candidate && existsSync(candidate))
        return { command: candidate, label: '命令提示符', mode: 'cmd' }
    return { command: 'cmd.exe', label: '命令提示符', mode: 'cmd' }
  }

  const candidates: Array<[string, string, ShellMode]> = [
    ['pwsh', 'PowerShell 7', 'powershell'],
    ['powershell', 'PowerShell', 'powershell'],
    ['bash', 'Bash', 'cmd'],
    ['sh', 'sh', 'cmd'],
  ]
  for (const [name, label, mode] of candidates) {
    const found = findExecutable(env, [name])
    if (found) return { command: found, label, mode }
  }
  return { command: 'sh', label: 'sh', mode: 'cmd' }
}

function resolveMcp(
  env: NodeJS.ProcessEnv,
  fallbackCwd: string | undefined,
): McpConfig {
  const normalize = (value: string): string => {
    if (isAbsolute(value)) return value
    if (/[\\/]/.test(value)) return resolve(value)
    return value
  }
  const python = normalize(
    nonEmpty(envGet(env, 'FPE_VIVADO_MCP_PY')) ?? DEFAULT_MCP_PY,
  )
  const ctl = normalize(
    nonEmpty(envGet(env, 'FPE_VIVADO_MCP_CTL')) ?? DEFAULT_MCP_CTL,
  )
  const missing: string[] = []
  if (isAbsolute(python) && !existsSync(python)) missing.push(python)
  if (isAbsolute(ctl) && !existsSync(ctl)) missing.push(ctl)

  let cwd: string | undefined
  const envCwd = nonEmpty(envGet(env, 'FPE_VIVADO_MCP_CWD'))
  if (envCwd && existsSync(envCwd)) cwd = resolve(envCwd)
  if (!cwd) {
    for (const candidate of MCP_CWD_CANDIDATES) {
      if (existsSync(candidate)) {
        cwd = candidate
        break
      }
    }
  }
  if (!cwd && fallbackCwd && existsSync(fallbackCwd)) cwd = resolve(fallbackCwd)
  if (!cwd) cwd = process.cwd()
  return { python, ctl, cwd, missing, available: missing.length === 0 }
}

// Windows PowerShell 5.1 的 -Command - 会按控制台输入代码页解码 stdin（中文系统为
// GBK），直接送入 UTF-8 中文会乱码；这里把 REPL 用 -EncodedCommand 启动，再把每条
// 用户命令按 UTF-8 → Base64 的行协议送入，由脚本自行解码后执行。这样中文/emoji、
// 多行块、cwd/变量/函数状态都正常，同时 stdout/stderr 强制 UTF-8 并且不依赖 pwsh 7。
function powershellReplScript(): string {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '$OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    "if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }",
    '$__fpeHandler = {',
    '  if ($_ -is [System.Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.ToString()) }',
    "  elseif ($_ -is [System.Management.Automation.WarningRecord]) { [Console]::Error.WriteLine('WARNING: ' + $_.Message) }",
    "  elseif ($_ -is [System.Management.Automation.VerboseRecord]) { [Console]::Error.WriteLine('VERBOSE: ' + $_.Message) }",
    "  elseif ($_ -is [System.Management.Automation.DebugRecord]) { [Console]::Error.WriteLine('DEBUG: ' + $_.Message) }",
    '  elseif ($_ -is [System.Management.Automation.InformationRecord]) { [Console]::Out.WriteLine($_.MessageData) }',
    '  else { $_ }',
    '}',
    'while ($true) {',
    '  $__fpeLine = [Console]::In.ReadLine()',
    '  if ($null -eq $__fpeLine) { break }',
    '  if ($__fpeLine.Length -eq 0) { continue }',
    "  try { $__fpeCode = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($__fpeLine)) } catch { [Console]::Error.WriteLine('终端输入解码失败'); continue }",
    '  try {',
    '    if ($PSVersionTable.PSVersion.Major -lt 6) {',
    '      . ([scriptblock]::Create($__fpeCode)) 3>&1 4>&1 5>&1 6>&1 2>&1 | ForEach-Object -Process $__fpeHandler',
    '    } else {',
    '      . ([scriptblock]::Create($__fpeCode)) 3>&1 4>&1 5>&1 6>&1 | ForEach-Object -Process $__fpeHandler',
    '    }',
    '  } catch { [Console]::Error.WriteLine(($_ | Out-String).TrimEnd()) }',
    '}',
  ].join('\n')
}

function powershellArgs(): string[] {
  const encoded = Buffer.from(powershellReplScript(), 'utf16le').toString(
    'base64',
  )
  const args = ['-NoLogo', '-NoProfile', '-NoExit']
  if (IS_WINDOWS) args.push('-ExecutionPolicy', 'Bypass')
  args.push('-EncodedCommand', encoded)
  return args
}

function rawShellArgs(choice: ShellChoice): string[] {
  if (IS_WINDOWS && choice.mode === 'cmd') {
    return ['/Q', '/D', '/K', 'chcp 65001>nul']
  }
  return []
}

// 支持单/双引号包裹含空格的参数；Windows 路径里的反斜杠按字面保留（不做转义）。
function splitArgs(line: string): string[] {
  const args: string[] = []
  let current = ''
  let hasToken = false
  let quote: '"' | "'" | null = null
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current)
        current = ''
        hasToken = false
      }
    } else {
      current += ch
      hasToken = true
    }
  }
  if (quote) throw httpError('参数引号未闭合', 400)
  if (hasToken) args.push(current)
  return args
}

function eventBytes(event: TerminalEvent): number {
  return (
    EVENT_OVERHEAD_BYTES +
    (typeof event.text === 'string' ? Buffer.byteLength(event.text, 'utf8') : 0)
  )
}

function isClosed(session: Session): boolean {
  return session.state === 'closed'
}

export function createTerminalManager(options?: Options): TerminalManager {
  const environment: NodeJS.ProcessEnv = { ...(options?.env ?? process.env) }
  const clock = options?.now ?? (() => new Date().toISOString())
  const baseShellCwd = options?.cwd ? resolve(options.cwd) : process.cwd()
  const sessions = new Map<string, Session>()

  function emit(
    session: Session,
    fields: Omit<TerminalEvent, 'seq' | 'at'>,
  ): TerminalEvent {
    const event: TerminalEvent = { seq: ++session.seq, ...fields, at: clock() }
    session.updatedAt = event.at
    session.events.push(event)
    session.bytes += eventBytes(event)
    while (
      session.events.length > MAX_EVENTS ||
      (session.bytes > MAX_BUFFER_BYTES && session.events.length > 1)
    ) {
      const dropped = session.events.shift()
      if (!dropped) break
      session.bytes -= eventBytes(dropped)
      if (session.bytes < 0) session.bytes = 0
    }
    for (const sub of [...session.listeners]) sub.deliver(event)
    return event
  }

  function summaryOf(session: Session): TerminalSummary {
    return {
      id: session.id,
      kind: session.kind,
      title: session.title,
      state: session.state,
      busy: session.busy,
      cwd: session.cwd,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      seq: session.seq,
    }
  }

  function snapshotOf(session: Session, after = 0): TerminalSnapshot {
    const cursor = Number.isFinite(after) ? after : 0
    return {
      ...summaryOf(session),
      events: session.events
        .filter((event) => event.seq > cursor)
        .map((event) => ({ ...event })),
    }
  }

  function requireSession(id: string): Session {
    const session = sessions.get(id)
    if (!session) throw httpError('终端会话不存在或已关闭', 404)
    return session
  }

  function taskkillBinary(): string {
    const root =
      envGet(environment, 'SystemRoot') ??
      envGet(environment, 'windir') ??
      process.env.SystemRoot ??
      'C:\\Windows'
    const full = join(root, 'System32', 'taskkill.exe')
    return existsSync(full) ? full : 'taskkill.exe'
  }

  function killTree(child: ChildProcess | null | undefined): void {
    if (!child) return
    const pid = child.pid
    if (!pid) {
      try {
        child.kill()
      } catch {
        // 进程尚未真正创建，无需处理。
      }
      return
    }
    try {
      if (!IS_WINDOWS) {
        try {
          child.kill('SIGKILL')
        } catch {
          // 已退出。
        }
        return
      }
      let finished = false
      const fallback = () => {
        if (finished) return
        finished = true
        try {
          child.kill()
        } catch {
          // 已退出。
        }
      }
      let killer: ChildProcess
      try {
        killer = spawn(taskkillBinary(), ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
      } catch {
        fallback()
        return
      }
      const timer = setTimeout(fallback, 1500)
      timer.unref?.()
      killer.once('error', () => {
        clearTimeout(timer)
        fallback()
      })
      killer.once('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) finished = true
        else fallback()
      })
    } catch {
      try {
        child.kill()
      } catch {
        // 已退出。
      }
    }
  }

  function startShell(session: Session, note?: string): boolean {
    const choice = resolveShell(environment)
    const token = ++session.token
    session.state = 'running'
    session.busy = false
    emit(session, {
      type: 'system',
      stream: 'system',
      text:
        note ??
        (choice.mode === 'powershell'
          ? `已启动 ${choice.label} 终端（UTF-8），输入命令后回车执行。`
          : '未找到 PowerShell，已回退到命令提示符（功能有限）。'),
    })

    let child: ChildProcess
    try {
      child = spawn(
        choice.command,
        choice.mode === 'powershell' ? powershellArgs() : rawShellArgs(choice),
        {
          cwd: session.cwd,
          env: shellEnvironment(environment),
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )
    } catch (error) {
      emit(session, {
        type: 'system',
        stream: 'system',
        text: `无法启动 ${choice.label}：${errorMessage(error)}`,
      })
      session.proc = null
      session.state = 'exited'
      session.busy = false
      emit(session, { type: 'state', state: 'exited', busy: false })
      emit(session, { type: 'exit', code: null })
      return false
    }

    const proc: Proc = {
      token,
      child,
      out: new StringDecoder('utf8'),
      err: new StringDecoder('utf8'),
      mode: choice.mode,
    }
    session.proc = proc

    const current = () =>
      session.proc === proc &&
      session.token === token &&
      session.state === 'running'

    child.stdout?.on('data', (chunk: Buffer) => {
      if (!current()) return
      const text = proc.out.write(chunk)
      if (text) emit(session, { type: 'output', stream: 'stdout', text })
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!current()) return
      const text = proc.err.write(chunk)
      if (text) emit(session, { type: 'output', stream: 'stderr', text })
    })
    child.stdin?.on('error', () => {
      if (!current()) return
      emit(session, {
        type: 'system',
        stream: 'system',
        text: '终端输入通道已关闭，请重启终端或新建会话。',
      })
    })
    child.once('error', (error) => {
      if (!current()) return
      const outRest = proc.out.end()
      if (outRest)
        emit(session, { type: 'output', stream: 'stdout', text: outRest })
      const errRest = proc.err.end()
      if (errRest)
        emit(session, { type: 'output', stream: 'stderr', text: errRest })
      emit(session, {
        type: 'system',
        stream: 'system',
        text: `无法启动 ${choice.label}：${errorMessage(error)}`,
      })
      session.proc = null
      session.state = 'exited'
      session.busy = false
      emit(session, { type: 'state', state: 'exited', busy: false })
      emit(session, { type: 'exit', code: null })
    })
    child.once('close', (code) => {
      if (!current()) return
      const outRest = proc.out.end()
      if (outRest)
        emit(session, { type: 'output', stream: 'stdout', text: outRest })
      const errRest = proc.err.end()
      if (errRest)
        emit(session, { type: 'output', stream: 'stderr', text: errRest })
      session.proc = null
      session.state = 'exited'
      session.busy = false
      emit(session, { type: 'state', state: 'exited', busy: false })
      emit(session, {
        type: 'exit',
        code: typeof code === 'number' ? code : null,
      })
    })
    return true
  }

  function flushMcp(session: Session, run: McpRun): void {
    if (session.state === 'closed') return
    const outRest = run.out.end()
    if (outRest)
      emit(session, { type: 'output', stream: 'stdout', text: outRest })
    const errRest = run.err.end()
    if (errRest)
      emit(session, { type: 'output', stream: 'stderr', text: errRest })
  }

  function startMcpRun(session: Session, text: string, args: string[]): void {
    const config = session.mcpConfig
    if (!config || !config.available) return
    emit(session, { type: 'input', text: `> mcp_ctl.py ${text}` })
    session.busy = true
    session.state = 'running'
    emit(session, { type: 'state', state: 'running', busy: true })

    const token = ++session.token
    const run: McpRun = {
      token,
      child: null as unknown as ChildProcess,
      out: new StringDecoder('utf8'),
      err: new StringDecoder('utf8'),
      finalized: false,
    }
    session.run = run
    let child: ChildProcess
    try {
      child = spawn(config.python, [config.ctl, ...args], {
        cwd: config.cwd,
        env: envSet(environment, {
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
          NO_COLOR: '1',
        }),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      })
    } catch (error) {
      run.finalized = true
      session.run = null
      session.busy = false
      session.state = 'exited'
      const message = `无法启动 MCP 进程：${errorMessage(error)}`
      session.mcpIssue = message
      emit(session, { type: 'system', stream: 'system', text: message })
      emit(session, { type: 'state', state: 'exited', busy: false })
      emit(session, { type: 'exit', code: null })
      return
    }
    run.child = child

    const current = () =>
      session.run === run &&
      session.token === token &&
      !run.finalized &&
      session.state === 'running'

    child.stdout?.on('data', (chunk: Buffer) => {
      if (!current()) return
      const chunkText = run.out.write(chunk)
      if (chunkText)
        emit(session, { type: 'output', stream: 'stdout', text: chunkText })
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!current()) return
      const chunkText = run.err.write(chunk)
      if (chunkText)
        emit(session, { type: 'output', stream: 'stderr', text: chunkText })
    })
    child.once('error', (error) => {
      if (!current()) return
      run.finalized = true
      session.run = null
      flushMcp(session, run)
      session.busy = false
      session.state = 'exited'
      const message = `无法启动 MCP 进程（${config.python}）：${errorMessage(error)}`
      session.mcpIssue = message
      emit(session, { type: 'system', stream: 'system', text: message })
      emit(session, { type: 'state', state: 'exited', busy: false })
      emit(session, { type: 'exit', code: null })
    })
    child.once('close', (code) => {
      if (!current()) return
      run.finalized = true
      session.run = null
      flushMcp(session, run)
      session.busy = false
      emit(session, { type: 'state', state: 'running', busy: false })
      emit(session, {
        type: 'exit',
        code: typeof code === 'number' ? code : null,
      })
    })
  }

  function interruptMcp(session: Session): void {
    if (session.state === 'exited')
      throw httpError(
        session.mcpIssue
          ? `MCP 终端不可用：${session.mcpIssue}`
          : 'MCP 终端已退出，请重新创建会话',
        409,
      )
    const run = session.run
    if (!run || !session.busy) return
    run.finalized = true
    session.run = null
    session.token++
    session.busy = false
    flushMcp(session, run)
    killTree(run.child)
    session.state = 'running'
    emit(session, {
      type: 'system',
      stream: 'system',
      text: '已中断当前 MCP 调用。',
    })
    emit(session, { type: 'state', state: 'running', busy: false })
    emit(session, { type: 'exit', code: null })
  }

  function closeSession(session: Session): void {
    if (session.state === 'closed') return
    session.state = 'closed'
    session.busy = false
    session.token++
    const proc = session.proc
    session.proc = null
    if (proc) killTree(proc.child)
    const run = session.run
    session.run = null
    if (run) {
      run.finalized = true
      killTree(run.child)
    }
    emit(session, { type: 'state', state: 'closed', busy: false })
    for (const sub of [...session.listeners]) sub.end()
    session.listeners.clear()
    sessions.delete(session.id)
    session.events = []
    session.bytes = 0
  }

  function inputShell(
    session: Session,
    text: string,
  ): { id: string; seq: number; accepted: true } {
    const proc = session.proc
    const stdin = proc?.child.stdin
    if (
      session.state !== 'running' ||
      !proc ||
      !stdin ||
      stdin.destroyed ||
      !stdin.writable
    )
      throw httpError('终端进程已退出，请重启终端或新建会话', 409)

    emit(session, { type: 'input', text: `> ${text}` })
    const payload =
      proc.mode === 'powershell'
        ? Buffer.from(text, 'utf8').toString('base64') + '\n'
        : text.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n') + '\r\n'
    try {
      stdin.write(payload)
    } catch (error) {
      emit(session, {
        type: 'system',
        stream: 'system',
        text: `写入终端失败：${errorMessage(error)}`,
      })
      throw httpError('终端写入失败，请重启终端后再试', 409)
    }
    return { id: session.id, seq: session.seq, accepted: true }
  }

  function inputMcp(
    session: Session,
    text: string,
  ): { id: string; seq: number; accepted: true } {
    if (session.state !== 'running' || !session.mcpConfig?.available)
      throw httpError(
        'MCP 终端不可用或已退出，请检查 D:\\vivado-mcp 运行环境后重新创建会话',
        409,
      )
    if (session.busy) throw httpError(MCP_BUSY_MESSAGE, 409)
    if (/[\r\n]/.test(text))
      throw httpError('MCP 终端一次只能输入一行参数', 400)
    const line = text.trim()
    if (!line) throw httpError('请输入要传给 mcp_ctl.py 的参数', 400)
    const args = splitArgs(line)
    if (args.length === 0)
      throw httpError('请输入要传给 mcp_ctl.py 的参数', 400)
    startMcpRun(session, line, args)
    return { id: session.id, seq: session.seq, accepted: true }
  }

  function create(kind: TerminalKind): TerminalSnapshot {
    if (kind !== 'shell' && kind !== 'mcp-vivado')
      throw httpError('未知的终端类型', 400)
    const createdAt = clock()
    const session: Session = {
      id: randomUUID(),
      kind,
      title: kind === 'shell' ? '日常终端' : 'MCP Vivado',
      state: 'running',
      busy: false,
      cwd: baseShellCwd,
      createdAt,
      updatedAt: createdAt,
      seq: 0,
      events: [],
      bytes: 0,
      token: 0,
      listeners: new Set(),
      proc: null,
      run: null,
      mcpIssue: null,
      mcpConfig: null,
    }
    if (kind === 'shell') {
      sessions.set(session.id, session)
      startShell(session)
      return snapshotOf(session)
    }
    const config = resolveMcp(
      environment,
      options?.cwd ? resolve(options.cwd) : undefined,
    )
    session.cwd = config.cwd
    session.mcpConfig = config
    sessions.set(session.id, session)
    if (!config.available) {
      const message = `无法启动 MCP Vivado 终端：未找到 ${config.missing.join('、')}。请确认 D:\\vivado-mcp 已正确安装，或通过环境变量 FPE_VIVADO_MCP_PY、FPE_VIVADO_MCP_CTL 指定解释器与脚本路径。`
      session.state = 'exited'
      session.busy = false
      session.mcpIssue = message
      emit(session, { type: 'system', stream: 'system', text: message })
      emit(session, { type: 'state', state: 'exited', busy: false })
      emit(session, { type: 'exit', code: null })
    } else {
      startMcpRun(session, 'list', ['list'])
    }
    return snapshotOf(session)
  }

  function input(
    id: string,
    text: string,
  ): { id: string; seq: number; accepted: true } {
    const session = requireSession(id)
    if (typeof text !== 'string') throw httpError('请输入命令文本', 400)
    if (session.state === 'closed') throw httpError('终端会话已关闭', 409)
    return session.kind === 'mcp-vivado'
      ? inputMcp(session, text)
      : inputShell(session, text)
  }

  function interrupt(id: string): { id: string } {
    const session = requireSession(id)
    if (session.state === 'closed') throw httpError('终端会话已关闭', 404)
    if (session.kind === 'mcp-vivado') {
      interruptMcp(session)
      return { id }
    }
    const alive = session.state === 'running' && session.proc !== null
    const old = session.proc
    session.proc = null
    session.token++
    if (old) killTree(old.child)
    session.state = 'running'
    session.busy = false
    const started = startShell(
      session,
      alive ? '已中断当前命令，终端已重启。' : '终端已重新启动。',
    )
    if (started) emit(session, { type: 'state', state: 'running', busy: false })
    return { id }
  }

  function close(id: string): { id: string; closed: true } {
    const session = requireSession(id)
    if (session.state !== 'closed') closeSession(session)
    return { id, closed: true }
  }

  function subscribe(
    id: string,
    after: number,
    listener: (event: TerminalEvent) => void,
  ): () => void {
    const session = requireSession(id)
    if (session.state === 'closed') throw httpError('终端会话已关闭', 404)
    if (typeof listener !== 'function') throw httpError('终端订阅回调无效', 400)
    let cursor = Number.isFinite(after) ? after : 0
    let active = true
    const deliver = (event: TerminalEvent) => {
      if (!active || event.seq <= cursor) return
      cursor = event.seq
      try {
        listener({ ...event })
      } catch {
        // 单个订阅者异常不应影响终端会话与其他订阅者。
      }
    }
    const sub: Subscription = {
      deliver,
      end: () => {
        active = false
      },
    }
    // 先同步重放订阅前的缓冲事件，再注册为后续监听者。
    for (const event of session.events.slice()) deliver(event)
    if (active) {
      if (isClosed(session)) {
        for (const event of session.events) deliver(event)
        active = false
      } else {
        session.listeners.add(sub)
        // 重放回调里可能同步触发了新事件，注册后立即补齐，保证顺序且不遗漏。
        for (const event of session.events.slice()) deliver(event)
        if (isClosed(session)) {
          session.listeners.delete(sub)
          active = false
        }
      }
    }
    return () => {
      active = false
      session.listeners.delete(sub)
    }
  }

  return {
    list: () => [...sessions.values()].map(summaryOf),
    create,
    snapshot: (id, after) => snapshotOf(requireSession(id), after ?? 0),
    input,
    interrupt,
    close,
    subscribe,
    closeAll: () => {
      while (sessions.size > 0) {
        const next = sessions.values().next()
        if (next.done) break
        closeSession(next.value)
      }
    },
  }
}
