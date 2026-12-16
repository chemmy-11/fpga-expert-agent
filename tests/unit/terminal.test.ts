import { afterEach, expect, test } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createTerminalManager,
  type TerminalEvent,
  type TerminalManager,
} from '../../apps/server/src/terminal.ts'

const REAL_MCP_PY = 'D:\\vivado-mcp\\venv\\Scripts\\python.exe'
const REAL_MCP_CTL = 'D:\\vivado-mcp\\mcp_ctl.py'

// 假解释器：用 Node 代替 python 运行，避免测试触碰 Vivado；通过 FPE_VIVADO_MCP_PY
// 指向 process.execPath、FPE_VIVADO_MCP_CTL 指向本临时脚本即可验证 MCP 会话逻辑。
const FAKE_MCP = [
  'const args = process.argv.slice(2)',
  "const out = (line) => process.stdout.write(line + '\\n')",
  "const err = (line) => process.stderr.write(line + '\\n')",
  "out('pid=' + process.pid)",
  "out('args=' + JSON.stringify(args))",
  "err('err=' + JSON.stringify(args))",
  "out('你好-参数')",
  "if (args.includes('--slow')) {",
  "  out('slow-start')",
  "  setTimeout(() => { out('slow-done') }, 20000)",
  "} else if (args.includes('--fail')) {",
  "  out('before-fail')",
  '  process.exitCode = 4',
  '} else {',
  "  out('list-ok')",
  '}',
  '',
].join('\n')

const managers: TerminalManager[] = []
const tempDirs: string[] = []

function track(manager: TerminalManager): TerminalManager {
  managers.push(manager)
  return manager
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const manager of managers.splice(0)) {
    try {
      manager.closeAll()
    } catch {
      // 清理阶段忽略重复关闭。
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
    } catch {
      // Windows 偶尔会在子进程退出后短暂占用目录，清理失败不影响断言结论。
    }
  }
})

type StatusError = Error & { statusCode: number }

function expectErrorStatus(fn: () => unknown, statusCode: number): StatusError {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught, '应当同步抛出错误').toBeInstanceOf(Error)
  expect((caught as { statusCode?: number }).statusCode).toBe(statusCode)
  return caught as StatusError
}

async function waitUntil(
  check: () => boolean,
  timeoutMs: number,
  description: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (check()) return
    if (Date.now() >= deadline)
      throw new Error(`等待超时（${timeoutMs}ms）：${description}`)
    await delay(40)
  }
}

function outputText(manager: TerminalManager, id: string, after = 0): string {
  return manager
    .snapshot(id, after)
    .events.filter((event) => event.type === 'output')
    .map((event) => event.text ?? '')
    .join('')
}

