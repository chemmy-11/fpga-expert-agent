import { test, expect } from 'vitest'
import { app } from '../../apps/server/src/app.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
test('empty candidate answer rolls back, then a clean model switch resumes history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-routes-'))
  const bodies: any[] = []
  const ports: number[] = []
  const makeProvider = () =>
    createServer(async (req, res) => {
      ports.push(req.socket.localPort!)
      let raw = ''
      req.setEncoding('utf8')
      for await (const data of req) raw += data
      const b = JSON.parse(raw)
      bodies.push(b)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const [delta, finish_reason] of [
        [{ role: 'assistant' }, null],
        [{ content: b.model === 'empty' ? '' : 'OK' }, null],
        [{}, 'stop'],
      ]) {
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'chatcmpl-check',
              object: 'chat.completion.chunk',
              created: 1234567890,
              model: b.model,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n',
        )
      }
      res.end('data: [DONE]\n\n')
    })
  const provider = makeProvider(),
    other = makeProvider()
  other.listen(0, '127.0.0.1')
  await once(other, 'listening')
  const port = (other.address() as any).port
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const api = app(':memory:', {
    dir,
    routes: ['empty', 'b'].map((model) => ({
      model,
      key: 'other',
      endpoint: 'http://127.0.0.1:' + port + '/v1',
    })),
    route: {
      model: 'a',
      key: 'fake',
      endpoint: 'http://127.0.0.1:' + (provider.address() as any).port + '/v1',
    },
  })
  const send = (path: string, payload: object) =>
    api.inject({
      url: '/api/v1/' + path,
      method: 'POST',
      payload,
      headers: { 'x-fpe': 'local', 'idempotency-key': crypto.randomUUID() },
    })
  try {
    const sid = (
      await send('sessions', { mode: 'chat', projectId: 'prj13' })
    ).json().data.id
    const path = 'sessions/' + sid + '/turns'
    expect(
      (await send(path, { text: 'hi', model: 'unauthorized' })).statusCode,
    ).toBe(409)
    for (const model of [undefined, 'empty', undefined, 'b']) {
      const r = await send(path, {
        text: 'check-' + (model ?? 'original'),
        model,
      })
      expect(r.statusCode).toBe(202)
      let msg
      for (let n = 0; n < 200; n++) {
        await delay(100)
        msg = (await api.inject('/api/v1/' + path)).json().data.at(-1)
        if (!msg.streaming) break
      }
      if (model === 'empty') expect(msg.text).toContain('已保留原模型')
      else expect(msg.text).toBe('OK')
    }
    expect(ports.map((p) => p === port)).toEqual([false, true, false, true])
    expect(bodies.map((b) => b.model)).toEqual(['a', 'empty', 'a', 'b'])
    expect(JSON.stringify(bodies.at(-1).messages)).not.toContain('check-empty')
    expect(JSON.stringify(bodies.at(-1).messages)).toContain('check-original')
  } finally {
    await api.close()
    other.close()
    other.closeAllConnections()
    provider.close()
    provider.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 90000)
