// One-shot DSH smoke test. No project files, user input or tool plugins.
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
const bin = resolve('.p0/node_modules/@deepseek-ai/dsh/lib/bin.js')
const model = 'deepseek-v4.1-flash'
let key = process.env.OPENCODE_GO_API_KEY
if (!key && process.stdin.isTTY) {
  process.stdin.setRawMode(true)
  process.stdout.write('Go API key (hidden): ')
  key = await new Promise((resolve) => {
    let value = ''
    const read = (buf) => {
      for (const c of String(buf)) {
        if (c === '\x03') process.exit(1)
        if (c === '\r' || c === '\n') {
          process.stdin.off('data', read)
          resolve(value.trim())
          return
        }
        if (c === '\x7f') value = value.slice(0, -1)
        else value += c
      }
    }
    process.stdin.on('data', read)
  })
  process.stdin.setRawMode(false)
  process.stdin.pause()
}
if (!key) throw Error('OPENCODE_GO_API_KEY required')
const cwd = mkdtempSync(join(tmpdir(), 'fpe-probe-'))
const env = { ...process.env, DSH_HOME: cwd, OPENCODE_GO_API_KEY: key }
const start = (args) =>
  spawn(process.execPath, [bin, '--profile', 'probe', ...args], {
    cwd,
    env,
    windowsHide: true,
  })
try {
  const init = start(['--from-default-profile', 'sdk-preset', '--dump-config'])
  init.stdout.resume()
  init.stderr.resume()
  if (await new Promise((res) => init.on('close', res)))
    throw Error('profile creation failed')
  writeFileSync(
    join(cwd, 'profiles/probe/cordis.patch.yml'),
    `- id: llm-pi-ai
  config:
    providers:
      go:
        apiKeyEnv: OPENCODE_GO_API_KEY
        api: openai-completions
        baseURL: https://opencode.ai/inference/go/openai/v1
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek V4.1 Flash 1017
            contextWindow: 1000000
- id: agent-default-model
  config:
    provider: go
    model: deepseek-v4.1-flash
- id: agent-preset-registry
  config:
    default: minimal
- id: preset-minimal
  config:
    id: minimal
    order: 4
    plugins:
      - id: persona
        name: '@deepseek-ai/dsh-persona'
        config:
          prefix: Answer concisely.
          complete: true
          includeRuntimeContext: false
`,
  )
  const child = start([])
  child.stderr.resume()
  const send = (id, method, params) =>
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
    )
  const timer = setTimeout(() => child.kill(), 60000)
  let ok = false
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (m.error) {
      console.log('RPC failed', m.error.code)
      child.kill()
      return
    }
    if (m.id === 1 && m.result)
      send(2, 'session/prompt', {
        sessionId: 'probe',
        contentBlocks: [{ type: 'text', text: 'Reply with exactly FPE_OK' }],
      })
    const event = m.params?.event
    if (event?.type === 'assistant/message')
      ok ||= event.data?.message?.content?.some(
        (c) => c.type === 'text' && c.text?.trim() === 'FPE_OK',
      )
    if (event?.type === 'turn/end') send(3, 'shutdown')
    if (m.id === 3) child.stdin.end()
  })
  send(1, 'initialize', { cwd, provider: 'go', model, maxTokens: 256 })
  await new Promise((res) => child.on('close', res))
  clearTimeout(timer)
  console.log(model, ok ? 'PASS' : 'NO EXPECTED REPLY')
  if (!ok) process.exitCode = 1
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