async function waitForOutput(
  manager: TerminalManager,
  id: string,
  pattern: string | RegExp,
  after = 0,
  timeoutMs = 20000,
): Promise<string> {
  let text = ''
  await waitUntil(
    () => {
      text = outputText(manager, id, after)
      return typeof pattern === 'string'
        ? text.includes(pattern)
        : pattern.test(text)
    },
    timeoutMs,
    `终端输出匹配 ${String(pattern)}`,
  )
  return text
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function exitEvents(
  manager: TerminalManager,
  id: string,
  after = 0,
): TerminalEvent[] {
  return manager
    .snapshot(id, after)
    .events.filter((event) => event.type === 'exit')
}

async function waitMcpDone(
  manager: TerminalManager,
  id: string,
  after: number,
  timeoutMs = 15000,
): Promise<TerminalEvent> {
  let last: TerminalEvent | undefined
  await waitUntil(
    () => {
      const snapshot = manager.snapshot(id)
      const exits = exitEvents(manager, id, after)
      last = exits.at(-1)
      return !snapshot.busy && last !== undefined
    },
    timeoutMs,
    'MCP 调用完成并产生 exit 事件',
  )
  return last!
}

test('未知会话 id 的所有操作都返回 statusCode 404', () => {
  const manager = track(createTerminalManager())
  for (const call of [
    () => manager.snapshot('missing'),
    () => manager.snapshot('missing', 10),
    () => manager.input('missing', 'dir'),
    () => manager.interrupt('missing'),
    () => manager.close('missing'),
    () => manager.subscribe('missing', 0, () => {}),
  ]) {
    const error = expectErrorStatus(call, 404)
    expect(error.message.length).toBeGreaterThan(0)
  }
  expect(manager.list()).toEqual([])
  const create = manager.create as (kind: string) => unknown
  expectErrorStatus(() => create('bogus'), 400)
})

test('shell：持久 PowerShell 真正执行命令、UTF-8 中文可读并保留 cwd/变量，snapshot/after/subscribe 契约成立', async () => {
  const dir = makeTempDir('fpe-term-shell-')
  const manager = track(createTerminalManager({ cwd: dir }))
  const created = manager.create('shell')
  expect(created.kind).toBe('shell')
  expect(created.title).toBe('日常终端')
  expect(created.state).toBe('running')
  expect(created.busy).toBe(false)
  expect(created.cwd).toBe(dir)
  expect(created.id).toBeTruthy()
  expect(created.events.length).toBe(created.seq)
  expect(created.events[0]).toMatchObject({
    seq: 1,
    type: 'system',
    stream: 'system',
  })
  expect(created.createdAt).toBeTruthy()
  expect(created.updatedAt).toBeTruthy()

  const listed = manager.list()
  expect(listed).toHaveLength(1)
  expect(listed[0]).not.toHaveProperty('events')
  expect(listed[0]).toMatchObject({
    id: created.id,
    kind: 'shell',
    title: '日常终端',
    state: 'running',
    busy: false,
    cwd: dir,
  })

  const firstCommand = 'Write-Output "你好-$((Get-Location).Path)"'
  const accepted = manager.input(created.id, firstCommand)
  expect(accepted).toEqual({
    id: created.id,
    seq: manager.snapshot(created.id).seq,
    accepted: true,
  })
  const afterCreate = manager.snapshot(created.id, created.seq)
  expect(afterCreate.events.every((event) => event.seq > created.seq)).toBe(
    true,
  )
  expect(afterCreate.events[0]).toMatchObject({
    seq: created.seq + 1,
    type: 'input',
    text: `> ${firstCommand}`,
  })

  const firstOutput = await waitForOutput(
    manager,
    created.id,
    `你好-${dir}`,
    0,
    30000,
  )
  expect(firstOutput).not.toContain('浣犲ソ')
  const stdoutEvents = manager
    .snapshot(created.id)
    .events.filter(
      (event) => event.type === 'output' && event.stream === 'stdout',
    )
  expect(stdoutEvents.length).toBeGreaterThan(0)
  const seqs = manager.snapshot(created.id).events.map((event) => event.seq)
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
  expect(new Set(seqs).size).toBe(seqs.length)
  expect(seqs[0]).toBe(1)
  expect(seqs.at(-1)).toBe(manager.snapshot(created.id).seq)

  // 状态保留：同一 PowerShell 进程内 Set-Location 与变量赋值跨多条 input 生效。
  const beforeState = manager.snapshot(created.id).seq
  manager.input(created.id, `Set-Location '${dir}'; $fpeProbeVar = 40 + 2`)
  manager.input(
    created.id,
    'Write-Output "状态-$((Get-Location).Path)-$fpeProbeVar"',
  )
  await waitForOutput(manager, created.id, `状态-${dir}-42`, beforeState, 20000)

  // 多行脚本按一次 input 发送，变量/状态继续保留。
  const beforeMulti = manager.snapshot(created.id).seq
  manager.input(
    created.id,
    '$fpeMultiA = 5\n$fpeMultiB = 6\nWrite-Output "多行-$($fpeMultiA * $fpeMultiB)"',
  )
  await waitForOutput(manager, created.id, '多行-30', beforeMulti, 20000)

  // PATH 增强：能找到 Docker CLI、仓库便携 Node，并能直接运行 node。
  const beforePath = manager.snapshot(created.id).seq
  manager.input(
    created.id,
    '(Get-Command docker.exe -ErrorAction SilentlyContinue).Source; (Get-Command node.exe -ErrorAction SilentlyContinue).Source; node --version',
  )
  const expectedPaths: string[] = []
  const dockerDir = join(
    process.env.LOCALAPPDATA ?? '',
    'Programs',
    'DockerDesktop',
    'resources',
    'bin',
  )
  if (existsSync(join(dockerDir, 'docker.exe'))) expectedPaths.push(dockerDir)
  const portableNodeDir = join(process.cwd(), '.tools', 'node-v24.24.0-win-x64')
  if (existsSync(join(portableNodeDir, 'node.exe')))
    expectedPaths.push(portableNodeDir)
  await waitUntil(
    () => {
      const text = outputText(manager, created.id, beforePath)
      return (
        text.includes('v24.') &&
        expectedPaths.every((expected) => text.includes(expected))
      )
    },
    20000,
    'PATH 中可找到 Docker CLI 与便携 Node',
  )

  // snapshot(after) 过滤：after=最新 seq 时为空。
  const settled = manager.input(created.id, '')
  expect(manager.snapshot(created.id, settled.seq).events).toEqual([])
  const tail = manager.snapshot(created.id, settled.seq - 1)
  expect(tail.events.map((event) => event.seq)).toEqual([settled.seq])

  // subscribe：同步重放、随后实时推送、取消后不再收到。
  const replay: TerminalEvent[] = []
  const unsubscribeReplay = manager.subscribe(
    created.id,
    created.seq,
    (event) => replay.push(event),
  )
  expect(replay.map((event) => event.seq)).toEqual(
    manager.snapshot(created.id, created.seq).events.map((event) => event.seq),
  )
  expect(replay.every((event) => event.seq > created.seq)).toBe(true)
  unsubscribeReplay()

  const live: TerminalEvent[] = []
  const cursor = manager.snapshot(created.id).seq
  const unsubscribeLive = manager.subscribe(created.id, cursor, (event) =>
    live.push(event),
  )
  expect(live).toEqual([])
  const subscribed = manager.input(created.id, 'Write-Output "订阅-事件"')
  expect(live[0]).toMatchObject({
    seq: subscribed.seq,
    type: 'input',
    text: '> Write-Output "订阅-事件"',
  })
  await waitForOutput(manager, created.id, '订阅-事件', subscribed.seq, 20000)
  await waitUntil(
    () =>
      live.some(
        (event) =>
          event.type === 'output' && (event.text ?? '').includes('订阅-事件'),
      ),
    20000,
    '订阅回调收到命令输出',
  )
  unsubscribeLive()
  const liveCount = live.length
  manager.input(created.id, 'Write-Output "退订之后"')
  await waitForOutput(manager, created.id, '退订之后', subscribed.seq, 20000)
  expect(live.length).toBe(liveCount)

  // close：先给订阅者发送最终 closed 事件并结束订阅，随后清理会话与进程树。
  const pidCursor = manager.snapshot(created.id).seq
  manager.input(created.id, 'Write-Output "shell-pid=$PID"')
  const pidText = await waitForOutput(
    manager,
    created.id,
    /shell-pid=(\d+)/,
    pidCursor,
    20000,
  )
  const shellPid = Number(/shell-pid=(\d+)/.exec(pidText)![1])
  expect(pidAlive(shellPid)).toBe(true)

  const finals: TerminalEvent[] = []
  const unsubscribeFinal = manager.subscribe(
    created.id,
    manager.snapshot(created.id).seq,
    (event) => finals.push(event),
  )
  expect(manager.close(created.id)).toEqual({
    id: created.id,
    closed: true,
  })
  expect(finals).toHaveLength(1)
  expect(finals[0]).toMatchObject({
    type: 'state',
    state: 'closed',
    busy: false,
  })
  unsubscribeFinal()
  expect(manager.list()).toEqual([])
  expectErrorStatus(() => manager.snapshot(created.id), 404)
  expectErrorStatus(() => manager.input(created.id, 'Get-Location'), 404)
  expectErrorStatus(() => manager.subscribe(created.id, 0, () => {}), 404)
  expectErrorStatus(() => manager.interrupt(created.id), 404)
  expectErrorStatus(() => manager.close(created.id), 404)
  await waitUntil(
    () => !pidAlive(shellPid),
    10000,
    'close 后 PowerShell 子进程退出',
  )
  const finalCount = finals.length
  await delay(250)
  expect(finals.length).toBe(finalCount)
}, 90000)

test('shell：进程退出后进入 exited 且 input 409，interrupt 可重启并中断卡住的命令', async () => {
  const manager = track(createTerminalManager())
  const session = manager.create('shell')

  manager.input(session.id, 'Write-Output "boot-ok"')
  await waitForOutput(manager, session.id, 'boot-ok', 0, 30000)

  const pidCursor = manager.snapshot(session.id).seq
  manager.input(session.id, 'Write-Output "pid=$PID"')
  const pidText = await waitForOutput(
    manager,
    session.id,
    /pid=(\d+)/,
    pidCursor,
    20000,
  )
  const firstPid = Number(/pid=(\d+)/.exec(pidText)![1])

  const exitCursor = manager.snapshot(session.id).seq
  manager.input(session.id, 'exit 3')
  await waitUntil(
    () => manager.snapshot(session.id).state === 'exited',
    20000,
    'shell 执行 exit 3 后状态变为 exited',
  )
  const exited = manager.snapshot(session.id, exitCursor)
  expect(exited.state).toBe('exited')
  expect(exited.busy).toBe(false)
  expect(exited.events.at(-1)).toMatchObject({ type: 'exit', code: 3 })
  expect(
    exited.events.some(
      (event) =>
        event.type === 'state' &&
        event.state === 'exited' &&
        event.busy === false,
    ),
  ).toBe(true)
  expectErrorStatus(() => manager.input(session.id, 'Write-Output "nope"'), 409)
  await waitUntil(
    () => !pidAlive(firstPid),
    10000,
    '退出后的 PowerShell 进程已回收',
  )

  // interrupt 在 exited 状态可重启 shell，并返回 running 状态。
  const beforeRestart = manager.snapshot(session.id).seq
  expect(manager.interrupt(session.id)).toEqual({ id: session.id })
  expect(manager.snapshot(session.id).state).toBe('running')
  expect(manager.snapshot(session.id).busy).toBe(false)
  manager.input(session.id, 'Write-Output "restart-ok-$PID"')
  const restartText = await waitForOutput(
    manager,
    session.id,
    /restart-ok-(\d+)/,
    beforeRestart,
    30000,
  )
  const secondPid = Number(/restart-ok-(\d+)/.exec(restartText)![1])
  expect(secondPid).not.toBe(firstPid)
  const restartEvents = manager.snapshot(session.id, beforeRestart).events
  expect(
    restartEvents.some(
      (event) =>
        event.type === 'system' && (event.text ?? '').includes('重新启动'),
    ),
  ).toBe(true)
  expect(
    restartEvents.some(
      (event) =>
        event.type === 'state' &&
        event.state === 'running' &&
        event.busy === false,
    ),
  ).toBe(true)

  // 运行长命令时 interrupt：重启进程并立刻恢复可输入。
  manager.input(session.id, 'Start-Sleep -Seconds 30')
  await delay(600)
  const beforeInterrupt = manager.snapshot(session.id).seq
  const startedAt = Date.now()
  expect(manager.interrupt(session.id)).toEqual({ id: session.id })
  const afterInterrupt = manager.snapshot(session.id)
  expect(Date.now() - startedAt).toBeLessThan(2000)
  expect(afterInterrupt.state).toBe('running')
  expect(afterInterrupt.busy).toBe(false)
  await waitUntil(
    () => !pidAlive(secondPid),
    10000,
    '被中断的 PowerShell 进程退出',
  )
  manager.input(session.id, 'Write-Output "after-interrupt"')
  await waitForOutput(
    manager,
    session.id,
    'after-interrupt',
    beforeInterrupt,
    30000,
  )
  const interruptEvents = manager.snapshot(session.id, beforeInterrupt).events
  expect(
    interruptEvents.some(
      (event) => event.type === 'system' && (event.text ?? '').includes('中断'),
    ),
  ).toBe(true)
  manager.close(session.id)
  expectErrorStatus(() => manager.snapshot(session.id), 404)
}, 120000)

test('shell：事件缓冲只保留最新 2000 条，seq 仍单调递增', () => {
  const manager = track(createTerminalManager())
  const session = manager.create('shell')
  const initialSeq = session.seq
  expect(initialSeq).toBe(1)
  for (let index = 0; index < 2050; index++) manager.input(session.id, '')
  const snapshot = manager.snapshot(session.id)
  expect(snapshot.seq).toBe(initialSeq + 2050)
  expect(snapshot.events).toHaveLength(2000)
  expect(snapshot.events[0].seq).toBe(snapshot.seq - 1999)
  expect(snapshot.events.at(-1)!.seq).toBe(snapshot.seq)
  expect(snapshot.events.map((event) => event.seq)).toEqual(
    Array.from({ length: 2000 }, (_, index) => snapshot.seq - 1999 + index),
  )
  expect(
    snapshot.events.every(
      (event) => event.type === 'input' && event.text === '> ',
    ),
  ).toBe(true)
  expect(manager.snapshot(session.id, 0).events).toHaveLength(2000)
  expect(
    manager
      .snapshot(session.id, snapshot.seq - 3)
      .events.map((event) => event.seq),
  ).toEqual([snapshot.seq - 2, snapshot.seq - 1, snapshot.seq])
  expect(manager.snapshot(session.id, snapshot.seq).events).toEqual([])
  manager.closeAll()
  expect(manager.list()).toEqual([])
}, 30000)

test('mcp-vivado：自动执行只读 list，参数分词、流式输出、busy 409 与 interrupt 均正确', async () => {
  const dir = makeTempDir('fpe-term-mcp-')
  const ctl = join(dir, 'fake-mcp.mjs')
  writeFileSync(ctl, FAKE_MCP, 'utf8')
  const manager = track(
    createTerminalManager({
      env: {
        ...process.env,
        FPE_VIVADO_MCP_PY: process.execPath,
        FPE_VIVADO_MCP_CTL: ctl,
        FPE_VIVADO_MCP_CWD: dir,
      },
    }),
  )
  const created = manager.create('mcp-vivado')
  expect(created.kind).toBe('mcp-vivado')
  expect(created.title).toBe('MCP Vivado')
  expect(created.cwd).toBe(dir)
  expect(created.state).toBe('running')
  expect(created.busy).toBe(true)
  expect(created.events.map((event) => event.type)).toEqual(['input', 'state'])
  expect(created.events[0]).toMatchObject({
    type: 'input',
    text: '> mcp_ctl.py list',
  })
  expect(created.events[1]).toMatchObject({
    type: 'state',
    state: 'running',
    busy: true,
  })

  const firstExit = await waitMcpDone(manager, created.id, 0, 15000)
  expect(firstExit).toMatchObject({ type: 'exit', code: 0 })
  const firstSnapshot = manager.snapshot(created.id)
  expect(firstSnapshot.state).toBe('running')
  expect(firstSnapshot.busy).toBe(false)
  expect(firstSnapshot.events.at(-2)).toMatchObject({
    type: 'state',
    state: 'running',
    busy: false,
  })
  expect(firstSnapshot.events.at(-1)).toMatchObject({
    type: 'exit',
    code: 0,
  })
  const firstText = outputText(manager, created.id)
  expect(firstText).toContain('args=["list"]')
  expect(firstText).toContain('err=["list"]')
  expect(firstText).toContain('你好-参数')
  expect(
    firstSnapshot.events.some(
      (event) =>
        event.type === 'output' &&
        event.stream === 'stderr' &&
        (event.text ?? '').includes('err=["list"]'),
    ),
  ).toBe(true)
  const firstPid = Number(/pid=(\d+)/.exec(firstText)![1])
  await waitUntil(() => !pidAlive(firstPid), 10000, '首次 list 子进程退出')

  // 正在运行的调用期间二次 input 立即 409，消息固定。
  const beforeSlow = manager.snapshot(created.id).seq
  const slowCommand =
    'call parse_xpr --slow --args-file "D:\\vivado-mcp\\tmp\\args parse.json" \'单引号 参数\''
  const slowAccepted = manager.input(created.id, slowCommand)
  expect(slowAccepted).toEqual({
    id: created.id,
    seq: manager.snapshot(created.id).seq,
    accepted: true,
  })
  const busyError = expectErrorStatus(
    () => manager.input(created.id, 'list'),
    409,
  )
  expect(busyError.message).toBe('MCP 终端正在运行，请稍候')
  await waitForOutput(manager, created.id, 'slow-start', beforeSlow, 15000)
  const slowText = outputText(manager, created.id, beforeSlow)
  const argsLine = /^args=(.*)$/m.exec(slowText)
  expect(argsLine).not.toBeNull()
  expect(JSON.parse(argsLine![1])).toEqual([
    'call',
    'parse_xpr',
    '--slow',
    '--args-file',
    'D:\\vivado-mcp\\tmp\\args parse.json',
    '单引号 参数',
  ])
  expect(
    manager
      .snapshot(created.id, beforeSlow)
      .events.some(
        (event) =>
          event.type === 'input' &&
          event.text === `> mcp_ctl.py ${slowCommand}`,
      ),
  ).toBe(true)
  const slowPid = Number(/pid=(\d+)/.exec(slowText)![1])
  expect(pidAlive(slowPid)).toBe(true)

  const beforeInterrupt = manager.snapshot(created.id).seq
  expect(manager.interrupt(created.id)).toEqual({ id: created.id })
  const afterInterrupt = manager.snapshot(created.id)
  expect(afterInterrupt.busy).toBe(false)
  expect(afterInterrupt.state).toBe('running')
  const interruptEvents = manager.snapshot(created.id, beforeInterrupt).events
  expect(
    interruptEvents.some(
      (event) =>
        event.type === 'system' && (event.text ?? '').includes('已中断'),
    ),
  ).toBe(true)
  expect(
    interruptEvents.some(
      (event) =>
        event.type === 'state' &&
        event.state === 'running' &&
        event.busy === false,
    ),
  ).toBe(true)
  expect(interruptEvents.at(-1)).toMatchObject({ type: 'exit', code: null })
  await waitUntil(() => !pidAlive(slowPid), 10000, '被中断的 MCP 子进程退出')

  // 中断后可以再次 input，会话保持 running。
  const beforeAgain = manager.snapshot(created.id).seq
  const again = manager.input(created.id, 'list')
  expect(again.accepted).toBe(true)
  expect(again.seq).toBeGreaterThan(beforeAgain)
  const againExit = await waitMcpDone(manager, created.id, beforeAgain, 15000)
  expect(againExit).toMatchObject({ type: 'exit', code: 0 })
  expect(manager.snapshot(created.id).state).toBe('running')
  expect(outputText(manager, created.id, beforeAgain)).toContain(
    'args=["list"]',
  )

  // 空输入、多行与未闭合引号均返回 400，不改变忙闲/状态。
  for (const bad of ['   ', 'list\nlist', '"未闭合']) {
    const error = expectErrorStatus(() => manager.input(created.id, bad), 400)
    expect(error.message.length).toBeGreaterThan(0)
  }
  expect(manager.snapshot(created.id).busy).toBe(false)
  expect(manager.snapshot(created.id).state).toBe('running')

  // 非零退出码：发出 state(running,busy=false) 与 exit(4)，会话仍可继续使用。
  const beforeFail = manager.snapshot(created.id).seq
  manager.input(created.id, 'call demo --fail')
  const failExit = await waitMcpDone(manager, created.id, beforeFail, 15000)
  expect(failExit).toMatchObject({ type: 'exit', code: 4 })
  const failSnapshot = manager.snapshot(created.id)
  expect(failSnapshot.state).toBe('running')
  expect(failSnapshot.busy).toBe(false)
  expect(outputText(manager, created.id, beforeFail)).toContain('before-fail')
  expect(manager.close(created.id)).toEqual({
    id: created.id,
    closed: true,
  })
  expectErrorStatus(() => manager.snapshot(created.id), 404)
}, 60000)

test('mcp-vivado：依赖缺失时创建不抛错，输出清晰 system 错误并置 exited，input 409', () => {
  const dir = makeTempDir('fpe-term-missing-')
  const missingPy = join(dir, 'no-such-python.exe')
  const missingCtl = join(dir, 'no-such-mcp_ctl.py')
  const stamp = '2026-01-02T03:04:05.000Z'
  const manager = track(
    createTerminalManager({
      env: {
        ...process.env,
        FPE_VIVADO_MCP_PY: missingPy,
        FPE_VIVADO_MCP_CTL: missingCtl,
        FPE_VIVADO_MCP_CWD: dir,
      },
      now: () => stamp,
    }),
  )
  const created = manager.create('mcp-vivado')
  expect(created.state).toBe('exited')
  expect(created.busy).toBe(false)
  expect(created.cwd).toBe(dir)
  expect(created.createdAt).toBe(stamp)
  expect(created.updatedAt).toBe(stamp)
  expect(created.events.length).toBeGreaterThan(0)
  expect(created.events.every((event) => event.at === stamp)).toBe(true)
  const system = created.events.find((event) => event.type === 'system')
  expect(system).toBeTruthy()
  expect(system!.text).toContain(missingPy)
  expect(system!.text).toContain(missingCtl)
  expect(system!.text).toContain('FPE_VIVADO_MCP_PY')
  expect(system!.text).toContain('FPE_VIVADO_MCP_CTL')
  expect(created.events.some((event) => event.type === 'input')).toBe(false)
  expect(created.events.some((event) => event.type === 'output')).toBe(false)
  expect(created.events.at(-2)).toMatchObject({
    type: 'state',
    state: 'exited',
    busy: false,
  })
  expect(created.events.at(-1)).toMatchObject({ type: 'exit', code: null })
  const inputError = expectErrorStatus(
    () => manager.input(created.id, 'list'),
    409,
  )
  expect(inputError.message).toContain('MCP')
  expectErrorStatus(() => manager.interrupt(created.id), 409)
  expect(manager.snapshot(created.id).state).toBe('exited')
  expect(manager.snapshot(created.id, created.seq).events).toEqual([])
  expect(manager.list().map((entry) => entry.id)).toEqual([created.id])
  expect(manager.close(created.id)).toEqual({
    id: created.id,
    closed: true,
  })
  expectErrorStatus(() => manager.snapshot(created.id), 404)
})

test('mcp-vivado：真实本机只读 list 自动执行，并可再次 input list（不启动 Vivado）', async () => {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env))
    if (key.toUpperCase().startsWith('FPE_VIVADO_MCP_')) delete env[key]
  const manager = track(createTerminalManager({ env }))
  const created = manager.create('mcp-vivado')
  if (!existsSync(REAL_MCP_PY) || !existsSync(REAL_MCP_CTL)) {
    expect(created.state).toBe('exited')
    expect(created.busy).toBe(false)
    expect(
      created.events.some(
        (event) =>
          event.type === 'system' &&
          (event.text ?? '').includes('无法启动 MCP Vivado 终端'),
      ),
    ).toBe(true)
    expectErrorStatus(() => manager.input(created.id, 'list'), 409)
    return
  }
  expect(created.busy).toBe(true)
  expect(created.state).toBe('running')
  expect(created.events[0]).toMatchObject({
    type: 'input',
    text: '> mcp_ctl.py list',
  })
  const busyError = expectErrorStatus(
    () => manager.input(created.id, 'list'),
    409,
  )
  expect(busyError.message).toBe('MCP 终端正在运行，请稍候')

  const firstExit = await waitMcpDone(manager, created.id, 0, 30000)
  expect(firstExit).toMatchObject({ type: 'exit', code: 0 })
  const firstSnapshot = manager.snapshot(created.id)
  expect(firstSnapshot.state).toBe('running')
  expect(firstSnapshot.busy).toBe(false)
  expect(firstSnapshot.cwd).toBe(
    existsSync('D:\\FPGA') ? 'D:\\FPGA' : 'D:\\vivado-mcp',
  )
  const firstText = outputText(manager, created.id)
  expect(firstText).toContain('parse_xpr')
  expect(firstText).toContain('get_timing_report')
  expect(firstText).not.toContain('MCPError')
  const firstExitSeq = firstSnapshot.seq

  const again = manager.input(created.id, 'list')
  expect(again).toEqual({
    id: created.id,
    seq: manager.snapshot(created.id).seq,
    accepted: true,
  })
  expect(again.seq).toBeGreaterThan(firstExitSeq)
  const secondExit = await waitMcpDone(manager, created.id, again.seq, 30000)
  expect(secondExit).toMatchObject({ type: 'exit', code: 0 })
  const secondSnapshot = manager.snapshot(created.id)
  expect(secondSnapshot.state).toBe('running')
  expect(secondSnapshot.busy).toBe(false)
  expect(outputText(manager, created.id, again.seq)).toContain('parse_xpr')
  expect(manager.close(created.id)).toEqual({
    id: created.id,
    closed: true,
  })
  expectErrorStatus(() => manager.snapshot(created.id), 404)
}, 90000)

