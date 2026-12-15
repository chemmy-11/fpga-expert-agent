// Local integration test. Runs the approved Project 13 simulation once via the task API.
// The service must be stopped. A running standalone worker may finish a prior job first.
import { resolve, join } from 'node:path'
import Database from 'better-sqlite3'
import { strict as assert } from 'node:assert'
import { app } from '../apps/server/src/app.ts'
import { issue } from '../apps/server/src/access.ts'
if (process.argv[2] !== '--simulate')
  throw Error('Pass --simulate only when authorized for XSim')
const dir = resolve(process.env.FPE_DATA ?? 'D:/fpe-data')
const gate = new Database(join(dir, 'app/lock.sqlite'), { timeout: 0 })
gate.exec('BEGIN EXCLUSIVE')
const api = app(join(dir, 'app/workbench.sqlite'), {
  dir,
  offline: true,
  port: 4181,
  route: {
    model: 'deepseek-v4.1-flash',
    key: '',
    endpoint: 'https://opencode.ai/inference/go/openai/v1',
  },
})
try {
  const headers: Record<string, string> = {
    host: '127.0.0.1:4181',
    origin: 'http://127.0.0.1:4181',
    'x-fpe': 'local',
    'x-fpe-action': 'user',
  }
  const grant = await api.inject({
    method: 'POST',
    url: '/api/v1/access',
    headers,
    payload: { code: issue(dir) },
  })
  assert.equal(grant.statusCode, 200)
  headers.cookie = String(grant.headers['set-cookie']).split(';')[0]
  headers['x-fpe-csrf'] = String(grant.headers['x-fpe-csrf'])
  async function request(
    path: string,
    payload?: object,
    k: string = crypto.randomUUID(),
  ) {
    const response = await api.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      headers: { ...headers, 'idempotency-key': k },
      payload,
    })
    if (response.statusCode !== 200) throw Error(response.body)
    return response.json().data
  }
  const title = 'v1.0 验证 · arb3 正反仿真'
  if ((await request('tasks/prj13')).some((t: any) => t.title === title))
    throw Error('Task already submitted')
  const task = await request('tasks', {
    title,
    projectId: 'prj13',
    goal: '核对三路计数、零错误及错误路由监测，超时不能通过负例。',
    recipe: 'arb3',
  })
  const path = 'tasks/' + task.id
  const plan = await request(path + '/plan')
  assert.equal(plan.binding.kind, 'arb3')
  assert.equal(plan.binding.part, 'xcku060-ffva1156-2-i')
  const k = crypto.randomUUID(),
    data = { digest: plan.digest }
  const job = await request(path + '/start', data, k)
  assert.deepEqual(await request(path + '/start', data, k), job)
  assert((await request('runner')).some((r: any) => r.id === job.jid))
  console.log({
    task: task.id,
    run: job.id,
    job: job.jid,
    duplicate: 'same receipt',
  })
} finally {
  await api.close()
  gate.close()
}
