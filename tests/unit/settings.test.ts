import { test, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { openDatabase } from '../../packages/db/src/index.ts'
import { liveService, type Options } from '../../apps/server/src/live.ts'
import {
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_ENDPOINT,
  DEEPSEEK_MODELS,
  isLoopbackEndpoint,
  removeProvider,
  saveProvider,
} from '../../apps/server/src/providers.ts'
import { WorkspaceError } from '../../apps/server/src/workspace.ts'
import type {
  ModelSettings,
  Session,
} from '../../packages/contracts/src/index.ts'

const LOCAL = { 'x-fpe': 'local' }
type Api = ReturnType<typeof app>

function helpers(api: Api) {
  const get = (path: string) =>
    api.inject({ method: 'GET', url: '/api/v1/' + path, headers: LOCAL })
  const post = (path: string, payload: unknown) =>
    api.inject({
      method: 'POST',
      url: '/api/v1/' + path,
      headers: LOCAL,
      payload: payload as any,
    })
  const settings = async () =>
    (await get('settings')).json().data as ModelSettings
  return { get, post, settings }
}

function tempDir(label: string) {
  return mkdtempSync(join(tmpdir(), 'fpe-' + label + '-'))
}

test('settings: builtin defaults, provider lifecycle, key remains private and survives restart', async () => {
  const dir = tempDir('settings')
  const dbPath = join(dir, 'workbench.sqlite')
  const options: Options = {
    dir,
    route: {
      key: 'builtin-secret-key',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  let api: Api | undefined
  try {
    api = app(dbPath, options)
    let c = helpers(api)
    let res = await c.get('settings')
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('builtin-secret-key')
    let data: ModelSettings = res.json().data
    expect(data.offline).toBe(false)
    expect(data.activeId).toBe('builtin')
    expect(data.providers).toEqual([
      {
        id: 'builtin',
        name: 'DeepSeek 官方',
        endpoint: 'http://127.0.0.1:1/v1',
        model: 'builtin-model',
        builtin: true,
        hasKey: true,
        ready: true,
        active: true,
      },
    ])

    res = await c.post('settings/providers', {
      name: '  Local vLLM  ',
      endpoint: ' http://127.0.0.1:8000/v1/// ',
      model: '  qwen  ',
      apiKey: 'sk-local-secret',
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('sk-local-secret')
    expect(res.body).not.toContain('apiKey')
    data = res.json().data
    const customId = data.activeId
    expect(customId).toMatch(/^p_[0-9a-f]{12}$/)
    expect(data.providers[0]).toMatchObject({
      id: 'builtin',
      builtin: true,
      active: false,
    })
    expect(data.providers[1]).toEqual({
      id: customId,
      name: 'Local vLLM',
      endpoint: 'http://127.0.0.1:8000/v1',
      model: 'qwen',
      builtin: false,
      hasKey: true,
      ready: true,
      active: true,
    })

    let raw = openDatabase(dbPath)
    try {
      const row = raw
        .prepare(
          "SELECT value_json,version,updated_at FROM settings WHERE key='model.providers'",
        )
        .get() as any
      expect(row.version).toBe(1)
      expect(row.updated_at).toBe(new Date(row.updated_at).toISOString())
      expect(JSON.parse(row.value_json).activeProviderId).toBe(customId)
      expect(row.value_json).toContain('sk-local-secret')
    } finally {
      raw.close()
    }

    // Omitting apiKey keeps the old secret; updating does not change the active choice.
    res = await c.post('settings/providers', {
      id: customId,
      name: 'Renamed',
      endpoint: 'https://api.example.com/v1/',
      model: 'qwen2',
    })
    expect(res.statusCode).toBe(200)
    data = res.json().data
    expect(data.activeId).toBe(customId)
    expect(data.providers[1]).toMatchObject({
      id: customId,
      name: 'Renamed',
      endpoint: 'https://api.example.com/v1',
      model: 'qwen2',
      hasKey: true,
      ready: true,
      active: true,
    })
    raw = openDatabase(dbPath)
    try {
      const row = raw
        .prepare(
          "SELECT value_json,version FROM settings WHERE key='model.providers'",
        )
        .get() as any
      expect(row.version).toBe(2)
      expect(JSON.parse(row.value_json).providers[0].apiKey).toBe(
        'sk-local-secret',
      )
    } finally {
      raw.close()
    }

    // An explicit empty apiKey clears it, a non-empty value replaces it.
    res = await c.post('settings/providers', {
      id: customId,
      name: 'Renamed',
      endpoint: 'https://api.example.com/v1',
      model: 'qwen2',
      apiKey: '',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.providers[1].hasKey).toBe(false)
    res = await c.post('settings/providers', {
      id: customId,
      name: 'Renamed',
      endpoint: 'https://api.example.com/v1',
      model: 'qwen2',
      apiKey: 'sk-second-secret',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.providers[1].hasKey).toBe(true)

    res = await c.post('settings/active', { id: 'builtin' })
    expect(res.statusCode).toBe(200)
    data = res.json().data
    expect(data.activeId).toBe('builtin')
    expect(data.providers[0].active).toBe(true)
    expect(data.providers[1].active).toBe(false)
    res = await c.post('settings/active', { id: customId })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.activeId).toBe(customId)

    res = await c.post('settings/providers/remove', { id: 'builtin' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toContain('内置')
    res = await c.post('settings/providers/remove', {
      id: 'p_000000000000',
    })
    expect(res.statusCode).toBe(404)
    expect((await c.settings()).activeId).toBe(customId)

    await api.close()
    api = undefined
    api = app(dbPath, options)
    c = helpers(api)
    res = await c.get('settings')
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('sk-second-secret')
    data = res.json().data
    expect(data.activeId).toBe(customId)
    expect(data.providers[1]).toMatchObject({
      id: customId,
      name: 'Renamed',
      hasKey: true,
      ready: true,
      active: true,
    })

    // Deleting the active custom provider falls back to the ready builtin.
    res = await c.post('settings/providers/remove', { id: customId })
    expect(res.statusCode).toBe(200)
    data = res.json().data
    expect(data.activeId).toBe('builtin')
    expect(data.providers.map((provider) => provider.id)).toEqual(['builtin'])
    expect(data.providers[0].active).toBe(true)

    await api.close()
    api = undefined
    api = app(dbPath, options)
    c = helpers(api)
    data = await c.settings()
    expect(data.providers.map((provider) => provider.id)).toEqual(['builtin'])
    expect(data.activeId).toBe('builtin')
  } finally {
    if (api) await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('settings: without a builtin key, ready custom providers are resolved and guarded', async () => {
  const dir = tempDir('settings-nokey')
  const dbPath = join(dir, 'workbench.sqlite')
  const options: Options = {
    dir,
    route: {
      key: '',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  const api = app(dbPath, options)
  try {
    const c = helpers(api)
    let data = await c.settings()
    expect(data.activeId).toBe('builtin')
    expect(data.providers[0]).toMatchObject({
      id: 'builtin',
      builtin: true,
      hasKey: false,
      ready: false,
      active: true,
    })
    let res = await c.post('settings/active', { id: 'builtin' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toContain('未配置密钥')
    res = await c.post('settings/active', { id: 'p_000000000000' })
    expect(res.statusCode).toBe(404)

    res = await c.post('settings/providers', {
      name: 'Local',
      endpoint: 'http://localhost:11434/v1',
      model: 'llama',
    })
    expect(res.statusCode).toBe(200)
    data = res.json().data
    const firstId = data.activeId
    expect(firstId).toMatch(/^p_[0-9a-f]{12}$/)
    expect(data.providers[0]).toMatchObject({
      id: 'builtin',
      hasKey: false,
      ready: false,
      active: false,
    })
    expect(data.providers[1]).toEqual({
      id: firstId,
      name: 'Local',
      endpoint: 'http://localhost:11434/v1',
      model: 'llama',
      builtin: false,
      hasKey: false,
      ready: true,
      active: true,
    })

    res = await c.post('settings/providers', {
      id: firstId,
      name: 'Local',
      endpoint: 'http://localhost:11434/v1',
      model: 'llama',
      apiKey: 'optional-local-key',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.activeId).toBe(firstId)
    expect(res.json().data.providers[1].hasKey).toBe(true)

    res = await c.post('settings/providers', {
      name: 'IPv6',
      endpoint: 'http://[::1]:9000/v1/',
      model: 'm',
    })
    expect(res.statusCode).toBe(200)
    const secondId = res.json().data.activeId
    expect(secondId).not.toBe(firstId)
    expect(res.json().data.providers[2].endpoint).toBe('http://[::1]:9000/v1')

    // Removing the active provider picks the first ready custom when builtin is not ready.
    res = await c.post('settings/providers/remove', { id: secondId })
    expect(res.statusCode).toBe(200)
    data = res.json().data
    expect(data.activeId).toBe(firstId)
    expect(data.providers.map((provider) => provider.id)).toEqual([
      'builtin',
      firstId,
    ])
    expect(data.providers[1].active).toBe(true)

    res = await c.post('settings/active', { id: 'builtin' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toContain('未配置密钥')
    expect((await c.settings()).activeId).toBe(firstId)
  } finally {
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('settings: strict bodies, endpoint validation and length boundaries', async () => {
  const dir = tempDir('settings-validate')
  const dbPath = join(dir, 'workbench.sqlite')
  const options: Options = {
    dir,
    route: {
      key: 'builtin-key',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  const api = app(dbPath, options)
  try {
    const c = helpers(api)
    for (const [endpoint, pattern] of [
      ['http://api.example.com/v1', /https/],
      ['http://192.168.1.20:8000/v1', /https/],
      ['https://api.example.com/v1/chat/completions', /填写到 \/v1 即可/],
      ['https://api.example.com/v1/chat/completions///', /填写到 \/v1 即可/],
      ['ftp://localhost/v1', /http\/https/],
      ['ws://127.0.0.1:8000/v1', /http\/https/],
      ['https://user:pass-secret@api.example.com/v1', /账号或密码/],
      ['https://api.example.com/v1?token=abc-secret', /查询参数/],
      ['https://api.example.com/v1#frag-secret', /查询参数|片段|#/],
      ['not a url', /URL/],
    ] as const) {
      const res = await c.post('settings/providers', {
        name: 'Bad',
        endpoint,
        model: 'm',
        apiKey: 'sk-bad-secret',
      })
      expect(res.statusCode, endpoint).toBe(400)
      expect(res.json().error.message, endpoint).toMatch(pattern)
      expect(res.body).not.toContain('sk-bad-secret')
      expect(res.body).not.toContain('pass-secret')
      expect(res.body).not.toContain('abc-secret')
      expect(res.body).not.toContain('frag-secret')
    }
    expect((await c.settings()).providers).toHaveLength(1)

    for (const [input, expected] of [
      ['http://localhost:11434/v1', 'http://localhost:11434/v1'],
      ['http://127.0.0.1:8000/v1/', 'http://127.0.0.1:8000/v1'],
      ['http://[::1]:9000/v1//', 'http://[::1]:9000/v1'],
      ['https://api.example.com/v1///', 'https://api.example.com/v1'],
    ]) {
      const res = await c.post('settings/providers', {
        name: 'Allowed',
        endpoint: input,
        model: 'm',
      })
      expect(res.statusCode, input).toBe(200)
      const active = res
        .json()
        .data.providers.find((provider: any) => provider.active)
      expect(active.endpoint, input).toBe(expected)
    }

    const valid = {
      name: 'Valid',
      endpoint: 'https://api.example.com/v1',
      model: 'm',
    }
    for (const payload of [
      { endpoint: valid.endpoint, model: valid.model },
      { name: '   ', endpoint: valid.endpoint, model: valid.model },
      { name: 'x'.repeat(61), endpoint: valid.endpoint, model: valid.model },
      { name: 'Valid', endpoint: valid.endpoint, model: '   ' },
      { name: 'Valid', endpoint: valid.endpoint, model: 'm'.repeat(121) },
      {
        name: 'Valid',
        endpoint: 'https://api.example.com/' + 'p'.repeat(281),
        model: 'm',
      },
      { ...valid, apiKey: 'k'.repeat(501) },
      { ...valid, extra: true },
      { ...valid, id: 42 },
      { ...valid, apiKey: null },
    ]) {
      const res = await c.post('settings/providers', payload)
      expect(res.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400)
    }
    for (const [path, payload] of [
      ['settings/providers/remove', {}],
      ['settings/providers/remove', { id: 'builtin', extra: true }],
      ['settings/providers/remove', { id: 7 }],
      ['settings/active', {}],
      ['settings/active', { id: 'builtin', extra: true }],
      ['settings/active', { id: '' }],
    ] as const) {
      const res = await c.post(path, payload)
      expect(res.statusCode, path).toBe(400)
    }

    // Exact upper bounds are accepted; name/model are stored trimmed.
    const atLimit = await c.post('settings/providers', {
      name: 'n'.repeat(60),
      endpoint: 'https://api.example.com/' + 'p'.repeat(276),
      model: 'm'.repeat(120),
      apiKey: 'k'.repeat(500),
    })
    expect(atLimit.statusCode).toBe(200)
    expect(atLimit.json().data.providers.at(-1)).toMatchObject({
      name: 'n'.repeat(60),
      endpoint: 'https://api.example.com/' + 'p'.repeat(276),
      model: 'm'.repeat(120),
      hasKey: true,
    })

    let res = await c.post('settings/providers', {
      id: 'builtin',
      name: 'Nope',
      endpoint: valid.endpoint,
      model: 'x',
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toContain('内置')
    res = await c.post('settings/providers', {
      id: 'p_ffffffffffff',
      name: 'Nope',
      endpoint: valid.endpoint,
      model: 'x',
    })
    expect(res.statusCode).toBe(404)
    res = await c.post('settings/providers/remove', { id: 'builtin' })
    expect(res.statusCode).toBe(400)
    const data = await c.settings()
    expect(data.providers[0]).toMatchObject({
      id: 'builtin',
      name: 'DeepSeek 官方',
      endpoint: 'http://127.0.0.1:1/v1',
      model: 'builtin-model',
    })
  } finally {
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('settings: persisted values survive restart and corrupt rows fall back without leaking or overwriting', async () => {
  const dir = tempDir('settings-persist')
  const dbPath = join(dir, 'workbench.sqlite')
  const options: Options = {
    dir,
    route: {
      key: 'builtin-key',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  let api: Api | undefined
  const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    api = app(dbPath, options)
    let c = helpers(api)
    let res = await c.post('settings/providers', {
      name: 'Persisted',
      endpoint: 'https://api.example.com/v1',
      model: 'm',
      apiKey: 'sk-persist-secret',
    })
    expect(res.statusCode).toBe(200)
    const id = res.json().data.activeId
    await api.close()
    api = undefined

    api = app(dbPath, options)
    c = helpers(api)
    res = await c.get('settings')
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('sk-persist-secret')
    expect(res.json().data.activeId).toBe(id)
    expect(res.json().data.providers[1]).toMatchObject({
      id,
      name: 'Persisted',
      hasKey: true,
      active: true,
    })
    await api.close()
    api = undefined

    const raw = openDatabase(dbPath)
    raw
      .prepare("UPDATE settings SET value_json=? WHERE key='model.providers'")
      .run('{damaged-json sk-corrupt-secret')
    raw.close()

    api = app(dbPath, options)
    c = helpers(api)
    res = await c.get('settings')
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('sk-corrupt-secret')
    expect(res.json().data.activeId).toBe('builtin')
    expect(res.json().data.providers).toHaveLength(1)
    const warnings = spy.mock.calls.map((call) => call.join(' '))
    expect(warnings.length).toBeGreaterThan(0)
    expect(warnings.join(' ')).not.toContain('sk-corrupt-secret')

    const check = openDatabase(dbPath)
    try {
      const row = check
        .prepare("SELECT value_json FROM settings WHERE key='model.providers'")
        .pluck()
        .get() as string
      expect(row).toContain('sk-corrupt-secret')
    } finally {
      check.close()
    }

    // A later explicit save replaces the damaged row with valid JSON.
    res = await c.post('settings/providers', {
      name: 'Again',
      endpoint: 'http://localhost:11434/v1',
      model: 'm',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.providers[1]).toMatchObject({
      name: 'Again',
      active: true,
    })
  } finally {
    spy.mockRestore()
    if (api) await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('bootstrap and health expose the resolved provider, readiness and offline state', async () => {
  const dir = tempDir('model-state')
  const make = (offline: boolean, key: string) =>
    app(':memory:', {
      dir,
      offline,
      route: {
        key,
        model: 'builtin-model',
        endpoint: 'http://127.0.0.1:1/v1',
      },
    })
  let api: Api | undefined
  try {
    api = make(false, 'builtin-key')
    let c = helpers(api)
    let boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      model: 'builtin-model',
      provider: 'DeepSeek 官方',
      modelReady: true,
    })
    let health = (await c.get('health')).json().data
    expect(health).toMatchObject({
      model: 'builtin-model',
      provider: 'DeepSeek 官方',
      modelReady: true,
    })
    let res = await c.post('settings/providers', {
      name: 'Custom',
      endpoint: 'https://api.example.com/v1',
      model: 'custom-model',
      apiKey: 'sk-health-secret',
    })
    expect(res.statusCode).toBe(200)
    boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      model: 'custom-model',
      provider: 'Custom',
      modelReady: true,
    })
    health = (await c.get('health')).json().data
    expect(health).toMatchObject({
      model: 'custom-model',
      provider: 'Custom',
      modelReady: true,
    })
    expect(JSON.stringify(boot)).not.toContain('sk-health-secret')
    expect(JSON.stringify(health)).not.toContain('sk-health-secret')
    await api.close()
    api = undefined

    api = make(false, '')
    c = helpers(api)
    boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      model: 'builtin-model',
      provider: 'DeepSeek 官方',
      modelReady: false,
    })
    health = (await c.get('health')).json().data
    expect(health).toMatchObject({
      model: 'builtin-model',
      provider: 'DeepSeek 官方',
      modelReady: false,
    })
    await api.close()
    api = undefined

    api = make(true, '')
    c = helpers(api)
    boot = (await c.get('bootstrap')).json().data
    expect(boot.model).toBe('offline')
    expect(boot.modelReady).toBe(false)
    expect(boot.provider).toBeUndefined()
    health = (await c.get('health')).json().data
    expect(health.model).toBe('offline')
    expect(health.modelReady).toBe(false)
    expect(health.provider).toBeUndefined()

    // Offline mode still allows saving settings and switching custom providers.
    res = await c.post('settings/providers', {
      name: 'Offline custom',
      endpoint: 'http://127.0.0.1:8000/v1',
      model: 'local-model',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.offline).toBe(true)
    expect(res.json().data.activeId).toMatch(/^p_[0-9a-f]{12}$/)
    res = await c.post('settings/active', { id: 'builtin' })
    expect(res.statusCode).toBe(400)
    boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      model: 'offline',
      modelReady: false,
    })
    expect(boot.provider).toBeUndefined()
  } finally {
    if (api) await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('runtime routing: new sessions use the active provider and existing sessions keep their providerId', async () => {
  const dir = tempDir('provider-route')
  const options: Options = {
    dir,
    route: {
      key: 'builtin-key',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  let db = openDatabase(':memory:')
  let live: ReturnType<typeof liveService> | undefined
  try {
    live = liveService(db, options, () => {})
    const first = saveProvider(db, options, {
      name: 'First',
      endpoint: 'http://127.0.0.1:9010/v1',
      model: 'shared-model',
      apiKey: 'first-key',
    })
    const firstId = first.activeId
    const sidFirst = live.create('prj13', 'chat')
    const second = saveProvider(db, options, {
      name: 'Second',
      endpoint: 'http://127.0.0.1:9020/v1',
      model: 'shared-model',
      apiKey: 'second-key',
    })
    const secondId = second.activeId
    expect(firstId).not.toBe(secondId)
    const sidSecond = live.create('prj13', 'chat')
    const routeJson = (sid: string, epoch: number) =>
      JSON.parse(
        String(
          db
            .prepare(
              'SELECT route_json FROM runtime_segments WHERE session_id=? AND epoch=?',
            )
            .pluck()
            .get(sid, epoch),
        ),
      )
    let segment = routeJson(sidFirst, 1)
    expect(segment).toMatchObject({
      model: 'shared-model',
      endpoint: 'http://127.0.0.1:9010/v1',
      providerId: firstId,
    })
    expect(JSON.stringify(segment)).not.toContain('first-key')
    segment = routeJson(sidSecond, 1)
    expect(segment).toMatchObject({
      model: 'shared-model',
      endpoint: 'http://127.0.0.1:9020/v1',
      providerId: secondId,
    })
    expect(JSON.stringify(segment)).not.toContain('second-key')

    // Editing First takes effect for its existing sessions without stealing the
    // active selection from Second; omitting apiKey keeps the old key.
    const edited = saveProvider(db, options, {
      id: firstId,
      name: 'First edited',
      endpoint: 'http://127.0.0.1:9011/v1',
      model: 'first-edited-model',
    })
    expect(edited.activeId).toBe(secondId)
    expect(edited.providers[1]).toMatchObject({
      id: firstId,
      name: 'First edited',
      endpoint: 'http://127.0.0.1:9011/v1',
      model: 'first-edited-model',
      hasKey: true,
      active: false,
    })
    const storedRaw = String(
      db
        .prepare("SELECT value_json FROM settings WHERE key='model.providers'")
        .pluck()
        .get(),
    )
    expect(JSON.parse(storedRaw).providers[0].apiKey).toBe('first-key')

    const sessionRow = (sid: string) =>
      db
        .prepare(
          'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
        )
        .get(sid) as Session
    // No explicit model: the existing session must keep First even though Second is
    // active now and both providers use the same model name.
    db.prepare(
      "UPDATE runtime_segments SET state='finished' WHERE session_id=?",
    ).run(sidFirst)
    const begun = live.begin(sessionRow(sidFirst), 'continue')
    expect(begun.sessionId).toBe(sidFirst)
    expect(routeJson(sidFirst, 2)).toMatchObject({
      model: 'first-edited-model',
      endpoint: 'http://127.0.0.1:9011/v1',
      providerId: firstId,
    })

    db.prepare(
      "UPDATE runtime_segments SET state='finished' WHERE session_id=?",
    ).run(sidSecond)
    live.begin(sessionRow(sidSecond), 'continue')
    expect(routeJson(sidSecond, 2)).toMatchObject({
      model: 'shared-model',
      endpoint: 'http://127.0.0.1:9020/v1',
      providerId: secondId,
    })
  } finally {
    if (live) await live.close()
    db.close()
  }

  // Builtin selected without a key fails with a clear 403 and never writes a turn.
  db = openDatabase(':memory:')
  try {
    live = liveService(
      db,
      {
        dir: join(dir, 'nokey'),
        route: {
          key: '',
          model: 'builtin-model',
          endpoint: 'http://127.0.0.1:1/v1',
        },
      },
      () => {},
    )
    const sid = live.create('prj13', 'chat')
    const session = db
      .prepare(
        'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
      )
      .get(sid) as Session
    const builtinError = (() => {
      try {
        live!.begin(session, 'hello')
      } catch (e) {
        return e
      }
    })() as WorkspaceError | undefined
    expect(builtinError).toBeInstanceOf(WorkspaceError)
    expect(builtinError!.statusCode).toBe(403)
    expect(builtinError!.message).toContain('未配置密钥')
    const explicitError = (() => {
      try {
        live!.begin(session, 'hello', 'builtin-model')
      } catch (e) {
        return e
      }
    })() as any
    expect(explicitError?.statusCode).toBe(403)
    const unknownError = (() => {
      try {
        live!.begin(session, 'hello', 'missing-model')
      } catch (e) {
        return e
      }
    })() as any
    expect(unknownError?.statusCode).toBe(409)
    expect(Number(db.prepare('SELECT count(*) FROM turns').pluck().get())).toBe(
      0,
    )
  } finally {
    if (live) await live.close()
    db.close()
  }

  // Offline keeps the existing 403 before any route/network work.
  db = openDatabase(':memory:')
  try {
    live = liveService(
      db,
      {
        ...options,
        dir: join(dir, 'offline'),
        offline: true,
      },
      () => {},
    )
    const sid = live.create('prj13', 'chat')
    const session = db
      .prepare(
        'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
      )
      .get(sid) as Session
    const offlineError = (() => {
      try {
        live!.begin(session, 'hello')
      } catch (e) {
        return e
      }
    })() as WorkspaceError | undefined
    expect(offlineError).toBeInstanceOf(WorkspaceError)
    expect(offlineError!.statusCode).toBe(403)
    expect(offlineError!.message).toContain('本机工程模式未启用模型')
    expect(Number(db.prepare('SELECT count(*) FROM turns').pluck().get())).toBe(
      0,
    )
  } finally {
    if (live) await live.close()
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('runtime routing: editing an endpoint cannot move non-loopback history onto loopback', async () => {
  const dir = tempDir('provider-endpoint-safety')
  const options: Options = {
    dir,
    route: {
      key: 'builtin-key',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  const db = openDatabase(':memory:')
  let live: ReturnType<typeof liveService> | undefined
  try {
    live = liveService(db, options, () => {})
    const remote = saveProvider(db, options, {
      name: 'Remote',
      endpoint: 'https://api.example.com/v1',
      model: 'remote-model',
      apiKey: 'remote-key',
    })
    const remoteId = remote.activeId
    const sid = live.create('prj13', 'chat')
    const routeJson = () =>
      JSON.parse(
        String(
          db
            .prepare(
              'SELECT route_json FROM runtime_segments WHERE session_id=?',
            )
            .pluck()
            .get(sid),
        ),
      )
    expect(routeJson()).toMatchObject({
      model: 'remote-model',
      endpoint: 'https://api.example.com/v1',
      providerId: remoteId,
    })

    const edited = saveProvider(db, options, {
      id: remoteId,
      name: 'Remote',
      endpoint: 'http://127.0.0.1:9012/v1',
      model: 'remote-model',
    })
    expect(edited.activeId).toBe(remoteId)
    expect(edited.providers[1].endpoint).toBe('http://127.0.0.1:9012/v1')
    const session = db
      .prepare(
        'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
      )
      .get(sid) as Session
    let error: any
    try {
      live.begin(session, 'continue')
    } catch (e) {
      error = e
    }
    expect(error?.statusCode).toBe(409)
    expect(error?.message).toContain('新建会话')
    expect(Number(db.prepare('SELECT count(*) FROM turns').pluck().get())).toBe(
      0,
    )
  } finally {
    if (live) await live.close()
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('runtime routing: removing a provider never retargets its session to a lookalike provider', async () => {
  const dir = tempDir('provider-deleted')
  const options: Options = {
    dir,
    route: {
      key: 'builtin-key',
      model: 'builtin-model',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  }
  const db = openDatabase(':memory:')
  let live: ReturnType<typeof liveService> | undefined
  try {
    live = liveService(db, options, () => {})
    const first = saveProvider(db, options, {
      name: 'First',
      endpoint: 'http://127.0.0.1:9021/v1',
      model: 'shared-model',
      apiKey: 'first-key',
    })
    const firstId = first.activeId
    const sid = live.create('prj13', 'chat')
    // Same model and endpoint, different provider identity and key.
    saveProvider(db, options, {
      name: 'Lookalike',
      endpoint: 'http://127.0.0.1:9021/v1',
      model: 'shared-model',
      apiKey: 'second-key',
    })
    removeProvider(db, options, firstId)
    db.prepare(
      "UPDATE runtime_segments SET state='finished' WHERE session_id=?",
    ).run(sid)
    const session = db
      .prepare(
        'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
      )
      .get(sid) as Session
    let error: any
    try {
      live.begin(session, 'continue')
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(WorkspaceError)
    expect(error.statusCode).toBe(409)
    expect(error.message).toMatch(/新建会话/)
    expect(Number(db.prepare('SELECT count(*) FROM turns').pluck().get())).toBe(
      0,
    )
  } finally {
    if (live) await live.close()
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('provider endpoints: loopback helper accepts the hosts allowed by validation', () => {
  for (const endpoint of [
    'http://localhost:8000/v1',
    'http://127.0.0.1:8000/v1',
    'http://[::1]:8000/v1',
  ])
    expect(isLoopbackEndpoint(endpoint)).toBe(true)
  expect(isLoopbackEndpoint('https://api.example.com/v1')).toBe(false)
  expect(isLoopbackEndpoint('not a url')).toBe(false)
})

test('DeepSeek official builtin exposes flash/pro catalog and thinking levels in bootstrap', async () => {
  const dir = tempDir('ds-catalog')
  const options: Options = {
    dir,
    route: {
      key: 'ds-secret',
      model: DEEPSEEK_DEFAULT_MODEL,
      endpoint: 'http://127.0.0.1:1/v1',
    },
    builtinModels: [...DEEPSEEK_MODELS],
  }
  let api: Api | undefined
  try {
    expect(DEEPSEEK_DEFAULT_MODEL).toBe('deepseek-flash')
    expect(DEEPSEEK_ENDPOINT).toBe('https://api.deepseek.com/v1')
    expect([...DEEPSEEK_MODELS]).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
    api = app(':memory:', options)
    const c = helpers(api)
    let boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      provider: 'DeepSeek 官方',
      providerId: 'builtin',
      model: 'deepseek-flash',
      modelReady: true,
    })
    const builtinChoices = [
      {
        id: 'builtin::deepseek-flash',
        providerId: 'builtin',
        providerName: 'DeepSeek 官方',
        model: 'deepseek-flash',
        label: 'DeepSeek 官方 · deepseek-flash',
        ready: true,
        reasoningEfforts: ['off', 'low', 'high', 'max'],
        defaultReasoningEffort: 'high',
      },
      {
        id: 'builtin::deepseek-v4-pro',
        providerId: 'builtin',
        providerName: 'DeepSeek 官方',
        model: 'deepseek-v4-pro',
        label: 'DeepSeek 官方 · deepseek-v4-pro',
        ready: true,
        reasoningEfforts: ['off', 'low', 'high', 'max'],
        defaultReasoningEffort: 'high',
      },
    ]
    expect(boot.modelSelections).toEqual(builtinChoices)
    expect(JSON.stringify(boot)).not.toContain('ds-secret')

    const saved = await c.post('settings/providers', {
      name: 'My DS Gateway',
      endpoint: 'http://127.0.0.1:9999/v1',
      model: 'gateway-deepseek',
      apiKey: 'gateway-secret',
    })
    expect(saved.statusCode).toBe(200)
    const customId = saved.json().data.activeId
    boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      provider: 'My DS Gateway',
      providerId: customId,
      model: 'gateway-deepseek',
      modelReady: true,
    })
    expect(boot.modelSelections).toEqual([
      ...builtinChoices,
      {
        id: customId + '::gateway-deepseek',
        providerId: customId,
        providerName: 'My DS Gateway',
        model: 'gateway-deepseek',
        label: 'My DS Gateway · gateway-deepseek',
        ready: true,
        reasoningEfforts: [],
      },
    ])
    expect(JSON.stringify(boot)).not.toContain('gateway-secret')

    const created = await api.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: {
        ...LOCAL,
        'idempotency-key': 'ds-catalog-session-1',
        'x-fpe-action': 'user',
      },
      payload: { projectId: 'prj13', mode: 'chat' },
    })
    expect(created.statusCode).toBe(201)
    const sid = created.json().data.id
    const current = await c.get('sessions/' + sid + '/model')
    expect(current.statusCode).toBe(200)
    expect(current.json().data).toEqual({
      providerId: customId,
      model: 'gateway-deepseek',
    })
  } finally {
    if (api) await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('runtime routing: DeepSeek model + thinking depth are per-session and switch safely', async () => {
  const dir = tempDir('ds-reasoning-route')
  const options: Options = {
    dir,
    route: {
      key: 'ds-key',
      model: DEEPSEEK_DEFAULT_MODEL,
      endpoint: 'http://127.0.0.1:1/v1',
    },
    builtinModels: [...DEEPSEEK_MODELS],
  }
  const db = openDatabase(':memory:')
  let live: ReturnType<typeof liveService> | undefined
  try {
    live = liveService(db, options, () => {})
    const sid = live.create('prj13', 'chat')
    expect(live.sessionModel(sid)).toEqual({
      providerId: 'builtin',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    })
    const rows = () =>
      (
        db
          .prepare(
            'SELECT epoch,state,route_json,profile_sha FROM runtime_segments WHERE session_id=? ORDER BY epoch',
          )
          .all(sid) as any[]
      ).map((row) => ({ ...row, route: JSON.parse(row.route_json) }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0].route).toMatchObject({
      providerId: 'builtin',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    })
    const session = () =>
      db
        .prepare(
          'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
        )
        .get(sid) as Session
    const finish = () => {
      db.prepare(
        "UPDATE runtime_segments SET state='finished' WHERE session_id=?",
      ).run(sid)
      db.prepare("UPDATE turns SET status='finished' WHERE session_id=?").run(
        sid,
      )
    }
    const thrown = (fn: () => unknown) => {
      try {
        fn()
      } catch (error) {
        return error as WorkspaceError
      }
      return undefined
    }

    live.begin(session(), 'pro max', {
      providerId: 'builtin',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    expect(live.sessionModel(sid)).toEqual({
      providerId: 'builtin',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    let list = rows()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ epoch: 1, state: 'running' })
    expect(list[0].route).toMatchObject({
      providerId: 'builtin',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    expect(list[0].route.branch).toBeTruthy()
    expect(JSON.stringify(list[0].route)).not.toContain('ds-key')
    finish()

    // Changing only the thinking depth also starts a fresh branch/profile.
    live.begin(session(), 'pro low', {
      providerId: 'builtin',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'low',
    })
    expect(live.sessionModel(sid)).toEqual({
      providerId: 'builtin',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'low',
    })
    list = rows()
    expect(list).toHaveLength(2)
    expect(list[1].route).toMatchObject({
      providerId: 'builtin',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'low',
    })
    expect(list[1].route.branch).not.toBe(list[0].route.branch)
    finish()

    const unsupported = thrown(() =>
      live!.begin(session(), 'bad depth', {
        providerId: 'builtin',
        model: 'deepseek-v4-pro',
        reasoningEffort: 'medium' as any,
      }),
    )
    expect(unsupported).toBeInstanceOf(WorkspaceError)
    expect(unsupported!.statusCode).toBe(400)
    const unknown = thrown(() =>
      live!.begin(session(), 'unknown model', {
        providerId: 'builtin',
        model: 'missing-model',
        reasoningEffort: 'high',
      }),
    )
    expect(unknown).toBeInstanceOf(WorkspaceError)
    expect(unknown!.statusCode).toBe(409)
    expect(live.sessionModel(sid).model).toBe('deepseek-v4-pro')

    const custom = saveProvider(db, options, {
      name: 'Gateway',
      endpoint: 'http://127.0.0.1:9021/v1',
      model: 'custom-model',
      apiKey: 'gateway-key',
    })
    const customId = custom.activeId
    const customEffort = thrown(() =>
      live!.begin(session(), 'custom with depth', {
        providerId: customId,
        model: 'custom-model',
        reasoningEffort: 'low',
      }),
    )
    expect(customEffort).toBeInstanceOf(WorkspaceError)
    expect(customEffort!.statusCode).toBe(400)
    expect(customEffort!.message).toContain('不支持调整思考深度')

    live.begin(session(), 'custom default', {
      providerId: customId,
      model: 'custom-model',
    })
    expect(live.sessionModel(sid)).toEqual({
      providerId: customId,
      model: 'custom-model',
    })
    list = rows()
    expect(list.at(-1)!.route.providerId).toBe(customId)
    expect(list.at(-1)!.route.reasoningEffort).toBeUndefined()
  } finally {
    if (live) await live.close()
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('DeepSeek official API key can be saved locally, kept private, cleared and survives restart', async () => {
  const dir = tempDir('ds-builtin-key')
  const dbPath = join(dir, 'workbench.sqlite')
  const options: Options = {
    dir,
    route: {
      key: '',
      model: DEEPSEEK_DEFAULT_MODEL,
      endpoint: 'http://127.0.0.1:1/v1',
    },
    builtinModels: [...DEEPSEEK_MODELS],
  }
  let api: Api | undefined
  try {
    api = app(dbPath, options)
    let c = helpers(api)
    let boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      provider: 'DeepSeek 官方',
      providerId: 'builtin',
      modelReady: false,
    })
    expect(
      boot.modelSelections.every((item: any) => item.ready === false),
    ).toBe(true)
    let res = await c.post('settings/builtin-key', {
      apiKey: 'sk-builtin-secret',
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('sk-builtin-secret')
    expect(res.json().data).toMatchObject({
      activeId: 'builtin',
      providers: [
        {
          id: 'builtin',
          name: 'DeepSeek 官方',
          hasKey: true,
          ready: true,
          active: true,
        },
      ],
    })
    boot = (await c.get('bootstrap')).json().data
    expect(boot).toMatchObject({
      provider: 'DeepSeek 官方',
      providerId: 'builtin',
      model: 'deepseek-flash',
      modelReady: true,
    })
    expect(
      boot.modelSelections.every(
        (item: any) =>
          item.ready === true && item.defaultReasoningEffort === 'high',
      ),
    ).toBe(true)
    expect(JSON.stringify(boot)).not.toContain('sk-builtin-secret')

    let raw = openDatabase(dbPath)
    try {
      const row = raw
        .prepare("SELECT value_json FROM settings WHERE key='model.providers'")
        .get() as any
      expect(JSON.parse(row.value_json).builtinApiKey).toBe('sk-builtin-secret')
      expect(JSON.parse(row.value_json).providers).toEqual([])
    } finally {
      raw.close()
    }

    // Blank input keeps the existing key; explicit empty string clears it.
    res = await c.post('settings/builtin-key', {})
    expect(res.statusCode).toBe(200)
    expect(res.json().data.providers[0].hasKey).toBe(true)
    res = await c.post('settings/builtin-key', { apiKey: '' })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.providers[0].hasKey).toBe(false)
    expect((await c.get('bootstrap')).json().data.modelReady).toBe(false)
    res = await c.post('settings/builtin-key', { apiKey: 'sk-restart-secret' })
    expect(res.statusCode).toBe(200)

    await api.close()
    api = undefined
    api = app(dbPath, options)
    c = helpers(api)
    res = await c.get('settings')
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain('sk-restart-secret')
    expect(res.json().data.providers[0]).toMatchObject({
      id: 'builtin',
      hasKey: true,
      ready: true,
      active: true,
    })
    expect(res.json().data.activeId).toBe('builtin')
  } finally {
    if (api) await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
