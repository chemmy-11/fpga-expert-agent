import { test, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'
import {
  createDirectoryPicker,
  pickDirectoryDialog,
} from '../../apps/server/src/folder.ts'
import type { Options } from '../../apps/server/src/live.ts'

function baseOptions(dir: string): Options {
  return {
    dir,
    route: {
      key: 'fake',
      model: 'm',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
}

test('pick-directory: live route returns the picker result and enforces local POST headers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-pick-'))
  let picked: string | null | undefined = 'D:\\FPGA\\demo'
  const api = app(join(dir, 'workbench.sqlite'), {
    ...baseOptions(dir),
    pickDirectory: async () => picked,
  })
  const call = (headers: Record<string, string> = { 'x-fpe': 'local' }) =>
    api.inject({
      method: 'POST',
      url: '/api/v1/system/pick-directory',
      headers,
      payload: {},
    })
  try {
    let res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ data: { path: 'D:\\FPGA\\demo' } })

    // No Idempotency-Key is required, and an empty body is tolerated.
    res = await api.inject({
      method: 'POST',
      url: '/api/v1/system/pick-directory',
      headers: { 'x-fpe': 'local' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ data: { path: 'D:\\FPGA\\demo' } })

    picked = null
    res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ data: { path: null } })
    picked = undefined
    res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ data: { path: null } })

    res = await call({})
    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('LOCAL_ONLY')
    res = await call({ 'x-fpe': 'mock' })
    expect(res.statusCode).toBe(403)
    res = await call({
      'x-fpe': 'local',
      origin: 'https://example.com',
    })
    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('LOCAL_ONLY')
  } finally {
    await api.close()
  }

  const mock = app(':memory:')
  try {
    const res = await mock.inject({
      method: 'POST',
      url: '/api/v1/system/pick-directory',
      headers: { 'x-fpe': 'mock' },
      payload: {},
    })
    expect(res.statusCode).toBe(404)
  } finally {
    await mock.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('pick-directory: injected picker is single-flight and undefined resolves to null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-pick-busy-'))
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release!: (value: string | null) => void
  let blocking = true
  const api = app(':memory:', {
    ...baseOptions(dir),
    pickDirectory: () => {
      if (!blocking) return Promise.resolve('D:\\after')
      blocking = false
      entered()
      return new Promise<string | null>((resolve) => {
        release = resolve
      })
    },
  })
  const call = () =>
    api.inject({
      method: 'POST',
      url: '/api/v1/system/pick-directory',
      headers: { 'x-fpe': 'local' },
      payload: {},
    })
  try {
    const first = call()
    await started
    const second = await call()
    expect(second.statusCode).toBe(409)
    expect(second.json().error.code).toBe('WORKSPACE')
    release(null)
    const firstRes = await first
    expect(firstRes.statusCode).toBe(200)
    expect(firstRes.json().data.path).toBeNull()
    const third = await call()
    expect(third.statusCode).toBe(200)
    expect(third.json().data.path).toBe('D:\\after')
  } finally {
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }

  const picker = createDirectoryPicker(async () => undefined)
  await expect(picker()).resolves.toBeNull()
})

test('pick-directory: uses the existing local session cookie and CSRF checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-pick-csrf-'))
  const api = app(join(dir, 'workbench.sqlite'), {
    ...baseOptions(dir),
    port: 4181,
    pickDirectory: async () => 'D:\\picked',
  })
  try {
    const headers = {
      host: '127.0.0.1:4181',
      origin: 'http://127.0.0.1:4181',
      'x-fpe': 'local',
    }
    const post = (extra: Record<string, string> = {}) =>
      api.inject({
        method: 'POST',
        url: '/api/v1/system/pick-directory',
        headers: { ...headers, ...extra },
        payload: {},
      })
    expect((await post()).statusCode).toBe(401)
    const grant = await api.inject({
      method: 'POST',
      url: '/api/v1/access',
      headers,
      payload: { code: issue(dir) },
    })
    expect(grant.statusCode).toBe(200)
    const cookie = String(grant.headers['set-cookie']).split(';')[0]
    const csrf = String(grant.headers['x-fpe-csrf'])
    expect((await post({ cookie })).statusCode).toBe(403)
    const ok = await post({ cookie, 'x-fpe-csrf': csrf })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toEqual({ data: { path: 'D:\\picked' } })
  } finally {
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('pick-directory: the real picker clearly rejects non-Windows platforms', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', {
    ...descriptor,
    value: 'linux',
  })
  try {
    await expect(pickDirectoryDialog()).rejects.toThrow(/仅 Windows 支持/)
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
})