test('closeAll：终止全部子进程树，订阅者收到最终 closed 事件，之后会话均 404', async () => {
  const dir = makeTempDir('fpe-term-closeall-')
  const ctl = join(dir, 'fake-mcp.mjs')
  writeFileSync(ctl, FAKE_MCP, 'utf8')
  const manager = track(
    createTerminalManager({
      env: {
        ...process.env,
        FPE_VIVADO_MCP_PY: process.execPath,
        FPE_VIVADO_MCP_CTL: ctl,
        FPE_VIVADO_MCP_CWD: dir,
      },
    }),
  )
  const shell = manager.create('shell')
  const mcp = manager.create('mcp-vivado')

  const shellCursor = manager.snapshot(shell.id).seq
  manager.input(shell.id, 'Write-Output "pid=$PID"')
  const shellPidText = await waitForOutput(
    manager,
    shell.id,
    /pid=(\d+)/,
    shellCursor,
    30000,
  )
  const shellPid = Number(/pid=(\d+)/.exec(shellPidText)![1])

  await waitMcpDone(manager, mcp.id, 0, 15000)
  const mcpCursor = manager.snapshot(mcp.id).seq
  manager.input(mcp.id, 'call sleep --slow')
  const mcpText = await waitForOutput(
    manager,
    mcp.id,
    'slow-start',
    mcpCursor,
    15000,
  )
  const mcpPid = Number(/pid=(\d+)/.exec(mcpText)![1])
  expect(pidAlive(shellPid)).toBe(true)
  expect(pidAlive(mcpPid)).toBe(true)

  const shellEvents: TerminalEvent[] = []
  const mcpEvents: TerminalEvent[] = []
  const unsubscribeShell = manager.subscribe(
    shell.id,
    manager.snapshot(shell.id).seq,
    (event) => shellEvents.push(event),
  )
  const unsubscribeMcp = manager.subscribe(
    mcp.id,
    manager.snapshot(mcp.id).seq,
    (event) => mcpEvents.push(event),
  )
  manager.input(shell.id, 'Start-Sleep -Seconds 30')
  manager.closeAll()

  expect(manager.list()).toEqual([])
  expect(shellEvents.at(-1)).toMatchObject({
    type: 'state',
    state: 'closed',
    busy: false,
  })
  expect(mcpEvents.at(-1)).toMatchObject({
    type: 'state',
    state: 'closed',
    busy: false,
  })
  expect(
    shellEvents.filter(
      (event) => event.type === 'state' && event.state === 'closed',
    ),
  ).toHaveLength(1)
  expect(
    mcpEvents.filter(
      (event) => event.type === 'state' && event.state === 'closed',
    ),
  ).toHaveLength(1)
  expectErrorStatus(() => manager.snapshot(shell.id), 404)
  expectErrorStatus(() => manager.snapshot(mcp.id), 404)
  expectErrorStatus(() => manager.input(shell.id, 'dir'), 404)
  expectErrorStatus(() => manager.input(mcp.id, 'list'), 404)
  expectErrorStatus(() => manager.close(mcp.id), 404)
  expect(() => manager.closeAll()).not.toThrow()
  unsubscribeShell()
  unsubscribeMcp()
  await waitUntil(
    () => !pidAlive(shellPid) && !pidAlive(mcpPid),
    10000,
    'closeAll 后 shell 与 MCP 子进程均退出',
  )
  const counts = [shellEvents.length, mcpEvents.length]
  await delay(300)
  expect([shellEvents.length, mcpEvents.length]).toEqual(counts)
}, 90000)
