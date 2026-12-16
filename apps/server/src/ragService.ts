import { spawn, type ChildProcess } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

export const RAG_PORT = 8080 as const
export const RAG_HOST = '127.0.0.1'
export const RAG_ENDPOINT = 'http://127.0.0.1:8080/mcp/doc-search' as const
export const RAG_EXE_NAME = 'amd-embedded-doc-search.exe'
export const DEFAULT_RAG_ROOTS = [
  'D:\\fpe-rag\\qwen3-embedding-0.6b',
  'D:\\fpe-rag',
] as const

const DOCKER_INFO_ARGS = ['info', '--format', '{{.ServerVersion}}'] as const
const DOCKER_INFO_TIMEOUT_MS = 4_000
const PORT_PROBE_TIMEOUT_MS = 800
const DOCKER_WAIT_MS = 60_000
const DOCKER_POLL_MS = 2_000
const COMPOSE_TIMEOUT_MS = 60_000
const LISTEN_WAIT_MS = 180_000
const LISTEN_POLL_MS = 1_000
const LOG_TAIL_LINES = 200
const LOG_TAIL_BYTES = 8 * 1024
const COMPOSE_FILE_NAMES = [
  'docker-compose.yaml',
  'docker-compose.yml',
  'compose.yaml',
  'compose.yml',
] as const
const COMPOSE_DIR_PREFIX = 'amd-embedded-doc-search-'
const DEFAULT_PACKAGE_HINT =
  '未找到本地 RAG 程序：请将 AMD 本地 RAG 包解压到工作区 rag\\qwen3-embedding-0.6b（或 rag）目录，或 D:\\fpe-rag，也可设置 FPE_RAG_HOME / FPE_RAG_EXE'

export type RagStatus = {
  port: 8080
  endpoint: 'http://127.0.0.1:8080/mcp/doc-search'
  listening: boolean
  state: 'ready' | 'stopped' | 'starting' | 'unavailable'
  message: string
  docker: { cliPath?: string; desktopPath?: string; engineReady: boolean }
  pkg: { installed: boolean; home?: string; cliPath?: string }
}

export type RagStartResult = {
  ok: boolean
  status: RagStatus
  log: string[]
  message: string
}

export type RagPackage = {
  installed: true
  home: string
  cliPath: string
}

export type RagDockerPaths = {
  cliPath?: string
  desktopPath?: string
}

export type RagComposeConfig = {
  configDir: string
  composeFile: string
  envFile?: string
}

export type RagExecOptions = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  signal?: AbortSignal
  onOutput?: (chunk: string) => void
}

export type RagExecResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
  error?: string
}

export type RagExec = (
  file: string,
  args: string[],
  options?: RagExecOptions,
) => Promise<RagExecResult>

export type RagSpawnDetachedOptions = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  detached: boolean
  stdio: 'ignore'
  windowsHide: boolean
}

export type RagSpawnDetached = (
  file: string,
  args: string[],
  options: RagSpawnDetachedOptions,
) => boolean | void

export type RagPortProbe = (
  port: number,
  host: string,
  timeoutMs: number,
) => Promise<boolean>

export type RagMcpProbe = (signal?: AbortSignal) => Promise<boolean>

export type RagSleep = (ms: number, signal?: AbortSignal) => Promise<void>

export type RagServiceOptions = {
  env?: NodeJS.ProcessEnv
  cwd?: string
  homeDir?: string
  /**
   * ISO clock used for the bounded Docker/port wait deadlines. Poll loops are
   * also capped by attempt counts, so a frozen clock cannot make them spin.
   */
  now?: () => string
  /** Test seam: replaces running `docker info` and the RAG CLI. */
  _exec?: RagExec
  /** Test seam: replaces launching Docker Desktop detached. */
  _spawnDetached?: RagSpawnDetached
  /** Test seam: replaces the TCP probe against 127.0.0.1:8080. */
  _probePort?: RagPortProbe
  /**
   * Test seam: verifies the local MCP endpoint accepts an initialize
   * handshake. The default only talks to 127.0.0.1; injected test harnesses
   * without this hook treat the handshake as immediately ready.
   */
  _probeMcp?: RagMcpProbe
  /** Test seam: replaces the timers used between polls. */
  _sleep?: RagSleep
  /** Test seam: replaces package discovery. */
  _findPackage?: () => RagPackage | undefined
  /** Test seam: replaces Docker CLI / Docker Desktop discovery. */
  _findDocker?: () => RagDockerPaths
  /**
   * Local AppData root (normally `%LOCALAPPDATA%`). A directory holding a
   * compose file directly, or matching `amd-embedded-doc-search-*` below it,
   * is accepted as the configuration location.
   */
  localAppData?: string
  /** Test seam: replaces Compose configuration discovery. */
  _findCompose?: () => RagComposeConfig | undefined
  _dockerWaitMs?: number
  _dockerPollMs?: number
  _composeTimeoutMs?: number
  _listenWaitMs?: number
  _listenPollMs?: number
  _dockerInfoTimeoutMs?: number
  _portProbeTimeoutMs?: number
}

export type RagService = {
  status(): Promise<RagStatus>
  start(): Promise<RagStartResult>
  close(): Promise<void> | void
}

export type RagPackageSearchOptions = {
  env?: NodeJS.ProcessEnv
  cwd?: string
  roots?: readonly string[]
}

export type RagDockerSearchOptions = {
  env?: NodeJS.ProcessEnv
  homeDir?: string
  cwd?: string
}

export type RagComposeSearchOptions = {
  env?: NodeJS.ProcessEnv
  cwd?: string
  homeDir?: string
  localAppData?: string
}

type PackageLookup = {
  pkg?: RagPackage
  hint?: string
  searched: string[]
}

type LogTail = {
  push(chunk: string): void
  snapshot(): string[]
}

type CliOutcome = {
  result?: RagExecResult
  error?: unknown
}

