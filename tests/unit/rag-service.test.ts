import { afterEach, describe, expect, test, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import {
  DEFAULT_RAG_ROOTS,
  RAG_ENDPOINT,
  RAG_EXE_NAME,
  createRagService,
  defaultRagRoots,
  discoverDockerPaths,
  discoverRagCompose,
  discoverRagPackage,
  type RagComposeConfig,
  type RagDockerPaths,
  type RagExecOptions,
  type RagExecResult,
  type RagPackage,
  type RagService,
  type RagServiceOptions,
  type RagSpawnDetachedOptions,
} from '../../apps/server/src/ragService.ts'

const PKG: RagPackage = {
  installed: true,
  home: 'D:\\fpe-rag\\qwen3-embedding-0.6b',
  cliPath: 'D:\\fpe-rag\\qwen3-embedding-0.6b\\amd-embedded-doc-search.exe',
}

const DOCKER: RagDockerPaths = {
  cliPath: 'D:\\Docker\\resources\\bin\\docker.exe',
  desktopPath: 'D:\\Docker\\Docker Desktop.exe',
}

const COMPOSE: RagComposeConfig = {
  configDir:
    'C:\\Users\\rag-tester\\AppData\\Local\\amd-embedded-doc-search-rag-tester',
  composeFile:
    'C:\\Users\\rag-tester\\AppData\\Local\\amd-embedded-doc-search-rag-tester\\docker-compose.yaml',
  envFile:
    'C:\\Users\\rag-tester\\AppData\\Local\\amd-embedded-doc-search-rag-tester\\.env',
}

const SECRET = 'secret-token-must-not-leak'

type ExecRecord = { file: string; args: string[]; options: RagExecOptions }
type SpawnRecord = {
  file: string
  args: string[]
  options: RagSpawnDetachedOptions
}
type ProbeRecord = { port: number; host: string; timeoutMs: number }

const tempDirs: string[] = []
const openServices: RagService[] = []

afterEach(() => {
  for (const service of openServices.splice(0)) service.close()
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function installPackage(home: string, exeName = RAG_EXE_NAME): RagPackage {
  mkdirSync(home, { recursive: true })
  const cliPath = join(home, exeName)
  writeFileSync(cliPath, 'stub executable')
  return { installed: true, home, cliPath }
}

function makeComposeDir(
  dir: string,
  name = 'docker-compose.yaml',
  withEnv = true,
): RagComposeConfig {
  mkdirSync(dir, { recursive: true })
  const composeFile = join(dir, name)
  writeFileSync(composeFile, 'services: {}\n')
  if (!withEnv) return { configDir: dir, composeFile }
  const envFile = join(dir, '.env')
  writeFileSync(envFile, 'DOCSEARCH_MCP_PORT=8080\n')
  return { configDir: dir, composeFile, envFile }
}

function expectOrder(events: string[], wanted: string[]) {
  let cursor = -1
  for (const event of wanted) {
    const next = events.indexOf(event, cursor + 1)
    expect(next).toBeGreaterThan(cursor)
    cursor = next
  }
}

/**
 * Fully injected service harness. Every side effect (TCP, child processes,
 * Desktop launch, timers, clock) is replaced; real Docker Desktop, compose,
 * containers and the real 8080 port are never touched by these tests.
 */
function makeHarness(overrides: Partial<RagServiceOptions> = {}) {
  const events: string[] = []
  const exec: ExecRecord[] = []
  const spawned: SpawnRecord[] = []
  const probes: ProbeRecord[] = []
  const sleeps: number[] = []
  const hooks: {
    onSpawn?: () => void
    onSleep?: (
      ms: number,
      call: number,
      signal?: AbortSignal,
    ) => Promise<void> | void
  } = {}
  let clock = Date.parse('2026-01-01T00:00:00.000Z')
  let probeCalls = 0
  const state = {
    dockerReady: true,
    dockerVersion: '29.10.2',
    port: (_call: number): boolean | Promise<boolean> => false,
    compose: async (options: RagExecOptions): Promise<RagExecResult> => {
      options.onOutput?.('[+] Running 2/2\n')
      options.onOutput?.(' Container amd-rag Started\n')
      return { code: 0, stdout: '', stderr: '' }
    },
    cli: async (_options: RagExecOptions): Promise<RagExecResult> => ({
      code: 0,
      stdout: '',
      stderr: '',
    }),
  }
  const service = createRagService({
    env: {
      PATH: 'C:\\Windows\\System32',
      LOCALAPPDATA: 'C:\\Users\\rag-tester\\AppData\\Local',
      FPE_RAG_HOME: 'D:\\fpe-rag',
      REGION: 'rag-test',
      API_TOKEN: SECRET,
    },
    cwd: 'D:\\workspace',
    homeDir: 'C:\\Users\\rag-tester',
    now: () => new Date(clock).toISOString(),
    _findPackage: () => PKG,
    _findDocker: () => DOCKER,
    _findCompose: () => COMPOSE,
    _probePort: async (port, host, timeoutMs) => {
      probeCalls += 1
      probes.push({ port, host, timeoutMs })
      events.push(`probe:${probeCalls}`)
      return await state.port(probeCalls)
    },
    _sleep: async (ms, signal) => {
      sleeps.push(ms)
      events.push(`sleep:${ms}`)
      clock += ms
      await hooks.onSleep?.(ms, sleeps.length, signal)
    },
    _exec: async (file, args, options = {}) => {
      exec.push({ file, args, options })
      if (args[0] === 'info') {
        events.push('docker-info')
        return state.dockerReady
          ? { code: 0, stdout: state.dockerVersion + '\n', stderr: '' }
          : {
              code: 1,
              stdout: '',
              stderr: 'Cannot connect to the Docker daemon',
            }
      }
      if (args[0] === 'compose') {
        events.push('compose-up')
        return await state.compose(options)
      }
      if (args[0] === 'start') {
        events.push('cli-start')
        return await state.cli(options)
      }
      throw new Error('unexpected exec: ' + file + ' ' + args.join(' '))
    },
    _spawnDetached: (file, args, options) => {
      spawned.push({ file, args, options })
      events.push('spawn-desktop')
      hooks.onSpawn?.()
      return true
    },
    ...overrides,
  })
  openServices.push(service)
  return {
    service,
    events,
    exec,
    spawned,
    probes,
    sleeps,
    hooks,
    state,
  }
}

describe('status', () => {
  test('probes TCP 8080 and Docker with bounded timeouts, reporting ready, stopped and unavailable', async () => {
    const h = makeHarness()
    h.state.port = () => true
    const ready = await h.service.status()
    expect(ready).toEqual({
      port: 8080,
      endpoint: 'http://127.0.0.1:8080/mcp/doc-search',
      listening: true,
      state: 'ready',
      message: '本地 RAG 已就绪',
      docker: {
        cliPath: DOCKER.cliPath,
        desktopPath: DOCKER.desktopPath,
        engineReady: true,
      },
      pkg: { installed: true, home: PKG.home, cliPath: PKG.cliPath },
    })
    expect(RAG_ENDPOINT).toBe('http://127.0.0.1:8080/mcp/doc-search')
    expect(h.probes).toEqual([
      { port: 8080, host: '127.0.0.1', timeoutMs: 800 },
    ])
    expect(h.exec).toHaveLength(1)
    expect(h.exec[0].file).toBe(DOCKER.cliPath)
    expect(h.exec[0].args).toEqual(['info', '--format', '{{.ServerVersion}}'])
    expect(h.exec[0].options.timeoutMs).toBe(4000)
    expect(h.exec[0].options.env).toMatchObject({
      FPE_RAG_HOME: 'D:\\fpe-rag',
    })
    expect(h.sleeps).toEqual([])
    expect(h.spawned).toEqual([])

    h.state.port = () => false
    const stopped = await h.service.status()
    expect(stopped).toMatchObject({
      listening: false,
      state: 'stopped',
      docker: { engineReady: true },
    })
    expect(stopped.message).toContain('未运行')
    expect(stopped.message).toContain('启动')

    // The package is installed but Docker is not ready: still stopped, with
    // an explanatory message (start() is the recovery action).
    h.state.dockerReady = false
    const engineDown = await h.service.status()
    expect(engineDown).toMatchObject({
      listening: false,
      state: 'stopped',
      docker: { engineReady: false },
    })
    expect(engineDown.message).toContain('Docker')
    expect(engineDown.message).toContain('Docker Desktop')

    const missing = makeHarness({ _findPackage: () => undefined })
    const unavailable = await missing.service.status()
    expect(unavailable).toMatchObject({
      listening: false,
      state: 'unavailable',
      pkg: { installed: false },
    })
    expect('home' in unavailable.pkg).toBe(false)
    expect('cliPath' in unavailable.pkg).toBe(false)
    expect(unavailable.message).toContain('D:\\fpe-rag')
    expect(unavailable.message).toContain('FPE_RAG_HOME')
    expect(missing.spawned).toEqual([])
    expect(missing.exec.every((call) => call.args[0] === 'info')).toBe(true)
  })

  test('status treats Docker info timeouts, runner failures and missing executables as engineReady false without throwing', async () => {
    const timedOut = makeHarness({
      _exec: async () => ({
        code: null,
        stdout: '',
        stderr: '',
        timedOut: true,
        error: '执行超时',
      }),
    })
    const first = await timedOut.service.status()
    expect(first.docker.engineReady).toBe(false)
    expect(first.state).toBe('stopped')

    const rejected = makeHarness({
      _exec: async () => {
        throw new Error('spawn docker ENOENT')
      },
    })
    const second = await rejected.service.status()
    expect(second.docker.engineReady).toBe(false)
    expect(second.listening).toBe(false)

    const noDocker = makeHarness({ _findDocker: () => ({}) })
    const third = await noDocker.service.status()
    expect(third.docker).toEqual({ engineReady: false })
    expect(noDocker.exec).toEqual([])
    expect(third.message).toContain('Docker')

    // Listening is the source of truth even when Docker cannot be queried.
    noDocker.state.port = () => true
    const fourth = await noDocker.service.status()
    expect(fourth).toMatchObject({
      listening: true,
      state: 'ready',
      message: '本地 RAG 已就绪',
      docker: { engineReady: false },
    })
  })
})

describe('start: already ready and missing package', () => {
  test('returns ready immediately when 8080 already listens and launches nothing', async () => {
    const h = makeHarness()
    h.state.port = () => true
    const result = await h.service.start()
    expect(result).toMatchObject({
      ok: true,
      message: '本地 RAG 已就绪',
      status: {
        port: 8080,
        endpoint: RAG_ENDPOINT,
        listening: true,
        state: 'ready',
        message: '本地 RAG 已就绪',
      },
    })
    expect(result.log.length).toBeGreaterThan(0)
    expect(h.spawned).toEqual([])
    expect(h.sleeps).toEqual([])
    expect(h.probes).toHaveLength(2)
    expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
    // Only read-only status probes (docker info) may run on this path.
    expect(h.exec.every((call) => call.args[0] === 'info')).toBe(true)
    expect(await h.service.status()).toMatchObject({ state: 'ready' })

    // Without a Docker CLI the endpoint is still reported ready.
    const degraded = makeHarness({ _findDocker: () => ({}) })
    degraded.state.port = () => true
    const second = await degraded.service.start()
    expect(second).toMatchObject({
      ok: true,
      message: '本地 RAG 已就绪',
      status: {
        state: 'ready',
        listening: true,
        docker: { engineReady: false },
      },
    })
    expect(degraded.exec).toEqual([])
    expect(degraded.spawned).toEqual([])
    expect(degraded.sleeps).toEqual([])
  })

  test('fails with actionable install hints when the package is missing and never starts Docker or RAG', async () => {
    const h = makeHarness({ _findPackage: () => undefined })
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.status).toMatchObject({
      state: 'unavailable',
      listening: false,
      pkg: { installed: false },
    })
    expect(result.message).toContain('未找到本地 RAG 程序')
    expect(result.message).toContain('D:\\fpe-rag')
    expect(result.message).toContain('FPE_RAG_HOME')
    expect(result.message).toContain('FPE_RAG_EXE')
    expect(result.log.join('\n')).toContain('D:\\fpe-rag')
    expect(result.log.join('\n')).toMatch(/FPE_RAG_HOME|FPE_RAG_EXE/)
    expect(h.spawned).toEqual([])
    expect(h.sleeps).toEqual([])
    expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
    expect(h.exec.every((call) => call.args[0] === 'info')).toBe(true)
    expect(h.probes).toHaveLength(2)
  })
})

describe('start: compose quick start', () => {
  test('launches Docker Desktop once, waits for the engine, runs docker compose up -d, then resolves when 8080 listens', async () => {
    const h = makeHarness()
    h.state.dockerReady = false
    h.hooks.onSpawn = () => {
      h.state.dockerReady = true
    }
    h.state.port = (call) => call >= 3
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(result.message).toBe('本地 RAG 已就绪')
    expect(result.status).toMatchObject({
      port: 8080,
      endpoint: RAG_ENDPOINT,
      listening: true,
      state: 'ready',
      message: '本地 RAG 已就绪',
      docker: {
        cliPath: DOCKER.cliPath,
        desktopPath: DOCKER.desktopPath,
        engineReady: true,
      },
      pkg: { installed: true, home: PKG.home, cliPath: PKG.cliPath },
    })

    expect(h.spawned).toHaveLength(1)
    expect(h.spawned[0]).toMatchObject({
      file: DOCKER.desktopPath,
      args: [],
    })
    expect(h.spawned[0].options).toMatchObject({
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })

    const composeCalls = h.exec.filter((call) => call.args[0] === 'compose')
    expect(composeCalls).toHaveLength(1)
    const compose = composeCalls[0]
    expect(compose.file).toBe(DOCKER.cliPath)
    expect(compose.args).toEqual([
      'compose',
      '-f',
      COMPOSE.composeFile,
      '--env-file',
      COMPOSE.envFile,
      'up',
      '-d',
    ])
    expect(compose.options.cwd).toBe(COMPOSE.configDir)
    expect(compose.options.timeoutMs).toBe(60_000)
    expect(compose.options.signal).toBeInstanceOf(AbortSignal)
    expect(compose.options.onOutput).toBeTypeOf('function')
    const composeEnv = compose.options.env!
    expect(composeEnv.PATH).toBe(
      [dirname(DOCKER.cliPath!), 'C:\\Windows\\System32'].join(delimiter),
    )
    expect(composeEnv.REGION).toBe('rag-test')
    expect(composeEnv.PYTHONUTF8).toBeUndefined()
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)

    const dockerInfo = h.exec.find((call) => call.args[0] === 'info')!
    expect(dockerInfo.file).toBe(DOCKER.cliPath)
    expect(dockerInfo.args).toEqual(['info', '--format', '{{.ServerVersion}}'])
    expect(dockerInfo.options.timeoutMs).toBe(4000)

    expect(h.sleeps).toEqual([2000, 1000, 1000])
    expect(h.probes).toHaveLength(4)
    expect(
      h.probes.every(
        (probe) =>
          probe.port === 8080 &&
          probe.host === '127.0.0.1' &&
          probe.timeoutMs === 800,
      ),
    ).toBe(true)
    expectOrder(h.events, [
      'probe:1',
      'docker-info',
      'spawn-desktop',
      'sleep:2000',
      'docker-info',
      'compose-up',
      'sleep:1000',
      'probe:2',
      'sleep:1000',
      'probe:3',
      'probe:4',
    ])
    expect(result.log).toContain('[+] Running 2/2')
    expect(
      result.log.some((line) => line.includes('Container amd-rag Started')),
    ).toBe(true)
    expect(result.log).toContain('Docker Compose 已提交启动（up -d）')
    expect(result.log).toContain('127.0.0.1:8080 已开始监听')
    expect(result.log.some((line) => line.includes('Docker Desktop'))).toBe(
      true,
    )
    expect(result.log.every((line) => typeof line === 'string')).toBe(true)
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(result.log.join('\n')).not.toContain(SECRET)

    h.service.close()
    expect(h.spawned).toHaveLength(1)
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toHaveLength(1)
  })

  test('skips Docker Desktop when the engine is ready and omits --env-file when there is no .env', async () => {
    const compose: RagComposeConfig = {
      configDir: 'C:\\rag-config',
      composeFile: 'C:\\rag-config\\docker-compose.yaml',
    }
    const h = makeHarness({ _findCompose: () => compose })
    h.state.port = (call) => call >= 2
    h.state.compose = async () => ({
      code: 0,
      stdout: 'Container rag Started\n',
      stderr: 'compose warning\n',
    })
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(h.spawned).toEqual([])
    const composeCalls = h.exec.filter((call) => call.args[0] === 'compose')
    expect(composeCalls).toHaveLength(1)
    expect(composeCalls[0].args).toEqual([
      'compose',
      '-f',
      compose.composeFile,
      'up',
      '-d',
    ])
    expect(composeCalls[0].options.cwd).toBe(compose.configDir)
    expect(result.log).toContain('Container rag Started')
    expect(result.log).toContain('compose warning')
    expect(
      result.log.filter((line) => line === 'compose warning'),
    ).toHaveLength(1)
    expect(result.log.some((line) => line.includes('未找到 .env'))).toBe(true)
    expect(
      result.log.some((line) => line.includes('未找到 Docker Compose 配置')),
    ).toBe(false)
    expect(h.sleeps).toEqual([1000])
    expect(h.probes).toHaveLength(3)
    expectOrder(h.events, [
      'docker-info',
      'compose-up',
      'sleep:1000',
      'probe:2',
      'probe:3',
    ])
    expect(result.status.state).toBe('ready')
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
  })

  test('fails with the last compose output when docker compose exits non-zero', async () => {
    const h = makeHarness()
    h.state.compose = (options) => {
      options.onOutput?.('\u001b[31mError response from daemon\u001b[0m\n')
      options.onOutput?.(
        'Bind for 127.0.0.1:8080 failed: port is already allocated\n',
      )
      return Promise.resolve({ code: 1, stdout: '', stderr: '' })
    }
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Docker Compose 启动失败')
    expect(result.message).toContain('Error response from daemon')
    expect(result.message).toContain('port is already allocated')
    expect(result.status).toMatchObject({ listening: false, state: 'stopped' })
    expect(result.log).toContain('Error response from daemon')
    const lastLine = 'Bind for 127.0.0.1:8080 failed: port is already allocated'
    expect(result.log).toContain(lastLine)
    expect(result.log.filter((line) => line === lastLine)).toHaveLength(1)
    expect(
      result.log.some(
        (line) => line.includes('\u001b') || line.includes('[31m'),
      ),
    ).toBe(false)
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toHaveLength(1)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
    expect(h.sleeps).toEqual([])
    expect(h.probes).toHaveLength(2)
  })

  test('reports compose timeouts and launcher errors as failed results with refreshed status', async () => {
    const timed = makeHarness({ _composeTimeoutMs: 50 })
    timed.state.compose = async () => ({
      code: null,
      stdout: 'partial output\n',
      stderr: '',
      timedOut: true,
      error: '执行超时',
    })
    const first = await timed.service.start()
    expect(first.ok).toBe(false)
    expect(first.message).toContain('Docker Compose 启动超时')
    expect(first.message).toContain('partial output')
    expect(first.message).toContain('Docker Desktop')
    expect(first.message).toContain('稍后重试')
    expect(first.status).toMatchObject({ listening: false, state: 'stopped' })
    expect(first.log).toContain('partial output')
    expect(first.log.join('\n')).toContain('Docker Compose 启动超时')
    expect(
      timed.exec.find((call) => call.args[0] === 'compose')!.options.timeoutMs,
    ).toBe(50)
    expect(timed.sleeps).toEqual([])
    expect(timed.probes).toHaveLength(2)

    const rejected = makeHarness()
    rejected.state.compose = async () => {
      throw new Error('spawn docker ENOENT')
    }
    const second = await rejected.service.start()
    expect(second.ok).toBe(false)
    expect(second.message).toContain('Docker Compose 启动失败')
    expect(second.message).toContain('spawn docker ENOENT')
    expect(second.status.listening).toBe(false)
    expect(second.log.join('\n')).toContain('spawn docker ENOENT')
    expect(second.log.some((line) => line.includes('启动失败'))).toBe(true)
    expect(second.log.join('\n')).not.toContain(SECRET)
  })

  test('polls 8080 every second for up to 180 seconds by default and returns captured logs when never ready', async () => {
    const h = makeHarness()
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('本地 RAG 启动超时')
    expect(result.message).toContain('180 秒')
    expect(result.message).toContain('首次导入')
    expect(result.message).toContain('Docker Desktop')
    expect(result.message).toContain('稍后重试')
    expect(result.status).toMatchObject({ listening: false, state: 'stopped' })
    expect(h.sleeps).toHaveLength(180)
    expect(h.sleeps.every((ms) => ms === 1000)).toBe(true)
    expect(h.probes).toHaveLength(182)
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toHaveLength(1)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
    expect(h.spawned).toEqual([])
    expect(result.log).toContain('Docker Compose 已提交启动（up -d）')
    expect(result.log).toContain('[+] Running 2/2')
    expect(result.log.some((line) => line.includes('首次导入'))).toBe(true)
    expect(result.log.some((line) => line.includes('本地 RAG 启动超时'))).toBe(
      true,
    )
  })

  test('respects shortened listen timeouts and stays bounded when the injected clock is frozen', async () => {
    const advancing = makeHarness({ _listenWaitMs: 30, _listenPollMs: 10 })
    const first = await advancing.service.start()
    expect(first.ok).toBe(false)
    expect(first.message).toContain('30 毫秒')
    expect(advancing.sleeps).toEqual([10, 10, 10])
    expect(advancing.probes).toHaveLength(5)

    const frozen = makeHarness({
      _listenWaitMs: 30,
      _listenPollMs: 10,
      now: () => '2026-01-01T00:00:00.000Z',
    })
    const second = await frozen.service.start()
    expect(second.ok).toBe(false)
    expect(second.message).toContain('30 毫秒')
    expect(frozen.sleeps).toEqual([10, 10, 10])
    expect(frozen.probes).toHaveLength(5)
    expect(second.status.state).toBe('stopped')
  })
})

describe('start: CLI fallback when no compose config is found', () => {
  const noCompose = () => undefined

  test('runs amd-embedded-doc-search.exe start as a foreground child, does not wait for it to exit, and succeeds when 8080 listens', async () => {
    const h = makeHarness({ _findCompose: noCompose })
    h.state.port = (call) => call >= 3
    let settleCli!: (result: RagExecResult) => void
    const cliExit = new Promise<RagExecResult>((resolve) => {
      settleCli = resolve
    })
    h.state.cli = (options) => {
      options.onOutput?.('loading snapshot 1/3\n')
      options.onOutput?.('server ready on 8080\n')
      return cliExit
    }
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(result.message).toBe('本地 RAG 已就绪')
    expect(result.status).toMatchObject({ state: 'ready', listening: true })
    expect(h.spawned).toEqual([])
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toEqual([])
    const starts = h.exec.filter((call) => call.args[0] === 'start')
    expect(starts).toHaveLength(1)
    expect(starts[0].file).toBe(PKG.cliPath)
    expect(starts[0].args).toEqual(['start'])
    expect(starts[0].options.cwd).toBe(PKG.home)
    expect(starts[0].options.timeoutMs).toBeUndefined()
    expect(starts[0].options.signal).toBeInstanceOf(AbortSignal)
    expect(starts[0].options.signal?.aborted).toBe(false)
    const env = starts[0].options.env!
    expect(env.PATH).toBe(
      [dirname(DOCKER.cliPath!), 'C:\\Windows\\System32'].join(delimiter),
    )
    expect(env.PYTHONUTF8).toBe('1')
    expect(env.PYTHONIOENCODING).toBe('utf-8')
    expect(env.NO_COLOR).toBe('1')
    expect(env.REGION).toBe('rag-test')
    expect(
      result.log.some(
        (line) =>
          line.includes('未找到 Docker Compose 配置') && line.includes('回退'),
      ),
    ).toBe(true)
    expect(result.log.some((line) => line.includes('后台保持运行'))).toBe(true)
    expect(result.log).toContain('loading snapshot 1/3')
    expect(result.log).toContain('server ready on 8080')
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(result.log.join('\n')).not.toContain(SECRET)
    expect(h.sleeps).toEqual([1000, 1000])
    expect(h.probes).toHaveLength(4)

    h.service.close()
    expect(starts[0].options.signal?.aborted).toBe(true)
    settleCli({ code: 0, stdout: '', stderr: '' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)
  })

  test('keeps polling after the CLI exits with code 0, capturing returned stdout and stderr once', async () => {
    const h = makeHarness({ _findCompose: noCompose })
    h.state.port = (call) => call >= 3
    h.state.cli = async () => ({
      code: 0,
      stdout: 'daemon started\n',
      stderr: 'warning: first import\n',
    })
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(h.spawned).toEqual([])
    expect(h.sleeps).toEqual([1000, 1000])
    expect(h.probes).toHaveLength(4)
    expectOrder(h.events, [
      'probe:1',
      'docker-info',
      'cli-start',
      'sleep:1000',
      'probe:2',
      'sleep:1000',
      'probe:3',
      'probe:4',
    ])
    expect(result.log).toContain('daemon started')
    expect(result.log).toContain('warning: first import')
    expect(result.log.filter((line) => line === 'daemon started')).toHaveLength(
      1,
    )
    expect(
      result.log.filter((line) => line === 'warning: first import'),
    ).toHaveLength(1)
    expect(result.log.some((line) => line.includes('退出码 0'))).toBe(true)
    expect(result.status.state).toBe('ready')
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toEqual([])
  })

  test('fails fast with the last CLI lines on a non-zero exit and never invokes configure', async () => {
    const h = makeHarness({ _findCompose: noCompose })
    h.state.cli = (options) => {
      options.onOutput?.('\u001b[33m尚未完成配置\u001b[0m\n')
      options.onOutput?.(
        '请先运行 amd-embedded-doc-search.exe configure --start\r\n',
      )
      return Promise.resolve({ code: 2, stdout: '', stderr: '' })
    }
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('本地 RAG 启动失败')
    expect(result.message).toContain(
      '请先运行 amd-embedded-doc-search.exe configure --start',
    )
    expect(result.message).not.toContain('本地 RAG 已就绪')
    expect(result.status).toMatchObject({
      listening: false,
      state: 'stopped',
      pkg: { installed: true },
      docker: { engineReady: true },
    })
    expect(result.log).toContain('尚未完成配置')
    expect(result.log).toContain(
      '请先运行 amd-embedded-doc-search.exe configure --start',
    )
    expect(
      result.log.filter(
        (line) =>
          line === '请先运行 amd-embedded-doc-search.exe configure --start',
      ),
    ).toHaveLength(1)
    expect(
      result.log.some(
        (line) => line.includes('\u001b') || line.includes('[33m'),
      ),
    ).toBe(false)
    const commands = h.exec.map((call) => call.args[0])
    expect(commands.filter((arg) => arg === 'start')).toHaveLength(1)
    expect(commands).not.toContain('configure')
    expect(commands).not.toContain('compose')
    expect(h.probes).toHaveLength(2)
    expect(h.sleeps).toEqual([1000])
    expect(h.spawned).toEqual([])
  })

  test('turns rejected runners and spawn errors into failed results instead of throwing', async () => {
    const rejects = makeHarness({ _findCompose: noCompose })
    rejects.state.cli = async () => {
      throw new Error('spawn amd-embedded-doc-search.exe ENOENT')
    }
    const first = await rejects.service.start()
    expect(first.ok).toBe(false)
    expect(first.message).toContain('本地 RAG 启动失败')
    expect(first.message).toContain('ENOENT')
    expect(first.status.state).toBe('stopped')
    expect(first.log.join('\n')).toContain('ENOENT')
    expect(
      rejects.exec.filter((call) => call.args[0] === 'start'),
    ).toHaveLength(1)

    const errored = makeHarness({ _findCompose: noCompose })
    errored.state.cli = async () => ({
      code: null,
      stdout: '',
      stderr: '',
      error: 'spawn EACCES',
    })
    const second = await errored.service.start()
    expect(second.ok).toBe(false)
    expect(second.message).toContain('EACCES')
    expect(second.status.listening).toBe(false)
    expect(second.log.join('\n')).toContain('EACCES')
    expect(
      errored.exec.filter((call) => call.args[0] === 'start'),
    ).toHaveLength(1)
  })

  test('a hung foreground CLI times out with streamed logs and the returned result is not changed later', async () => {
    const h = makeHarness({
      _findCompose: noCompose,
      _listenWaitMs: 20,
      _listenPollMs: 10,
    })
    let finish!: (result: RagExecResult) => void
    const cliRun = new Promise<RagExecResult>((resolve) => {
      finish = resolve
    })
    h.state.cli = (options) => {
      options.onOutput?.('booting model weights\n')
      return cliRun
    }
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('本地 RAG 启动超时')
    expect(result.message).toContain('20 毫秒')
    expect(result.log).toContain('booting model weights')
    expect(h.sleeps).toEqual([10, 10])
    expect(h.probes).toHaveLength(4)
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toEqual([])

    const snapshot = JSON.stringify(result)
    finish({ code: 0, stdout: 'late output\n', stderr: '' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(JSON.stringify(result)).toBe(snapshot)
    expect(result.log.join('\n')).not.toContain('late output')
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)
  })
})

describe('start: Docker Desktop management', () => {
  test('fails cleanly when neither a useful Docker CLI nor a reachable engine is available', async () => {
    const h = makeHarness({
      _findDocker: () => ({ desktopPath: DOCKER.desktopPath }),
    })
    h.state.dockerReady = false
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Docker CLI')
    expect(result.status).toMatchObject({
      state: 'stopped',
      listening: false,
      docker: { desktopPath: DOCKER.desktopPath, engineReady: false },
    })
    expect('cliPath' in result.status.docker).toBe(false)
    expect(result.log.join('\n')).toContain('Docker CLI')
    expect(h.spawned).toEqual([])
    expect(h.exec).toEqual([])
    expect(h.sleeps).toEqual([])
    expect(h.probes).toHaveLength(2)
  })

  test('fails cleanly when Docker Desktop is missing and the engine is not ready', async () => {
    const h = makeHarness({ _findDocker: () => ({ cliPath: DOCKER.cliPath }) })
    h.state.dockerReady = false
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Docker 引擎未就绪')
    expect(result.message).toContain('未找到 Docker Desktop')
    expect(result.status.state).toBe('stopped')
    expect(result.status.docker).toEqual({
      cliPath: DOCKER.cliPath,
      engineReady: false,
    })
    expect(h.spawned).toEqual([])
    expect(h.sleeps).toEqual([])
    expect(h.exec.filter((call) => call.args[0] === 'info')).toHaveLength(2)
    expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
  })

  test('launches Docker Desktop at most once, polls the engine and fails after the bounded wait', async () => {
    const h = makeHarness({ _dockerWaitMs: 30, _dockerPollMs: 10 })
    h.state.dockerReady = false
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Docker 引擎未就绪')
    expect(result.message).toMatch(/Docker Desktop|稍后重试/)
    expect(result.status).toMatchObject({
      state: 'stopped',
      listening: false,
      docker: { engineReady: false },
    })
    expect(result.status.message).toContain('Docker')
    expect(h.spawned).toHaveLength(1)
    expect(h.spawned[0].file).toBe(DOCKER.desktopPath)
    expect(h.spawned[0].args).toEqual([])
    expect(h.spawned[0].options).toMatchObject({
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    expect(h.sleeps).toEqual([10, 10, 10])
    expect(h.exec.filter((call) => call.args[0] === 'info')).toHaveLength(5)
    expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
    expect(h.probes).toHaveLength(2)
    expect(
      result.log.some(
        (line) =>
          line.includes('正在启动 Docker Desktop') ||
          line.includes('Docker 引擎未就绪（已等待'),
      ),
    ).toBe(true)
  })

  test('reports a Docker Desktop launch failure without polling or starting RAG', async () => {
    const h = makeHarness({ _spawnDetached: () => false })
    h.state.dockerReady = false
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('无法启动 Docker Desktop')
    expect(result.log.join('\n')).toContain('无法启动 Docker Desktop')
    expect(result.status.state).toBe('stopped')
    expect(h.sleeps).toEqual([])
    expect(h.exec.filter((call) => call.args[0] === 'info')).toHaveLength(2)
    expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)

    const throwing = makeHarness({
      _spawnDetached: () => {
        throw new Error('spawn failed')
      },
    })
    throwing.state.dockerReady = false
    const second = await throwing.service.start()
    expect(second.ok).toBe(false)
    expect(second.message).toContain('无法启动 Docker Desktop')
    expect(second.status.listening).toBe(false)
  })
})

describe('start: concurrency, close and logs', () => {
  test('concurrent start calls share one in-flight promise, status reports starting, and compose runs once', async () => {
    const h = makeHarness()
    h.state.port = (call) => call >= 3
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let gateReached!: () => void
    const reached = new Promise<void>((resolve) => {
      gateReached = resolve
    })
    h.hooks.onSleep = async (_ms, call) => {
      if (call === 1) {
        gateReached()
        await gate
      }
    }
    const first = h.service.start()
    const second = h.service.start()
    const third = h.service.start()
    expect(second).toBe(first)
    expect(third).toBe(first)
    await reached

    const during = await h.service.status()
    expect(during).toMatchObject({
      port: 8080,
      endpoint: RAG_ENDPOINT,
      listening: false,
      state: 'starting',
      docker: {
        cliPath: DOCKER.cliPath,
        desktopPath: DOCKER.desktopPath,
        engineReady: true,
      },
      pkg: { installed: true, home: PKG.home, cliPath: PKG.cliPath },
    })
    expect(during.message).toContain('正在')
    let settled = false
    void first.then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)

    // The first run is parked on its first port-wait sleep after compose up -d.
    expect(h.sleeps).toEqual([1000])
    expect(h.probes).toHaveLength(1)
    expect(h.spawned).toEqual([])
    expect(h.exec.filter((call) => call.args[0] === 'info')).toHaveLength(1)
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toHaveLength(1)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)

    releaseGate()
    const [r1, r2, r3] = await Promise.all([first, second, third])
    expect(r1).toBe(r2)
    expect(r2).toBe(r3)
    expect(r1).toMatchObject({
      ok: true,
      message: '本地 RAG 已就绪',
      status: { state: 'ready', listening: true },
    })
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toHaveLength(1)
    expect(h.sleeps).toEqual([1000, 1000])
    expect(h.probes).toHaveLength(4)

    const after = await h.service.status()
    expect(after).toMatchObject({ state: 'ready', listening: true })
    const next = await h.service.start()
    expect(next).not.toBe(r1)
    expect(next.ok).toBe(true)
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toHaveLength(1)
    expect(h.spawned).toEqual([])
  })

  test('close aborts an in-flight wait, clears its timer and prevents later starts without touching containers', async () => {
    vi.useFakeTimers()
    const h = makeHarness({ _sleep: undefined, now: undefined })
    h.state.dockerReady = false
    try {
      const pending = h.service.start()
      for (let i = 0; i < 30 && vi.getTimerCount() === 0; i++)
        await vi.advanceTimersByTimeAsync(0)
      expect(h.spawned).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(1)

      h.service.close()
      const result = await pending
      expect(result.ok).toBe(false)
      expect(result.message).toContain('已关闭')
      expect(result.status.listening).toBe(false)
      expect(result.status.message).toContain('已关闭')
      expect(vi.getTimerCount()).toBe(0)
      expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
      expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
      expect(h.spawned).toHaveLength(1)

      const execBefore = h.exec.length
      const probesBefore = h.probes.length
      const after = await h.service.start()
      expect(after.ok).toBe(false)
      expect(after.message).toContain('已关闭')
      expect(h.exec).toHaveLength(execBefore)
      expect(h.probes).toHaveLength(probesBefore)
      expect(h.spawned).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test('close cancels an in-flight wait without signalling the long-running CLI child', async () => {
    const h = makeHarness({
      _findCompose: () => undefined,
      _listenWaitMs: 5_000,
      _listenPollMs: 1_000,
    })
    h.state.port = (call) => call >= 2
    let cliOptions: RagExecOptions | undefined
    h.state.cli = (options) => {
      cliOptions = options
      options.onOutput?.('started in foreground\n')
      return new Promise<RagExecResult>(() => {})
    }
    let reached!: () => void
    const atSleep = new Promise<void>((resolve) => {
      reached = resolve
    })
    h.hooks.onSleep = async (_ms, call, signal) => {
      if (call !== 1) return
      reached()
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    }
    const pending = h.service.start()
    await atSleep
    expect(cliOptions).toBeDefined()
    expect(cliOptions!.signal).toBeInstanceOf(AbortSignal)
    expect(cliOptions!.timeoutMs).toBeUndefined()
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)
    expect(h.spawned).toEqual([])

    h.service.close()
    const result = await pending
    expect(result.ok).toBe(false)
    expect(result.message).toContain('已关闭')
    expect(result.status).toMatchObject({ listening: false, state: 'stopped' })
    expect(result.status.message).toContain('已关闭')
    expect(result.log).toContain('started in foreground')
    expect(cliOptions!.signal?.aborted ?? false).toBe(true)
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)

    const after = await h.service.start()
    expect(after.ok).toBe(false)
    expect(after.message).toContain('已关闭')
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)
  })

  test('keeps only the newest bounded tail of merged compose output and strips ANSI escapes', async () => {
    const h = makeHarness()
    h.state.port = (call) => call >= 2
    h.state.compose = (options) => {
      let output = ''
      for (let i = 0; i < 260; i++)
        output += `compose-${String(i).padStart(3, '0')} ${'x'.repeat(24)}\n`
      options.onOutput?.(output)
      options.onOutput?.('\u001b[31m红色错误\u001b[0m\n')
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    }
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(result.log.length).toBeLessThanOrEqual(200)
    expect(
      Buffer.byteLength(result.log.join('\n'), 'utf8'),
    ).toBeLessThanOrEqual(8 * 1024)
    const joined = result.log.join('\n')
    expect(joined).toContain('compose-259')
    expect(joined).not.toContain('compose-000')
    expect(result.log).toContain('红色错误')
    expect(result.log.some((line) => line.includes('红色错误'))).toBe(true)
    expect(
      result.log.some(
        (line) => line.includes('\u001b') || line.includes('[31m'),
      ),
    ).toBe(false)
    expect(
      result.log.some((line) => line === '127.0.0.1:8080 已开始监听'),
    ).toBe(true)
  })

  test('keeps the log byte-bounded and valid UTF-8 when a single output line is huge', async () => {
    const h = makeHarness()
    h.state.port = (call) => call >= 2
    h.state.compose = (options) => {
      options.onOutput?.('prefix ' + '汉'.repeat(6000) + '\n')
      options.onOutput?.('after\n')
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    }
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(
      Buffer.byteLength(result.log.join('\n'), 'utf8'),
    ).toBeLessThanOrEqual(8 * 1024)
    expect(result.log.join('\n')).not.toContain('\uFFFD')
    expect(result.log.length).toBeGreaterThan(0)
    expect(result.log.some((line) => line.includes('after'))).toBe(true)
  })
})

describe('package, compose and Docker discovery', () => {
  test('default package roots put the checked-out workspace rag directory before D:\\fpe-rag', () => {
    expect(DEFAULT_RAG_ROOTS).toEqual([
      'D:\\fpe-rag\\qwen3-embedding-0.6b',
      'D:\\fpe-rag',
    ])
    expect(defaultRagRoots('D:\\work')).toEqual([
      join('D:\\work', 'rag', 'qwen3-embedding-0.6b'),
      join('D:\\work', 'rag'),
      'D:\\fpe-rag\\qwen3-embedding-0.6b',
      'D:\\fpe-rag',
    ])
  })

  test('discoverRagPackage finds rag/qwen3-embedding-0.6b and rag under cwd without env overrides', () => {
    const workspace = tempDir('fpe-rag-workspace-')
    const nested = installPackage(
      join(workspace, 'rag', 'qwen3-embedding-0.6b'),
    )
    expect(discoverRagPackage({ env: {}, cwd: workspace })).toEqual(nested)

    const directWorkspace = tempDir('fpe-rag-workspace-direct-')
    const direct = installPackage(join(directWorkspace, 'rag'))
    expect(discoverRagPackage({ env: {}, cwd: directWorkspace })).toEqual(
      direct,
    )
  })

  test('FPE_RAG_EXE has priority over FPE_RAG_HOME and default roots, and resolves relative to cwd', () => {
    const dir = tempDir('fpe-rag-exe-')
    const direct = installPackage(join(dir, 'direct-package'))
    const home = installPackage(join(dir, 'home-package'))
    const root = installPackage(join(dir, 'root-package'))
    expect(
      discoverRagPackage({
        env: { FPE_RAG_EXE: direct.cliPath, FPE_RAG_HOME: home.home },
        cwd: dir,
        roots: [root.home],
      }),
    ).toEqual(direct)
    expect(
      discoverRagPackage({
        env: { FPE_RAG_EXE: join('direct-package', RAG_EXE_NAME) },
        cwd: dir,
        roots: [root.home],
      }),
    ).toEqual(direct)
  })

  test('FPE_RAG_HOME searches its own directory and direct children only, with no silent fallback', () => {
    const dir = tempDir('fpe-rag-home-')
    const directHome = join(dir, 'direct-home')
    const direct = installPackage(directHome)
    expect(
      discoverRagPackage({ env: { FPE_RAG_HOME: directHome }, cwd: dir }),
    ).toEqual(direct)

    const parent = join(dir, 'parent')
    const nested = installPackage(join(parent, 'qwen3-embedding-0.6b'))
    expect(
      discoverRagPackage({ env: { FPE_RAG_HOME: parent }, cwd: dir }),
    ).toEqual(nested)

    const deeperParent = join(dir, 'deeper-parent')
    mkdirSync(deeperParent, { recursive: true })
    installPackage(join(deeperParent, 'one', 'two'))
    const fallback = installPackage(join(dir, 'fallback-root'))
    expect(
      discoverRagPackage({
        env: { FPE_RAG_HOME: deeperParent },
        cwd: dir,
        roots: [fallback.home],
      }),
    ).toBeUndefined()
    // A workspace rag package exists (dir/rag), but an explicit bad
    // FPE_RAG_HOME must not silently fall back to it.
    installPackage(join(dir, 'rag'))
    expect(
      discoverRagPackage({
        env: { FPE_RAG_HOME: join(dir, 'missing-home') },
        cwd: dir,
      }),
    ).toBeUndefined()
    expect(
      discoverRagPackage({
        env: { FPE_RAG_HOME: '   ' },
        cwd: dir,
        roots: [fallback.home],
      }),
    ).toEqual(fallback)
  })

  test('root scanning checks the root, then direct child directories in sorted order, never deeper', () => {
    const dir = tempDir('fpe-rag-roots-')

    const rootA = join(dir, 'case-a', 'qwen3-embedding-0.6b')
    const rootB = join(dir, 'case-a', 'fpe-rag')
    const a = installPackage(rootA)
    installPackage(rootB)
    expect(
      discoverRagPackage({ env: {}, cwd: dir, roots: [rootA, rootB] }),
    ).toEqual(a)
    // A root without its own executable still finds the package in a direct
    // child directory (the D:\fpe-rag\qwen3-embedding-0.6b layout).
    const parentRoot = join(dir, 'case-e', 'fpe-rag')
    const childPackage = installPackage(
      join(parentRoot, 'qwen3-embedding-0.6b'),
    )
    expect(
      discoverRagPackage({ env: {}, cwd: dir, roots: [parentRoot] }),
    ).toEqual(childPackage)

    const rootEmpty = join(dir, 'case-b', 'qwen3-embedding-0.6b')
    const rootDirect = join(dir, 'case-b', 'fpe-rag')
    mkdirSync(rootEmpty, { recursive: true })
    const b = installPackage(rootDirect)
    expect(
      discoverRagPackage({ env: {}, cwd: dir, roots: [rootEmpty, rootDirect] }),
    ).toEqual(b)

    const rootC = join(dir, 'case-c')
    installPackage(join(rootC, 'z-package'))
    const aChild = installPackage(join(rootC, 'a-package'))
    expect(discoverRagPackage({ env: {}, cwd: dir, roots: [rootC] })).toEqual(
      aChild,
    )

    const rootD = join(dir, 'case-d')
    installPackage(join(rootD, 'one', 'two'))
    expect(
      discoverRagPackage({ env: {}, cwd: dir, roots: [rootD] }),
    ).toBeUndefined()
  })

  test('compose discovery honours FPE_RAG_CONFIG_DIR, resolves it relative to cwd and prefers docker-compose.yaml', () => {
    const dir = tempDir('fpe-rag-compose-env-')
    const explicitDir = join(dir, 'configured')
    const expected = makeComposeDir(explicitDir)
    makeComposeDir(explicitDir, 'compose.yaml')
    expect(
      discoverRagCompose({
        env: { FPE_RAG_CONFIG_DIR: 'configured' },
        cwd: dir,
        homeDir: join(dir, 'home'),
      }),
    ).toEqual(expected)

    const local = join(dir, 'local')
    makeComposeDir(join(local, 'amd-embedded-doc-search-someone'))
    // An explicit but invalid FPE_RAG_CONFIG_DIR does not silently fall back.
    expect(
      discoverRagCompose({
        env: { FPE_RAG_CONFIG_DIR: join(dir, 'missing'), LOCALAPPDATA: local },
        cwd: dir,
        homeDir: join(dir, 'home'),
      }),
    ).toBeUndefined()
    expect(
      discoverRagCompose({
        env: { FPE_RAG_CONFIG_DIR: explicitDir },
        cwd: dir,
        homeDir: join(dir, 'home'),
      }),
    ).toEqual(expected)
  })

  test('compose discovery scans LOCALAPPDATA/amd-embedded-doc-search-* and prefers a directory with .env', () => {
    const dir = tempDir('fpe-rag-compose-local-')
    const local = join(dir, 'Local')
    const home = join(dir, 'home')
    const a = makeComposeDir(
      join(local, 'amd-embedded-doc-search-alice'),
      'docker-compose.yaml',
      false,
    )
    makeComposeDir(join(local, 'unrelated'), 'docker-compose.yaml', true)
    expect(
      discoverRagCompose({
        env: { LOCALAPPDATA: local },
        cwd: dir,
        homeDir: home,
      }),
    ).toEqual(a)

    const b = makeComposeDir(join(local, 'amd-embedded-doc-search-bob'))
    expect(
      discoverRagCompose({
        env: { LOCALAPPDATA: local },
        cwd: dir,
        homeDir: home,
      }),
    ).toEqual(b)

    // Missing LOCALAPPDATA falls back to <homeDir>/AppData/Local and accepts compose.yaml.
    const fallbackHome = join(dir, 'fallback-home')
    const c = makeComposeDir(
      join(fallbackHome, 'AppData', 'Local', 'amd-embedded-doc-search-user'),
      'compose.yaml',
      false,
    )
    expect(
      discoverRagCompose({ env: {}, cwd: dir, homeDir: fallbackHome }),
    ).toEqual(c)
    expect(
      discoverRagCompose({
        env: { LOCALAPPDATA: join(dir, 'empty-local') },
        cwd: dir,
        homeDir: home,
      }),
    ).toBeUndefined()
  })

  test('compose discovery accepts localAppData as a root or directly as the config directory', () => {
    const dir = tempDir('fpe-rag-compose-option-')
    const local = join(dir, 'custom-local')
    const x = makeComposeDir(
      join(local, 'amd-embedded-doc-search-x'),
      'docker-compose.yml',
      false,
    )
    expect(
      discoverRagCompose({
        env: {},
        cwd: dir,
        homeDir: join(dir, 'home'),
        localAppData: local,
      }),
    ).toEqual(x)
    expect(
      discoverRagCompose({
        env: {},
        cwd: dir,
        homeDir: join(dir, 'home'),
        localAppData: x.configDir,
      }),
    ).toEqual(x)
    expect(
      discoverRagCompose({
        env: {},
        cwd: dir,
        homeDir: join(dir, 'home'),
        localAppData: join(local, 'missing'),
      }),
    ).toBeUndefined()
  })

  test('discoverDockerPaths prefers PATH, then the per-user Docker Desktop install location, and omits missing paths', () => {
    const home = tempDir('fpe-rag-docker-home-')
    const install = join(home, 'AppData', 'Local', 'Programs', 'DockerDesktop')
    mkdirSync(join(install, 'resources', 'bin'), { recursive: true })
    const knownCli = join(install, 'resources', 'bin', 'docker.exe')
    const knownDesktop = join(install, 'Docker Desktop.exe')
    writeFileSync(knownCli, 'stub')
    writeFileSync(knownDesktop, 'stub')
    expect(discoverDockerPaths({ env: {}, homeDir: home, cwd: home })).toEqual({
      cliPath: knownCli,
      desktopPath: knownDesktop,
    })

    const bin = join(home, 'custom-bin')
    mkdirSync(bin, { recursive: true })
    const dockerName = process.platform === 'win32' ? 'docker.exe' : 'docker'
    const pathCli = join(bin, dockerName)
    writeFileSync(pathCli, 'stub')
    const found = discoverDockerPaths({
      env: { Path: bin },
      homeDir: home,
      cwd: home,
    })
    expect(found.cliPath).toBe(pathCli)
    expect(found.desktopPath).toBe(knownDesktop)

    const emptyHome = join(home, 'no-docker-here')
    mkdirSync(emptyHome, { recursive: true })
    expect(
      discoverDockerPaths({
        env: { PATH: '' },
        homeDir: emptyHome,
        cwd: emptyHome,
      }),
    ).toEqual({})
  })
})

describe('start: end-to-end discovery with injected process boundaries', () => {
  test('uses real package and LOCALAPPDATA compose discovery, then runs compose with PATH-prepended docker', async () => {
    const dir = tempDir('fpe-rag-e2e-discovery-')
    const pkg = installPackage(join(dir, 'qwen3-embedding-0.6b'))
    const local = join(dir, 'AppData', 'Local')
    const compose = makeComposeDir(join(local, 'amd-embedded-doc-search-15266'))
    const h = makeHarness({
      env: {
        PATH: '',
        FPE_RAG_HOME: dir,
        LOCALAPPDATA: local,
        API_TOKEN: SECRET,
      },
      _findPackage: undefined,
      _findCompose: undefined,
      _findDocker: () => DOCKER,
    })
    h.state.port = (call) => call >= 2
    h.state.compose = async () => ({ code: 0, stdout: '', stderr: '' })
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(result.message).toBe('本地 RAG 已就绪')
    expect(result.status.pkg).toEqual({
      installed: true,
      home: pkg.home,
      cliPath: pkg.cliPath,
    })
    const composeCall = h.exec.find((call) => call.args[0] === 'compose')!
    expect(composeCall.file).toBe(DOCKER.cliPath)
    expect(composeCall.args).toEqual([
      'compose',
      '-f',
      compose.composeFile,
      '--env-file',
      compose.envFile,
      'up',
      '-d',
    ])
    expect(composeCall.options.cwd).toBe(compose.configDir)
    expect(composeCall.options.env!.PATH).toBe(dirname(DOCKER.cliPath!))
    expect(composeCall.options.env!.LOCALAPPDATA).toBe(local)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
    expect(result.log.some((line) => line.includes('发现 Compose 配置'))).toBe(
      true,
    )
    expect(JSON.stringify(result)).not.toContain(SECRET)
  })

  test('surfaces an invalid FPE_RAG_CONFIG_DIR in the log and falls back to the package CLI', async () => {
    const dir = tempDir('fpe-rag-config-hint-')
    const emptyConfig = join(dir, 'empty-config')
    mkdirSync(emptyConfig, { recursive: true })
    const h = makeHarness({
      env: {
        PATH: '',
        FPE_RAG_CONFIG_DIR: emptyConfig,
        LOCALAPPDATA: join(dir, 'local-without-config'),
      },
      _findCompose: undefined,
      _findDocker: () => DOCKER,
    })
    h.state.port = (call) => call >= 2
    h.state.cli = async () => ({
      code: 0,
      stdout: 'cli fallback ready\n',
      stderr: '',
    })
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    const text = result.log.join('\n')
    expect(text).toContain('FPE_RAG_CONFIG_DIR')
    expect(text).toContain(emptyConfig)
    expect(text).toContain('回退')
    expect(text).toContain('cli fallback ready')
    expect(h.exec.filter((call) => call.args[0] === 'compose')).toEqual([])
    expect(h.exec.filter((call) => call.args[0] === 'start')).toHaveLength(1)
    const startCall = h.exec.find((call) => call.args[0] === 'start')!
    expect(startCall.file).toBe(PKG.cliPath)
    expect(startCall.options.env!.PYTHONUTF8).toBe('1')
  })

  test('state is unavailable with the FPE_RAG_EXE path when an explicit executable override does not exist', async () => {
    const dir = tempDir('fpe-rag-bad-exe-')
    const missingExe = join(dir, 'nope', RAG_EXE_NAME)
    const h = makeHarness({
      env: { PATH: '', FPE_RAG_EXE: missingExe },
      _findPackage: undefined,
    })
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.status).toMatchObject({
      state: 'unavailable',
      listening: false,
      pkg: { installed: false },
    })
    expect(result.message).toContain('FPE_RAG_EXE')
    expect(result.message).toContain(missingExe)
    expect(result.log.join('\n')).toContain(missingExe)
    expect(h.spawned).toEqual([])
    expect(h.sleeps).toEqual([])
    expect(h.exec.some((call) => call.args[0] === 'compose')).toBe(false)
    expect(h.exec.some((call) => call.args[0] === 'start')).toBe(false)
  })

  test('PATH containing a quoted directory still finds docker and the original cwd/environment is preserved', async () => {
    const dir = tempDir('fpe-rag-path-')
    const bin = join(dir, 'docker bin')
    mkdirSync(bin, { recursive: true })
    const dockerName = process.platform === 'win32' ? 'docker.exe' : 'docker'
    const dockerCli = join(bin, dockerName)
    writeFileSync(dockerCli, 'stub')
    const previousPath = process.env.PATH
    process.env.PATH = ''
    try {
      const h = makeHarness({
        env: {
          PATH: '"' + bin + '"' + delimiter + join(dir, 'other bin'),
          FPE_RAG_HOME: dir,
        },
        _findDocker: undefined,
        _findCompose: () => COMPOSE,
      })
      h.state.port = (call) => call >= 2
      const result = await h.service.start()
      expect(result.ok).toBe(true)
      const composeCall = h.exec.find((call) => call.args[0] === 'compose')!
      expect(composeCall.file).toBe(dockerCli)
      expect(composeCall.options.env!.PATH).toContain(bin)
    } finally {
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
    }
  })
})

describe('MCP readiness handshake', () => {
  test('keeps waiting after the TCP port opens until initialize succeeds', async () => {
    let calls = 0
    const h = makeHarness({
      _listenWaitMs: 5000,
      _listenPollMs: 1000,
      _probeMcp: async (signal) => {
        expect(signal?.aborted).toBe(false)
        calls++
        return calls >= 3
      },
    })
    h.state.port = (call) => call >= 2
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(result.message).toBe('本地 RAG 已就绪')
    expect(calls).toBe(3)
    expect(result.log).toContain('127.0.0.1:8080 已开始监听')
    expect(result.log).toContain('本地 RAG MCP 握手成功')
    expect(h.sleeps).toEqual([1000, 1000, 1000])
  })

  test('reports failure instead of ready when the handshake never succeeds', async () => {
    let calls = 0
    const h = makeHarness({
      _listenWaitMs: 3000,
      _listenPollMs: 1000,
      _probeMcp: async () => {
        calls++
        return false
      },
    })
    h.state.port = (call) => call >= 2
    const result = await h.service.start()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('MCP 未在')
    expect(result.status).toMatchObject({ state: 'starting', listening: true })
    expect(calls).toBeGreaterThan(1)
  })

  test('an already listening endpoint still requires a responsive MCP handshake', async () => {
    let calls = 0
    const h = makeHarness({
      _probeMcp: async () => {
        calls++
        return true
      },
    })
    h.state.port = () => true
    const result = await h.service.start()
    expect(result.ok).toBe(true)
    expect(result.message).toBe('本地 RAG 已就绪')
    expect(calls).toBe(1)
    expect(h.sleeps).toEqual([])
  })
})
