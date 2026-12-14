import { test, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from '../../apps/server/src/app.ts'
import { openDatabase, info } from '../../packages/db/src/index.ts'
const headers = { 'x-fpe': 'mock', 'idempotency-key': 'demo-request' }
test('FTS and migrations survive reopening', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-test-'))
  try {
    const path = join(dir, 'test.sqlite')
    const db = openDatabase(path)
    db.prepare("insert into kb_fts(title) values('时序')").run()
    db.close()
    const next = openDatabase(path)
    expect(info(next)).toMatchObject({ version: 1, fts: 1 })
    expect(
      next.prepare("select title from kb_fts where kb_fts match '时序'").get(),
    ).toEqual({ title: '时序' })
    expect(() =>
      next
        .prepare(
          "INSERT INTO projects VALUES('p','missing','m','.','p','{}',1)",
        )
        .run(),
    ).toThrow()
    next.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('session, idempotency, isolation, read-only and citations', async () => {
  const api = app(':memory:')
  try {
    const send = (url: string, payload: object, key = 'a') =>
      api.inject({
        method: 'POST',
        url: '/api/v1/' + url,
        headers: { ...headers, 'idempotency-key': key },
        payload,
      })
    const s = await send('sessions', { projectId: 'prj13', mode: 'chat' })
    expect(s.statusCode).toBe(201)
    const url = 'sessions/' + s.json().data.id + '/turns'
    const [t, duplicate] = await Promise.all([
      send(url, { text: 'XDC' }),
      send(url, { text: 'XDC' }),
    ])
    expect(duplicate.json()).toEqual(t.json())
    expect(t.statusCode).toBe(202)
    expect((await send(url, { text: 'XDC' })).json()).toEqual(t.json())
    expect((await send(url, { text: 'new' })).statusCode).toBe(409)
    expect((await send(url, { text: '烧录' }, 'b')).statusCode).toBe(202)
    const msgs = (await api.inject('/api/v1/' + url)).json().data
    expect(msgs.length).toBe(4)
    expect(msgs[3].text).toContain('已禁用')
    expect(
      (await api.inject('/api/v1/citations/' + msgs[1].ref.id)).json().data,
    ).toEqual(msgs[1].ref)
    expect((await api.inject('/api/v1/bootstrap')).json().data.cursor).toBe(3)
    expect(
      (await send('sessions', { projectId: 'bad', mode: 'chat' }, 'c'))
        .statusCode,
    ).toBe(404)
    expect(
      (
        await send(
          'sessions',
          { projectId: 'prj13', mode: 'build', allowBoardOps: true },
          'd',
        )
      ).statusCode,
    ).toBe(400)
    expect(
      (
        await api.inject({
          url: '/api/v1/bootstrap',
          headers: { origin: 'https://example.com' },
        })
      ).statusCode,
    ).toBe(403)
  } finally {
    await api.close()
  }
})
test('online backup restores an independent searchable snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-backup-'))
  const path = join(dir, 'snapshot.sqlite')
  const db = openDatabase(join(dir, 'live.sqlite'))
  try {
    db.prepare("insert into kb_fts(title) values('时序')").run()
    await db.backup(path)
    db.exec('delete from kb_fts')
    const restored = openDatabase(path)
    try {
      expect(restored.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(
        restored
          .prepare("select title from kb_fts where kb_fts match '时序'")
          .get(),
      ).toEqual({ title: '时序' })
    } finally {
      restored.close()
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