type ActiveRun = {
  controller: AbortController
  lookup?: PackageLookup
  docker?: RagDockerPaths
  engineReady?: boolean
  stage?: string
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string'
  )
    return (error as { message: string }).message
  return error === undefined || error === null ? '' : String(error)
}

function clip(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > max
    ? normalized.slice(0, Math.max(0, max - 1)) + '…'
    : normalized
}

function formatDuration(ms: number): string {
  if (ms >= 1000) {
    const seconds = ms / 1000
    return `${Number.isInteger(seconds) ? seconds : Number(seconds.toFixed(1))} 秒`
  }
  return `${Math.max(0, Math.round(ms))} 毫秒`
}

function msOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const upper = key.toUpperCase()
  for (const [name, value] of Object.entries(env))
    if (name.toUpperCase() === upper) return value
  return undefined
}

function setEnvValue(env: NodeJS.ProcessEnv, key: string, value: string) {
  const upper = key.toUpperCase()
  for (const existing of Object.keys(env))
    if (existing !== key && existing.toUpperCase() === upper)
      delete env[existing]
  env[key] = value
}

/** Copy of `env` whose PATH starts with the Docker CLI directory. */
function withDockerOnPath(
  env: NodeJS.ProcessEnv,
  dockerCliPath?: string,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  const existingPath = envValue(next, 'PATH')
  for (const key of Object.keys(next))
    if (key.toUpperCase() === 'PATH') delete next[key]
  const parts: string[] = []
  if (dockerCliPath) parts.push(dirname(dockerCliPath))
  if (existingPath) parts.push(existingPath)
  next.PATH = parts.join(delimiter)
  return next
}

/**
 * Environment handed to `amd-embedded-doc-search.exe start`: the Docker CLI
 * directory is prepended to PATH and Python is told to emit UTF-8 without
 * colour codes or block-buffered stdout. The caller's object is not mutated.
 */
function ragCliEnv(
  env: NodeJS.ProcessEnv,
  dockerCliPath?: string,
): NodeJS.ProcessEnv {
  const next = withDockerOnPath(env, dockerCliPath)
  setEnvValue(next, 'PYTHONUTF8', '1')
  setEnvValue(next, 'PYTHONIOENCODING', 'utf-8')
  setEnvValue(next, 'NO_COLOR', '1')
  setEnvValue(next, 'PYTHONUNBUFFERED', '1')
  return next
}

function statKind(path: string): 'file' | 'dir' | undefined {
  try {
    const stat = statSync(path)
    return stat.isFile() ? 'file' : stat.isDirectory() ? 'dir' : undefined
  } catch {
    return undefined
  }
}

function childDirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  } catch {
    return []
  }
}

/**
 * Looks for the package executable in `home` itself and then in `home`'s
 * direct child directories only. Symlinked directories are not followed.
 */
function scanRagHome(
  home: string,
  searched: string[],
  seen: Set<string>,
): RagPackage | undefined {
  const tryCandidate = (dir: string): RagPackage | undefined => {
    const candidate = join(dir, RAG_EXE_NAME)
    const key =
      process.platform === 'win32' ? candidate.toLowerCase() : candidate
    if (seen.has(key)) return undefined
    seen.add(key)
    searched.push(candidate)
    if (statKind(candidate) !== 'file') return undefined
    return { installed: true, home: dir, cliPath: candidate }
  }
  const direct = tryCandidate(home)
  if (direct) return direct
  if (statKind(home) !== 'dir') return undefined
  for (const name of childDirectories(home)) {
    const found = tryCandidate(join(home, name))
    if (found) return found
  }
  return undefined
}

/**
 * RAG package candidates for a working directory: the checked-out workspace
 * copy first, then the standalone D:\fpe-rag locations.
 */
export function defaultRagRoots(cwd: string = process.cwd()): string[] {
  const base = resolve(cwd)
  return [
    resolve(base, 'rag', 'qwen3-embedding-0.6b'),
    resolve(base, 'rag'),
    ...DEFAULT_RAG_ROOTS,
  ]
}

function locateRagPackage(
  env: NodeJS.ProcessEnv,
  cwd: string,
  roots?: readonly string[],
): PackageLookup {
  const base = resolve(cwd)
  const searched: string[] = []
  const seen = new Set<string>()
  const explicitExe = env.FPE_RAG_EXE?.trim()
  if (explicitExe) {
    const cliPath = resolve(base, explicitExe)
    searched.push(cliPath)
    if (statKind(cliPath) === 'file')
      return {
        pkg: { installed: true, home: dirname(cliPath), cliPath },
        searched,
      }
    return { hint: `FPE_RAG_EXE 指向的文件不存在：${cliPath}`, searched }
  }
  const explicitHome = env.FPE_RAG_HOME?.trim()
  if (explicitHome) {
    const home = resolve(base, explicitHome)
    const pkg = scanRagHome(home, searched, seen)
    if (pkg) return { pkg, searched }
    return {
      hint: `FPE_RAG_HOME 下未找到 ${RAG_EXE_NAME}：${home}`,
      searched,
    }
  }
  for (const root of roots ?? defaultRagRoots(cwd)) {
    const pkg = scanRagHome(resolve(base, root), searched, seen)
    if (pkg) return { pkg, searched }
  }
  return { hint: DEFAULT_PACKAGE_HINT, searched }
}

/**
 * Finds the local RAG package without touching the network or starting
 * anything. `FPE_RAG_EXE` wins over `FPE_RAG_HOME`, which wins over the
 * default workspace `rag` and D:\fpe-rag locations.
 */
export function discoverRagPackage(
  options: RagPackageSearchOptions = {},
): RagPackage | undefined {
  return locateRagPackage(
    options.env ?? process.env,
    options.cwd ?? process.cwd(),
    options.roots,
  ).pkg
}

function executableOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): string | undefined {
  const pathValue = envValue(env, 'PATH')
  if (!pathValue) return undefined
  for (const raw of pathValue.split(delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) continue
    const candidate = resolve(cwd, dir, name)
    if (statKind(candidate) === 'file') return candidate
  }
  return undefined
}

