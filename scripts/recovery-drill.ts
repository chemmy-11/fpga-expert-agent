// Exercise the actual authenticated server against the existing ledger without starting a job or model request.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { issue } from '../apps/server/src/access.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { strict as assert } from 'node:assert'
const [id, sim] = process.argv.slice(2)
if (![id, sim].every((x) => /^[a-f0-9]{16}$/.test(x)))
  throw Error('Expected implementation and simulation IDs')
const port = 4194,
  dir = resolve(process.env.FPE_DATA ?? 'D:/fpe-data')
const origin = 'http://127.0.0.1:' + port
async function probe(save: boolean) {
  const server = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/dsh.ts', '--offline'],
    {
      env: { ...process.env, FPE_PORT: String(port), OPENCODE_GO_API_KEY: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  const exited = once(server, 'exit')
  const timer = setTimeout(() => server.kill(), 60000)
  try {
    let ready = false
    for await (const line of createInterface({ input: server.stdout }))
      if (line.includes(origin)) {
        ready = true
        break
      }
    assert(ready, 'Server did not start. Check exclusive app lock and port.')
    const root = origin + '/api/v1/'
    assert.equal((await fetch(root + 'runner')).status, 401)
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-fpe': 'local',
      'x-fpe-action': 'user',
      origin,
    }
    const auth = await fetch(root + 'access', {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: issue(dir) }),
    })
    assert.equal(auth.status, 200)
    headers.cookie = auth.headers.get('set-cookie')!.split(';')[0]
    headers['x-fpe-csrf'] = auth.headers.get('x-fpe-csrf')!
    async function request(path: string, payload?: object) {
      const response = await fetch(root + path, {
        headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
        method: payload ? 'POST' : 'GET',
        body: payload ? JSON.stringify(payload) : undefined,
      })
      assert.equal(response.status, 200, path)
      return ((await response.json()) as any).data
    }
    const job = (await request('runner/' + id + '/log')).row
    assert.equal(job.id, id)
    const v = await request('runner/' + sim + '/evidence')
    assert.equal(v.findings.length, 2)
    assert(v.findings.every((f: any) => f.verdict === 'pass'))
    const receipt = save
      ? await request('runner/' + sim + '/export', { digest: v.review })
      : undefined
    console.log({
      id,
      state: job.state,
      stage: job.stage,
      worker: job.pid,
      beat: job.beat,
      receipt,
    })
    return job
  } finally {
    clearTimeout(timer)
    if (server.exitCode === null) server.kill()
    await exited
  }
}
const before = await probe(false)
await sleep(5500)
const after = await probe(true)
assert.equal(before.pid, after.pid)
if (before.state === 'running')
  assert(Date.parse(after.beat) > Date.parse(before.beat))
console.log('Independent server restart verified')