/**
 * Resolves Docker CLI and Desktop paths without running either of them. PATH
 * is checked first for the CLI, then the per-user Docker Desktop install
 * location used on Windows by `%LOCALAPPDATA%\Programs\DockerDesktop`.
 */
export function discoverDockerPaths(
  options: RagDockerSearchOptions = {},
): RagDockerPaths {
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const cwd = options.cwd ?? process.cwd()
  const install = join(home, 'AppData', 'Local', 'Programs', 'DockerDesktop')
  const cliName = process.platform === 'win32' ? 'docker.exe' : 'docker'
  const cliPath =
    executableOnPath(cliName, env, cwd) ??
    (statKind(join(install, 'resources', 'bin', 'docker.exe')) === 'file'
      ? join(install, 'resources', 'bin', 'docker.exe')
      : undefined)
  const desktopCandidate = join(install, 'Docker Desktop.exe')
  const desktopPath =
    statKind(desktopCandidate) === 'file' ? desktopCandidate : undefined
  return {
    ...(cliPath ? { cliPath } : {}),
    ...(desktopPath ? { desktopPath } : {}),
  }
}

function composeConfigIn(dir: string): RagComposeConfig | undefined {
  if (statKind(dir) !== 'dir') return undefined
  let composeFile: string | undefined
  for (const name of COMPOSE_FILE_NAMES) {
    const candidate = join(dir, name)
    if (statKind(candidate) === 'file') {
      composeFile = candidate
      break
    }
  }
  if (!composeFile) return undefined
  const envCandidate = join(dir, '.env')
  return {
    configDir: dir,
    composeFile,
    ...(statKind(envCandidate) === 'file' ? { envFile: envCandidate } : {}),
  }
}

function resolveLocalAppData(
  env: NodeJS.ProcessEnv,
  cwd: string,
  homeDir: string,
  localAppData?: string,
): string {
  const explicit = localAppData?.trim()
  if (explicit) return resolve(cwd, explicit)
  const fromEnv = envValue(env, 'LOCALAPPDATA')?.trim()
  if (fromEnv) return resolve(cwd, fromEnv)
  return join(homeDir, 'AppData', 'Local')
}

function locateRagCompose(
  env: NodeJS.ProcessEnv,
  cwd: string,
  homeDir: string,
  localAppData?: string,
): { config?: RagComposeConfig; hint?: string } {
  const explicitDir = env.FPE_RAG_CONFIG_DIR?.trim()
  if (explicitDir) {
    const dir = resolve(cwd, explicitDir)
    const config = composeConfigIn(dir)
    return config
      ? { config }
      : {
          hint: `FPE_RAG_CONFIG_DIR 下未找到 ${COMPOSE_FILE_NAMES[0]}：${dir}`,
        }
  }
  const local = resolveLocalAppData(env, cwd, homeDir, localAppData)
  // `localAppData` may also be pointed straight at a config directory.
  const direct = composeConfigIn(local)
  if (direct) return { config: direct }
  let withoutEnv: RagComposeConfig | undefined
  for (const name of childDirectories(local)) {
    if (!name.toLowerCase().startsWith(COMPOSE_DIR_PREFIX)) continue
    const config = composeConfigIn(join(local, name))
    if (!config) continue
    if (config.envFile) return { config }
    withoutEnv ??= config
  }
  return withoutEnv ? { config: withoutEnv } : {}
}

/**
 * Locates the generated Docker Compose configuration: `FPE_RAG_CONFIG_DIR`
 * when set, otherwise `%LOCALAPPDATA%/amd-embedded-doc-search-*` directories
 * that contain a compose file (preferring one with a `.env` file).
 */
export function discoverRagCompose(
  options: RagComposeSearchOptions = {},
): RagComposeConfig | undefined {
  return locateRagCompose(
    options.env ?? process.env,
    options.cwd ?? process.cwd(),
    options.homeDir ?? homedir(),
    options.localAppData,
  ).config
}

function stripTerminal(text: string): string {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
}

/** Last `maxBytes` UTF-8 bytes of `text`, never starting inside a code point. */
function tailByBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let index = text.length
  let used = 0
  while (index > 0) {
    let start = index - 1
    const low = text.charCodeAt(start)
    if (low >= 0xdc00 && low <= 0xdfff && start > 0) {
      const high = text.charCodeAt(start - 1)
      if (high >= 0xd800 && high <= 0xdbff) start -= 1
    }
    const size = Buffer.byteLength(text.slice(start, index), 'utf8')
    if (used + size > maxBytes) break
    used += size
    index = start
  }
  return text.slice(index)
}

function createLogTail(
  maxLines = LOG_TAIL_LINES,
  maxBytes = LOG_TAIL_BYTES,
): LogTail {
  let lines: string[] = []
  let pending = ''
  const clean = (raw: string) => stripTerminal(raw).replace(/[ \t]+$/g, '')
  const fit = (input: string[]): string[] => {
    const out = input.slice(-maxLines)
    while (
      out.length > 1 &&
      Buffer.byteLength(out.join('\n'), 'utf8') > maxBytes
    )
      out.shift()
    if (out.length === 1 && Buffer.byteLength(out[0], 'utf8') > maxBytes)
      out[0] = tailByBytes(out[0], maxBytes)
    return out
  }
  const addLine = (raw: string) => {
    const line = clean(raw)
    if (!line.trim()) return
    lines = fit([...lines, line])
  }
  const push = (chunk: string) => {
    if (!chunk) return
    pending += chunk
    const parts = pending.split(/\r\n|\n|\r/)
    pending = parts.pop() ?? ''
    for (const part of parts) addLine(part)
    if (Buffer.byteLength(pending, 'utf8') > maxBytes * 2)
      pending = tailByBytes(pending, maxBytes * 2)
  }
  const snapshot = (): string[] => {
    const tail = clean(pending)
    return tail.trim() ? fit([...lines, tail]) : [...lines]
  }
  return { push, snapshot }
}

function sleepDefault(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise()
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      if (timer) clearTimeout(timer)
      timer = undefined
      signal?.removeEventListener('abort', done)
      resolvePromise()
    }
    timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

function probeTcp(
  port: number,
  host: string,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolvePromise) => {
    let settled = false
    let socket: ReturnType<typeof createConnection> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (socket) {
        socket.removeAllListeners()
        socket.on('error', () => {})
        socket.destroy()
      }
      resolvePromise(value)
    }
    try {
      socket = createConnection({ port, host })
    } catch {
      finish(false)
      return
    }
    timer = setTimeout(() => finish(false), timeoutMs)
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

/**
 * Verifies that the local AMD MCP endpoint answers an initialize handshake.
 * A listening Docker port can appear before the MCP container finishes
 * waiting for Weaviate, so the quick-start action keeps polling this bounded
 * loopback-only probe before reporting ready.
 */
async function probeMcpReady(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4000)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(RAG_ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'fpe-rag-service', version: '1.1.1' },
        },
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return false
    }
    const text = await readBoundedResponseText(response, 16 * 1024)
    return (
      text.includes('"result"') &&
      (text.includes('protocolVersion') || text.includes('serverInfo'))
    )
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = maxBytes - bytes
      const part =
        value.byteLength > remaining ? value.subarray(0, remaining) : value
      bytes += part.byteLength
      text += decoder.decode(part, { stream: true })
      if (part.byteLength < value.byteLength) break
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return text + decoder.decode()
}

const EXEC_OUTPUT_LIMIT = 256 * 1024

function appendOutputTail(current: string, chunk: string): string {
  if (!chunk) return current
  if (chunk.length >= EXEC_OUTPUT_LIMIT) {
    let tail = chunk.slice(-EXEC_OUTPUT_LIMIT)
    const first = tail.charCodeAt(0)
    if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1)
    return tail
  }
  const next = current + chunk
  return next.length > EXEC_OUTPUT_LIMIT
    ? next.slice(next.length - EXEC_OUTPUT_LIMIT)
    : next
}

/** Runs a command without a shell, collecting stdout/stderr and optional timeout. */
function runExec(
  file: string,
  args: string[],
  options: RagExecOptions = {},
): Promise<RagExecResult> {
  return new Promise((resolvePromise) => {
    if (options.signal?.aborted) {
      resolvePromise({ code: null, stdout: '', stderr: '', error: '已取消' })
      return
    }
    let child: ChildProcess
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolvePromise({
        code: null,
        stdout: '',
        stderr: '',
        error: errorText(error) || '无法启动进程',
      })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function finish(result: RagExecResult) {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      timer = undefined
      options.signal?.removeEventListener('abort', onAbort)
      resolvePromise(result)
    }
    function stopChild() {
      try {
        child.kill()
      } catch {}
      try {
        child.stdout?.destroy()
        child.stderr?.destroy()
        child.unref()
      } catch {}
    }
    function onAbort() {
      stopChild()
      finish({ code: null, stdout, stderr, error: '已取消' })
    }
    const forward = (chunk: string) => {
      if (settled || !chunk) return
      try {
        options.onOutput?.(chunk)
      } catch {}
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (settled) return
      stdout = appendOutputTail(stdout, chunk)
      forward(chunk)
    })
    child.stderr?.on('data', (chunk: string) => {
      if (settled) return
      stderr = appendOutputTail(stderr, chunk)
      forward(chunk)
    })
    child.on('error', (error) =>
      finish({
        code: null,
        stdout,
        stderr,
        error: errorText(error) || '无法启动进程',
      }),
    )
    child.once('close', (code) => finish({ code, stdout, stderr, timedOut }))
    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        stopChild()
        finish({
          code: null,
          stdout,
          stderr,
          timedOut: true,
          error: '执行超时',
        })
      }, options.timeoutMs)
    }
    if (options.signal)
      options.signal.addEventListener('abort', onAbort, { once: true })
  })
}

function launchDetachedDefault(
  file: string,
  args: string[],
  options: RagSpawnDetachedOptions,
): boolean {
  try {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      detached: options.detached,
      stdio: options.stdio,
      windowsHide: options.windowsHide,
    })
    // Without an error listener a failed launch would crash the workbench.
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

function dockerStatus(
  paths: RagDockerPaths,
  engineReady: boolean,
): RagStatus['docker'] {
  return {
    ...(paths.cliPath ? { cliPath: paths.cliPath } : {}),
    ...(paths.desktopPath ? { desktopPath: paths.desktopPath } : {}),
    engineReady,
  }
}

function pkgStatus(pkg: RagPackage | undefined): RagStatus['pkg'] {
  return pkg
    ? { installed: true, home: pkg.home, cliPath: pkg.cliPath }
    : { installed: false }
}

function formatCommand(file: string, args: string[]): string {
  const quote = (part: string) =>
    /[\s"]/.test(part) ? `"${part.replace(/"/g, '\\"')}"` : part
  return [file, ...args].map(quote).join(' ')
}

function execFailureText(
  subject: string,
  result: RagExecResult | undefined,
  error: unknown,
  lines: string[],
): string {
  const detail = lines.length ? clip(lines.join('；'), 240) : ''
  if (!result)
    return `${subject}失败：${clip(errorText(error) || '未知错误', 240)}`
  if (result.timedOut) return `${subject}超时${detail ? `：${detail}` : ''}`
  if (result.error)
    return `${subject}失败：${clip(result.error, 200)}${
      detail ? `（${clip(detail, 160)}）` : ''
    }`
  return `${subject}失败：${
    detail || `退出码 ${result.code === null ? '未知' : result.code}`
  }`
}

function composeStatus(
  listening: boolean,
  engineReady: boolean,
  lookup: PackageLookup,
  docker: RagDockerPaths,
): RagStatus {
  let state: RagStatus['state']
  let message: string
  if (listening) {
    state = 'ready'
    message = '本地 RAG 已就绪'
  } else if (lookup.pkg) {
    state = 'stopped'
    if (engineReady) message = '本地 RAG 未运行，可点击启动'
    else if (!docker.cliPath)
      message = '本地 RAG 未运行，未找到 Docker CLI，无法自动启动'
    else if (docker.desktopPath)
      message =
        '本地 RAG 未运行，Docker 引擎未就绪；点击启动将尝试启动 Docker Desktop'
    else
      message =
        '本地 RAG 未运行，Docker 引擎未就绪，请先手动启动 Docker Desktop'
  } else {
    state = 'unavailable'
    message = lookup.hint ?? DEFAULT_PACKAGE_HINT
  }
  return {
    port: RAG_PORT,
    endpoint: RAG_ENDPOINT,
    listening,
    state,
    message,
    docker: dockerStatus(docker, engineReady),
    pkg: pkgStatus(lookup.pkg),
  }
}

/**
 * Creates one RAG service manager. Reuse the returned instance so concurrent
 * `start()` calls can share one in-flight run. No Docker Desktop, Docker
 * container or RAG process is started until `start()` is called; `close()`
 * only cancels waits owned by this instance.
 */
export function createRagService(options: RagServiceOptions = {}): RagService {
  const baseEnv = options.env ?? process.env
  const baseCwd = options.cwd ?? process.cwd()
  const homeDir = options.homeDir ?? homedir()
  const clockText = options.now ?? (() => new Date().toISOString())
  const execCommand = options._exec ?? runExec
  const launchDetached = options._spawnDetached ?? launchDetachedDefault
  const probePort = options._probePort ?? probeTcp
  const injectedTestHarness = Boolean(
    options._probePort ||
    options._exec ||
    options._sleep ||
    options._findPackage ||
    options._findDocker ||
    options._findCompose,
  )
  const probeMcp =
    options._probeMcp ??
    (injectedTestHarness ? async () => true : probeMcpReady)
  const sleep = options._sleep ?? sleepDefault
  const dockerInfoTimeoutMs = msOr(
    options._dockerInfoTimeoutMs,
    DOCKER_INFO_TIMEOUT_MS,
  )
  const portProbeTimeoutMs = msOr(
    options._portProbeTimeoutMs,
    PORT_PROBE_TIMEOUT_MS,
  )
  const dockerWaitMs = msOr(options._dockerWaitMs, DOCKER_WAIT_MS)
  const dockerPollMs = msOr(options._dockerPollMs, DOCKER_POLL_MS)
  const composeTimeoutMs = msOr(options._composeTimeoutMs, COMPOSE_TIMEOUT_MS)
  const listenWaitMs = msOr(options._listenWaitMs, LISTEN_WAIT_MS)
  const listenPollMs = msOr(options._listenPollMs, LISTEN_POLL_MS)

  let activeRun: ActiveRun | undefined
  let inFlight: Promise<RagStartResult> | undefined
  const cliControllers = new Set<AbortController>()
  let closed = false
  let lastStatus: RagStatus | undefined

  function nowMs(): number {
    try {
      const parsed = Date.parse(clockText())
      if (Number.isFinite(parsed)) return parsed
    } catch {}
    return Date.now()
  }

  function safeLocatePackage(): PackageLookup {
    if (options._findPackage) {
      try {
        const pkg = options._findPackage()
        if (pkg && pkg.cliPath && pkg.home) return { pkg, searched: [] }
      } catch {}
      return { hint: DEFAULT_PACKAGE_HINT, searched: [] }
    }
    try {
      return locateRagPackage(baseEnv, baseCwd)
    } catch {
      return { hint: DEFAULT_PACKAGE_HINT, searched: [] }
    }
  }

  function safeLocateDocker(): RagDockerPaths {
    try {
      const found = options._findDocker
        ? options._findDocker()
        : discoverDockerPaths({ env: baseEnv, homeDir, cwd: baseCwd })
      if (!found) return {}
      return {
        ...(found.cliPath ? { cliPath: found.cliPath } : {}),
        ...(found.desktopPath ? { desktopPath: found.desktopPath } : {}),
      }
    } catch {
      return {}
    }
  }

  function safeLocateCompose(): {
    config?: RagComposeConfig
    hint?: string
  } {
    if (options._findCompose) {
      try {
        const config = options._findCompose()
        if (config && config.configDir && config.composeFile) return { config }
      } catch {}
      return {}
    }
    try {
      return locateRagCompose(baseEnv, baseCwd, homeDir, options.localAppData)
    } catch {
      return {}
    }
  }

  async function checkEngine(
    cliPath: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ ready: boolean; version?: string }> {
    if (!cliPath || signal?.aborted) return { ready: false }
    try {
      const result = await execCommand(cliPath, [...DOCKER_INFO_ARGS], {
        env: baseEnv,
        timeoutMs: dockerInfoTimeoutMs,
        signal,
      })
      if (!result || result.timedOut || result.error || result.code !== 0)
        return { ready: false }
      const version = (result.stdout ?? '').trim().split(/\r?\n/)[0]?.trim()
      return version ? { ready: true, version } : { ready: true }
    } catch {
      return { ready: false }
    }
  }

  /** Real TCP + Docker probes. Never consults the in-flight starting state. */
  async function readStatus(): Promise<RagStatus> {
    const lookup = safeLocatePackage()
    const docker = safeLocateDocker()
    const portPromise = Promise.resolve()
      .then(() => probePort(RAG_PORT, RAG_HOST, portProbeTimeoutMs))
      .then(
        (value) => value === true,
        () => false,
      )
    const enginePromise = checkEngine(docker.cliPath)
    const [listening, engine] = await Promise.all([portPromise, enginePromise])
    const status = composeStatus(listening, engine.ready, lookup, docker)
    lastStatus = status
    return status
  }

  async function waitForMcpReady(
    signal: AbortSignal,
    deadline: number,
  ): Promise<boolean> {
    const maxAttempts = Math.max(
      1,
      Math.ceil(listenWaitMs / Math.max(1, listenPollMs)) + 1,
    )
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal.aborted || closed) return false
      let ready = false
      try {
        ready = (await probeMcp(signal)) === true
      } catch {
        ready = false
      }
      if (signal.aborted || closed) return false
      if (ready) return true
      if (attempt + 1 >= maxAttempts || nowMs() >= deadline) return false
      try {
        await sleep(listenPollMs, signal)
      } catch {
        return false
      }
    }
    return false
  }

  function startingStatus(run: ActiveRun): RagStatus {
    const lookup = run.lookup ?? safeLocatePackage()
    const docker = run.docker ?? safeLocateDocker()
    return {
      port: RAG_PORT,
      endpoint: RAG_ENDPOINT,
      listening: false,
      state: 'starting',
      message: run.stage ?? '正在启动本地 RAG…',
      docker: dockerStatus(docker, run.engineReady === true),
      pkg: pkgStatus(lookup.pkg),
    }
  }

  function cancelResult(run: ActiveRun, logs: LogTail): RagStartResult {
    const lookup = run.lookup ?? safeLocatePackage()
    const docker = run.docker ?? safeLocateDocker()
    const status = composeStatus(
      false,
      run.engineReady === true,
      lookup,
      docker,
    )
    return {
      ok: false,
      status: { ...status, message: '服务已关闭，本地 RAG 启动已取消' },
      log: logs.snapshot(),
      message: '启动已取消：RAG 服务管理已关闭',
    }
  }

  async function unexpectedFailure(
    run: ActiveRun,
    logs: LogTail,
    error: unknown,
  ): Promise<RagStartResult> {
    const message = `本地 RAG 启动失败：${clip(
      errorText(error) || '未知错误',
      240,
    )}`
    logs.push(message + '\n')
    if (closed || run.controller.signal.aborted) return cancelResult(run, logs)
    let status: RagStatus
    try {
      status = await readStatus()
    } catch {
      status = composeStatus(
        false,
        run.engineReady === true,
        run.lookup ?? safeLocatePackage(),
        run.docker ?? safeLocateDocker(),
      )
    }
    return { ok: false, status, log: logs.snapshot(), message }
  }

  function closedStartResult(): RagStartResult {
    const logs = createLogTail()
    const message = 'RAG 服务管理已关闭，无法启动本地 RAG'
    logs.push(message + '\n')
    let status = lastStatus
    if (!status) {
      const base = composeStatus(
        false,
        false,
        safeLocatePackage(),
        safeLocateDocker(),
      )
      status = { ...base, message: 'RAG 服务管理已关闭' }
    }
    return { ok: false, status, log: logs.snapshot(), message }
  }

  async function executeStart(
    run: ActiveRun,
    logs: LogTail,
  ): Promise<RagStartResult> {
    const signal = run.controller.signal
    const note = (text: string) => logs.push(text + '\n')
    const cancelled = () => signal.aborted || closed
    const finish = async (
      ok: boolean,
      message: string,
    ): Promise<RagStartResult> => {
      if (cancelled()) return cancelResult(run, logs)
      const status = await readStatus()
      if (cancelled()) return cancelResult(run, logs)
      return { ok, status, log: logs.snapshot(), message }
    }

    const lookup = safeLocatePackage()
    run.lookup = lookup

    const initialOpen = await Promise.resolve()
      .then(() => probePort(RAG_PORT, RAG_HOST, portProbeTimeoutMs))
      .then(
        (value) => value === true,
        () => false,
      )
    if (cancelled()) return cancelResult(run, logs)
    if (initialOpen) {
      note('127.0.0.1:8080 已有服务监听，无需启动')
      run.stage = '正在验证本地 RAG MCP 就绪…'
      note('正在验证本地 RAG MCP 握手…')
      const initialDeadline = nowMs() + listenWaitMs
      const initialReady = await waitForMcpReady(signal, initialDeadline)
      if (cancelled()) return cancelResult(run, logs)
      if (!initialReady) {
        const status = await readStatus()
        if (cancelled()) return cancelResult(run, logs)
        note('127.0.0.1:8080 已监听，但 MCP 握手未完成')
        return {
          ok: false,
          status: {
            ...status,
            state: 'starting',
            message: '端口已监听，但 MCP 尚未就绪',
          },
          log: logs.snapshot(),
          message:
            '本地 RAG 端口已监听，但 MCP 尚未完成握手；请稍后重试或查看 Docker 容器状态',
        }
      }
      note('本地 RAG MCP 握手成功')
      const status = await readStatus()
      if (cancelled()) return cancelResult(run, logs)
      if (status.listening)
        return {
          ok: true,
          status,
          log: logs.snapshot(),
          message: '本地 RAG 已就绪',
        }
      return {
        ok: false,
        status,
        log: logs.snapshot(),
        message: '本地 RAG 监听状态发生变化，请重试',
      }
    }

    const pkg = lookup.pkg
    if (!pkg) {
      const message = lookup.hint ?? DEFAULT_PACKAGE_HINT
      note(message)
      if (lookup.searched.length) note(`已检查：${lookup.searched.join('、')}`)
      return finish(false, message)
    }
    note(`发现本地 RAG：${pkg.cliPath}`)

    run.stage = '正在检查 Docker 引擎…'
    const docker = safeLocateDocker()
    run.docker = docker
    let engine = await checkEngine(docker.cliPath, signal)
    run.engineReady = engine.ready
    if (cancelled()) return cancelResult(run, logs)
    if (engine.ready) {
      note(`Docker 引擎已就绪${engine.version ? `（${engine.version}）` : ''}`)
    } else {
      if (!docker.cliPath) {
        note('未找到 Docker CLI，无法连接 Docker 引擎')
        return finish(false, '未找到 Docker CLI，请先安装并启动 Docker Desktop')
      }
      if (!docker.desktopPath) {
        note('Docker 引擎未就绪，且未找到 Docker Desktop 程序')
        return finish(
          false,
          'Docker 引擎未就绪，且未找到 Docker Desktop，请先手动启动 Docker Desktop 后重试',
        )
      }
      run.stage = '正在启动 Docker Desktop 并等待引擎就绪…'
      note('Docker 引擎未就绪，正在启动 Docker Desktop…')
      let launched = false
      try {
        launched =
          launchDetached(docker.desktopPath, [], {
            cwd: baseCwd,
            env: baseEnv,
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }) !== false
      } catch {
        launched = false
      }
      if (!launched) {
        note(`无法启动 Docker Desktop：${docker.desktopPath}`)
        return finish(
          false,
          '无法启动 Docker Desktop，请手动启动 Docker Desktop 后重试',
        )
      }
      note(
        `已请求启动 Docker Desktop，等待 Docker 引擎就绪（最多 ${formatDuration(dockerWaitMs)}）`,
      )
      const attempts = Math.max(1, Math.ceil(dockerWaitMs / dockerPollMs))
      const deadline = nowMs() + dockerWaitMs
      let ready = false
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (nowMs() >= deadline) break
        await sleep(dockerPollMs, signal)
        if (cancelled()) return cancelResult(run, logs)
        engine = await checkEngine(docker.cliPath, signal)
        run.engineReady = engine.ready
        if (cancelled()) return cancelResult(run, logs)
        if (engine.ready) {
          ready = true
          break
        }
      }
      if (!ready) {
        const message = `Docker 引擎未就绪（已等待 ${formatDuration(dockerWaitMs)}），请查看 Docker Desktop 或稍后重试`
        note(message)
        return finish(false, message)
      }
      note(`Docker 引擎已就绪${engine.version ? `（${engine.version}）` : ''}`)
    }

    const composeLookup = safeLocateCompose()
    const compose = composeLookup.config
    const cliTail = createLogTail()
    const forwardCli = (chunk: string) => {
      if (!chunk) return
      logs.push(chunk)
      cliTail.push(chunk)
    }
    let cliOutcome: CliOutcome | undefined

    if (compose) {
      const args = [
        'compose',
        '-f',
        compose.composeFile,
        ...(compose.envFile ? ['--env-file', compose.envFile] : []),
        'up',
        '-d',
      ]
      const composeEnv = withDockerOnPath(baseEnv, docker.cliPath)
      run.stage = '正在通过 Docker Compose 启动本地 RAG…'
      note(`发现 Compose 配置：${compose.composeFile}`)
      if (!compose.envFile)
        note(
          `Compose 配置目录 ${compose.configDir} 中未找到 .env，将不传 --env-file`,
        )
      note(
        `正在执行：${formatCommand(docker.cliPath ?? 'docker', args)}（工作目录：${compose.configDir}）`,
      )
      const composeTail = createLogTail()
      let composeStreamed = false
      const forwardCompose = (chunk: string) => {
        if (!chunk) return
        composeStreamed = true
        logs.push(chunk)
        composeTail.push(chunk)
      }
      let composeResult: RagExecResult | undefined
      let composeError: unknown
      try {
        composeResult = await execCommand(docker.cliPath ?? 'docker', args, {
          cwd: compose.configDir,
          env: composeEnv,
          timeoutMs: composeTimeoutMs,
          signal,
          onOutput: forwardCompose,
        })
      } catch (error) {
        composeError = error
      }
      if (cancelled()) return cancelResult(run, logs)
      if (composeResult && !composeStreamed) {
        forwardCompose(composeResult.stdout ?? '')
        forwardCompose(composeResult.stderr ?? '')
      }
      if (
        !composeResult ||
        composeResult.timedOut ||
        composeResult.error ||
        composeResult.code !== 0
      ) {
        const text = clip(
          execFailureText(
            'Docker Compose 启动',
            composeResult,
            composeError,
            composeTail.snapshot().slice(-2),
          ) +
            (composeResult?.timedOut
              ? '，请查看 Docker Desktop 或稍后重试'
              : ''),
          320,
        )
        note(text)
        return finish(false, text)
      }
      note('Docker Compose 已提交启动（up -d）')
    } else {
      if (!docker.cliPath) {
        note('未找到 Docker CLI，无法启动本地 RAG')
        return finish(false, '未找到 Docker CLI，请先安装并启动 Docker Desktop')
      }
      const hint = composeLookup.hint ? `（${composeLookup.hint}）` : ''
      note(
        `未找到 Docker Compose 配置${hint}，回退为运行 ${RAG_EXE_NAME} start（前台命令，将在后台保持运行并继续等待 127.0.0.1:8080 监听）`,
      )
      const cliEnv = ragCliEnv(baseEnv, docker.cliPath)
      run.stage = '正在启动本地 RAG 并等待 127.0.0.1:8080 监听…'
      note(
        `正在执行：${formatCommand(pkg.cliPath, ['start'])}（工作目录：${pkg.home}）`,
      )
      let cliStreamed = false
      const forwardCliStream = (chunk: string) => {
        if (!chunk) return
        cliStreamed = true
        forwardCli(chunk)
      }
      const settleCli = (outcome: CliOutcome) => {
        if (cliOutcome) return
        cliOutcome = outcome
        const result = outcome.result
        if (result) {
          // Injected runners may only return the final buffers; the real
          // runner streams chunks through onOutput, so do not append twice.
          if (!cliStreamed) {
            forwardCli(result.stdout ?? '')
            forwardCli(result.stderr ?? '')
          }
          if (result.timedOut)
            note(
              `本地 RAG 启动命令执行超时${result.error ? `：${clip(result.error, 120)}` : ''}`,
            )
          else if (result.error)
            note(`本地 RAG 启动命令异常：${clip(result.error, 200)}`)
          else if (result.code === 0)
            note(
              '本地 RAG 启动命令已退出（退出码 0），继续等待 127.0.0.1:8080 监听',
            )
          else
            note(
              `本地 RAG 启动命令退出码：${result.code === null ? '未知' : result.code}`,
            )
        } else {
          note(
            `本地 RAG 启动命令异常：${clip(errorText(outcome.error) || '未知错误', 200)}`,
          )
        }
      }
      let cliController: AbortController | undefined
      let abortCli: (() => void) | undefined
      try {
        // The upstream `start` command is a foreground attach (`docker compose
        // up`) that usually never exits. Keep it running as a long-lived child
        // and rely on the port probe instead of waiting for process exit. The
        // controller lets close() stop the attach client and release pipes.
        cliController = new AbortController()
        cliControllers.add(cliController)
        abortCli = () => cliController?.abort()
        if (signal.aborted) cliController.abort()
        else signal.addEventListener('abort', abortCli, { once: true })
        const controllerForCallbacks = cliController
        const pending = execCommand(pkg.cliPath, ['start'], {
          cwd: pkg.home,
          env: cliEnv,
          onOutput: forwardCliStream,
          signal: controllerForCallbacks.signal,
        })
        const settleThis = (outcome: CliOutcome) => {
          cliControllers.delete(controllerForCallbacks)
          if (abortCli) signal.removeEventListener('abort', abortCli)
          settleCli(outcome)
        }
        Promise.resolve(pending).then(
          (result) => settleThis({ result }),
          (error) => settleThis({ error }),
        )
      } catch (error) {
        if (cliController) cliControllers.delete(cliController)
        if (abortCli) signal.removeEventListener('abort', abortCli)
        settleCli({ error })
      }
    }

    const failureOf = (outcome: CliOutcome | undefined) => {
      if (!outcome) return undefined
      const result = outcome.result
      if (!result) return outcome
      if (result.timedOut || result.error || result.code !== 0) return outcome
      return undefined
    }
    const failCli = async (outcome: CliOutcome): Promise<RagStartResult> => {
      const message = clip(
        execFailureText(
          '本地 RAG 启动',
          outcome.result,
          outcome.error,
          cliTail.snapshot().slice(-2),
        ),
        320,
      )
      note(message)
      return finish(false, message)
    }

    run.stage = '正在等待 127.0.0.1:8080 监听（首次导入可能较慢）…'
    note(
      `正在等待 127.0.0.1:8080 监听（最多 ${formatDuration(listenWaitMs)}；首次导入快照可能较慢）`,
    )
    const listenAttempts = Math.max(1, Math.ceil(listenWaitMs / listenPollMs))
    const deadline = nowMs() + listenWaitMs
    let listening = false
    for (let attempt = 0; attempt < listenAttempts; attempt++) {
      if (nowMs() >= deadline) break
      const before = failureOf(cliOutcome)
      if (before) return failCli(before)
      await sleep(listenPollMs, signal)
      if (cancelled()) return cancelResult(run, logs)
      const early = failureOf(cliOutcome)
      if (early) return failCli(early)
      let open = false
      try {
        open =
          (await probePort(RAG_PORT, RAG_HOST, portProbeTimeoutMs)) === true
      } catch {
        open = false
      }
      if (cancelled()) return cancelResult(run, logs)
      if (open) {
        listening = true
        break
      }
      const late = failureOf(cliOutcome)
      if (late) return failCli(late)
    }

    if (listening) {
      note('127.0.0.1:8080 已开始监听')
      run.stage = '正在等待本地 RAG MCP 就绪…'
      note('正在验证本地 RAG MCP 握手（等待模型与索引服务就绪）…')
      const mcpReady = await waitForMcpReady(signal, deadline)
      if (cancelled()) return cancelResult(run, logs)
      if (!mcpReady) {
        const status = await readStatus()
        if (cancelled()) return cancelResult(run, logs)
        const message = clip(
          `本地 RAG 端口已监听，但 MCP 未在 ${formatDuration(listenWaitMs)} 内完成握手，请稍后重试或查看 Docker 容器状态`,
          320,
        )
        note(message)
        return {
          ok: false,
          status: {
            ...status,
            state: 'starting',
            message: '端口已监听，但 MCP 尚未就绪',
          },
          log: logs.snapshot(),
          message,
        }
      }
      note('本地 RAG MCP 握手成功')
      const status = await readStatus()
      if (cancelled()) return cancelResult(run, logs)
      if (status.listening)
        return {
          ok: true,
          status,
          log: logs.snapshot(),
          message: '本地 RAG 已就绪',
        }
      note('127.0.0.1:8080 监听探测未能再次确认')
      return {
        ok: false,
        status,
        log: logs.snapshot(),
        message: '本地 RAG 启动后未能保持监听，请稍后重试',
      }
    }

    const lateFailure = failureOf(cliOutcome)
    if (lateFailure) return failCli(lateFailure)
    const timeoutMessage = clip(
      `本地 RAG 启动超时（${formatDuration(listenWaitMs)}内未监听 127.0.0.1:8080），首次导入可能仍在进行；请查看 Docker Desktop 或稍后重试`,
      320,
    )
    note(timeoutMessage)
    return finish(false, timeoutMessage)
  }

  function start(): Promise<RagStartResult> {
    if (inFlight) return inFlight
    if (closed) return Promise.resolve(closedStartResult())
    const controller = new AbortController()
    const run: ActiveRun = { controller, stage: '正在启动本地 RAG…' }
    const logs = createLogTail()
    activeRun = run
    const task = executeStart(run, logs)
      .catch((error) => unexpectedFailure(run, logs, error))
      .finally(() => {
        if (activeRun === run) activeRun = undefined
        if (inFlight === task) inFlight = undefined
      })
    inFlight = task
    return task
  }

  async function status(): Promise<RagStatus> {
    if (activeRun) return startingStatus(activeRun)
    try {
      return await readStatus()
    } catch {
      return composeStatus(
        false,
        false,
        safeLocatePackage(),
        safeLocateDocker(),
      )
    }
  }

  function close(): void {
    closed = true
    // Abort only waits/probes owned by this instance. Spawned Docker Desktop,
    // and containers are intentionally left running. A fallback CLI attach
    // child is owned by this instance and is aborted so pipes and the Node
    // event loop cannot be held open after the server closes.
    activeRun?.controller.abort()
    for (const controller of cliControllers) controller.abort()
    cliControllers.clear()
  }

  return { status, start, close }
}
