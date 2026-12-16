import type Database from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Route } from '../../../packages/runtime/src/gateway.ts'
import type {
  ModelChoice,
  ModelSettings,
  ProviderInput,
  ReasoningEffort,
} from '../../../packages/contracts/src/index.ts'
import { WorkspaceError } from './workspace.ts'
import { now } from './mock.ts'

export type ProviderOptions = {
  route: Route
  /** Optional built-in model catalog (DeepSeek official: flash + pro). */
  builtinModels?: string[]
  models?: string[]
  routes?: Route[]
  offline?: boolean
}

export const BUILTIN_PROVIDER_ID = 'builtin'
export const BUILTIN_PROVIDER_NAME = 'DeepSeek 官方'
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash'
export const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/v1'
export const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const
export const DEEPSEEK_REASONING_EFFORTS: ReasoningEffort[] = [
  'off',
  'low',
  'high',
  'max',
]
export const PROVIDER_SETTINGS_KEY = 'model.providers'

const storedProvider = z.strictObject({
  id: z.string().regex(/^p_[0-9a-f]{12}$/),
  name: z.string().min(1).max(60),
  endpoint: z.string().min(1).max(300),
  model: z.string().min(1).max(120),
  apiKey: z.string().max(500),
})
const storedSettings = z.strictObject({
  activeProviderId: z.string().nullable().optional(),
  providers: z.array(storedProvider),
  builtinApiKey: z.string().max(500).optional(),
})
type StoredProvider = z.infer<typeof storedProvider>
type StoredSettings = {
  activeProviderId: string | null
  providers: StoredProvider[]
  builtinApiKey?: string
}

export type ProviderEntry = {
  id: string
  name: string
  endpoint: string
  model: string
  apiKey: string
  builtin: boolean
  ready: boolean
}
export type ResolvedRoute = Route & { providerId?: string }

const warned = new WeakSet<Database.Database>()
function warnCorrupt(db: Database.Database) {
  if (warned.has(db)) return
  warned.add(db)
  // Never log the stored value: it may contain API keys.
  console.warn('模型供应商设置无法解析，已暂时按空设置处理（原记录未改动）')
}

export function loadStoredSettings(db: Database.Database): StoredSettings {
  const raw = db
    .prepare('SELECT value_json FROM settings WHERE key=?')
    .pluck()
    .get(PROVIDER_SETTINGS_KEY) as string | undefined
  if (typeof raw !== 'string') return { activeProviderId: null, providers: [] }
  try {
    const parsed = storedSettings.safeParse(JSON.parse(raw))
    if (parsed.success)
      return {
        activeProviderId: parsed.data.activeProviderId ?? null,
        providers: parsed.data.providers,
        ...(parsed.data.builtinApiKey !== undefined
          ? { builtinApiKey: parsed.data.builtinApiKey }
          : {}),
      }
  } catch {}
  warnCorrupt(db)
  return { activeProviderId: null, providers: [] }
}

function saveStoredSettings(db: Database.Database, settings: StoredSettings) {
  db.prepare(
    'INSERT INTO settings(key,value_json,version,updated_at) VALUES(?,?,1,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,version=settings.version+1,updated_at=excluded.updated_at',
  ).run(PROVIDER_SETTINGS_KEY, JSON.stringify(settings), now())
}

function builtinEntry(
  opt: ProviderOptions,
  storedApiKey?: string,
): ProviderEntry {
  const apiKey = storedApiKey || opt.route.key
  return {
    id: BUILTIN_PROVIDER_ID,
    name: BUILTIN_PROVIDER_NAME,
    endpoint: opt.route.endpoint,
    model: opt.route.model,
    apiKey,
    builtin: true,
    ready: Boolean(apiKey),
  }
}

function builtinModelIds(opt: ProviderOptions): string[] {
  const configured =
    opt.builtinModels && opt.builtinModels.length > 0
      ? opt.builtinModels
      : [opt.route.model]
  const ids: string[] = []
  for (const model of [opt.route.model, ...configured]) {
    if (model && !ids.includes(model)) ids.push(model)
  }
  return ids
}

export function builtinSupportsReasoning(opt: ProviderOptions): boolean {
  return Boolean(opt.builtinModels && opt.builtinModels.length > 0)
}

export function builtinReasoningEfforts(
  opt: ProviderOptions,
): ReasoningEffort[] {
  return builtinSupportsReasoning(opt) ? [...DEEPSEEK_REASONING_EFFORTS] : []
}

export function builtinDefaultReasoningEffort(
  opt: ProviderOptions,
): ReasoningEffort | undefined {
  return builtinSupportsReasoning(opt) ? 'high' : undefined
}

function selectionKey(providerId: string, model: string): string {
  return providerId + '::' + model
}

export function modelSelections(
  db: Database.Database,
  opt: ProviderOptions,
): ModelChoice[] {
  const stored = loadStoredSettings(db)
  const builtin = builtinEntry(opt, stored.builtinApiKey)
  const efforts = builtinReasoningEfforts(opt)
  const defaultEffort = builtinDefaultReasoningEffort(opt)
  const choices: ModelChoice[] = builtinModelIds(opt).map((model) => ({
    id: selectionKey(BUILTIN_PROVIDER_ID, model),
    providerId: BUILTIN_PROVIDER_ID,
    providerName: builtin.name,
    model,
    label: builtin.name + ' · ' + model,
    ready: builtin.ready,
    reasoningEfforts: efforts,
    ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
  }))
  for (const provider of stored.providers) {
    choices.push({
      id: selectionKey(provider.id, provider.model),
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      label: provider.name + ' · ' + provider.model,
      ready: true,
      reasoningEfforts: [],
    })
  }
  return choices
}
function customEntry(provider: StoredProvider): ProviderEntry {
  return {
    id: provider.id,
    name: provider.name,
    endpoint: provider.endpoint,
    model: provider.model,
    apiKey: provider.apiKey,
    builtin: false,
    ready: true,
  }
}

function resolveEntry(
  providers: StoredProvider[],
  savedActiveId: string | null,
  opt: ProviderOptions,
  builtinApiKey?: string,
): ProviderEntry {
  const builtin = builtinEntry(opt, builtinApiKey)
  const customs = providers.map(customEntry)
  if (savedActiveId === builtin.id) {
    if (builtin.ready) return builtin
  } else {
    const saved = customs.find(
      (provider) => provider.id === savedActiveId && provider.ready,
    )
    if (saved) return saved
  }
  if (builtin.ready) return builtin
  const firstReady = customs.find((provider) => provider.ready)
  return firstReady ?? builtin
}

function view(settings: StoredSettings, opt: ProviderOptions): ModelSettings {
  const active = resolveEntry(
    settings.providers,
    settings.activeProviderId,
    opt,
    settings.builtinApiKey,
  )
  return {
    offline: Boolean(opt.offline),
    activeId: active.id,
    providers: [
      builtinEntry(opt, settings.builtinApiKey),
      ...settings.providers.map(customEntry),
    ].map((entry) => ({
      id: entry.id,
      name: entry.name,
      endpoint: entry.endpoint,
      model: entry.model,
      builtin: entry.builtin,
      hasKey: Boolean(entry.apiKey),
      ready: entry.ready,
      active: entry.id === active.id,
    })),
  }
}

export function resolveActiveProvider(
  db: Database.Database,
  opt: ProviderOptions,
): ProviderEntry {
  const stored = loadStoredSettings(db)
  return resolveEntry(
    stored.providers,
    stored.activeProviderId,
    opt,
    stored.builtinApiKey,
  )
}

export function modelSettingsView(
  db: Database.Database,
  opt: ProviderOptions,
): ModelSettings {
  return view(loadStoredSettings(db), opt)
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(endpoint).hostname.toLowerCase())
  } catch {
    return false
  }
}

export function normalizeEndpoint(raw: string): string {
  const value = raw.trim().replace(/\/+$/, '')
  if (!value)
    throw new WorkspaceError('请填写模型服务的 endpoint（到 /v1 即可）')
  if (value.length > 300)
    throw new WorkspaceError('endpoint 不能超过 300 个字符')
  if (value.includes('?') || value.includes('#'))
    throw new WorkspaceError('endpoint 不能包含查询参数或片段（#）')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new WorkspaceError('endpoint 不是有效的 URL 地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new WorkspaceError('endpoint 仅支持 http/https 地址')
  if (url.username || url.password)
    throw new WorkspaceError('endpoint 不能包含账号或密码')
  if (url.search || url.hash)
    throw new WorkspaceError('endpoint 不能包含查询参数或片段（#）')
  if (
    url.protocol === 'http:' &&
    !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  )
    throw new WorkspaceError(
      '非本机模型服务必须使用 https（仅 localhost、127.0.0.1、[::1] 允许 http）',
    )
  if (/\/chat\/completions$/i.test(url.pathname.replace(/\/+$/, '')))
    throw new WorkspaceError(
      'endpoint 请填写到 /v1 即可，不要包含 /chat/completions',
    )
  return value
}

function cleanFields(input: ProviderInput) {
  const name = input.name.trim()
  const model = input.model.trim()
  if (!name) throw new WorkspaceError('供应商名称不能为空')
  if (name.length > 60) throw new WorkspaceError('供应商名称不能超过 60 个字符')
  if (!model) throw new WorkspaceError('模型名称不能为空')
  if (model.length > 120)
    throw new WorkspaceError('模型名称不能超过 120 个字符')
  if (input.apiKey !== undefined && input.apiKey.length > 500)
    throw new WorkspaceError('API Key 不能超过 500 个字符')
  return { name, model, endpoint: normalizeEndpoint(input.endpoint) }
}

export function saveProvider(
  db: Database.Database,
  opt: ProviderOptions,
  input: ProviderInput,
): ModelSettings {
  const { name, model, endpoint } = cleanFields(input)
  return db.transaction(() => {
    const stored = loadStoredSettings(db)
    if (input.id === undefined) {
      const ids = new Set(stored.providers.map((provider) => provider.id))
      let providerId = ''
      do providerId = 'p_' + randomBytes(6).toString('hex')
      while (ids.has(providerId))
      const next: StoredSettings = {
        ...stored,
        activeProviderId: providerId,
        providers: [
          ...stored.providers,
          {
            id: providerId,
            name,
            endpoint,
            model,
            apiKey: input.apiKey ?? '',
          },
        ],
      }
      saveStoredSettings(db, next)
      return view(next, opt)
    }
    if (input.id === BUILTIN_PROVIDER_ID)
      throw new WorkspaceError('内置供应商不可修改', 400)
    const index = stored.providers.findIndex(
      (provider) => provider.id === input.id,
    )
    if (index < 0) throw new WorkspaceError('未找到该模型供应商', 404)
    const previous = stored.providers[index]
    const updated: StoredProvider = {
      ...previous,
      name,
      endpoint,
      model,
      apiKey: input.apiKey === undefined ? previous.apiKey : input.apiKey,
    }
    const providers = stored.providers.map((provider, i) =>
      i === index ? updated : provider,
    )
    const next: StoredSettings = {
      ...stored,
      activeProviderId: stored.activeProviderId,
      providers,
    }
    saveStoredSettings(db, next)
    return view(next, opt)
  })()
}

export function saveBuiltinKey(
  db: Database.Database,
  opt: ProviderOptions,
  input: { apiKey?: string },
): ModelSettings {
  return db.transaction(() => {
    const stored = loadStoredSettings(db)
    const next: StoredSettings = { ...stored }
    if (input.apiKey !== undefined) {
      const cleaned = input.apiKey.trim()
      if (cleaned) next.builtinApiKey = cleaned
      else delete next.builtinApiKey
    }
    saveStoredSettings(db, next)
    return view(next, opt)
  })()
}

export function removeProvider(
  db: Database.Database,
  opt: ProviderOptions,
  providerId: string,
): ModelSettings {
  return db.transaction(() => {
    const stored = loadStoredSettings(db)
    if (providerId === BUILTIN_PROVIDER_ID)
      throw new WorkspaceError('内置供应商不可删除', 400)
    if (!stored.providers.some((provider) => provider.id === providerId))
      throw new WorkspaceError('未找到该模型供应商', 404)
    const providers = stored.providers.filter(
      (provider) => provider.id !== providerId,
    )
    const active = resolveEntry(
      providers,
      stored.activeProviderId,
      opt,
      stored.builtinApiKey,
    )
    const next: StoredSettings = {
      ...stored,
      activeProviderId: active.id,
      providers,
    }
    saveStoredSettings(db, next)
    return view(next, opt)
  })()
}

export function setActiveProvider(
  db: Database.Database,
  opt: ProviderOptions,
  providerId: string,
): ModelSettings {
  return db.transaction(() => {
    const stored = loadStoredSettings(db)
    const target =
      providerId === BUILTIN_PROVIDER_ID
        ? builtinEntry(opt, stored.builtinApiKey)
        : stored.providers
            .map(customEntry)
            .find((provider) => provider.id === providerId)
    if (!target) throw new WorkspaceError('未找到该模型供应商', 404)
    if (target.builtin && !target.ready)
      throw new WorkspaceError(
        'DeepSeek 官方未配置密钥，请先在设置中保存 API Key、设置环境变量 DEEPSEEK_API_KEY，或选择其他模型供应商',
        400,
      )
    const next: StoredSettings = {
      ...stored,
      activeProviderId: providerId,
      providers: stored.providers,
    }
    saveStoredSettings(db, next)
    return view(next, opt)
  })()
}

function legacyRoutes(opt: ProviderOptions): Route[] {
  return [
    ...(opt.models ?? []).map((model) => ({ ...opt.route, model })),
    ...(opt.routes ?? []).map((route) => ({ ...route })),
  ]
}

function resolved(route: Route): ResolvedRoute {
  return { model: route.model, endpoint: route.endpoint, key: route.key }
}

export function routeForProvider(entry: ProviderEntry): ResolvedRoute {
  return {
    model: entry.model,
    endpoint: entry.endpoint,
    key: entry.apiKey,
    providerId: entry.id,
  }
}

export function lookupRouteByModel(
  db: Database.Database,
  opt: ProviderOptions,
  model: string,
): ResolvedRoute | undefined {
  const legacy = legacyRoutes(opt).find((route) => route.model === model)
  if (legacy) return resolved(legacy)
  const stored = loadStoredSettings(db)
  const custom = stored.providers.find((provider) => provider.model === model)
  if (custom) return routeForProvider(customEntry(custom))
  const builtin = builtinEntry(opt, stored.builtinApiKey)
  if (builtinModelIds(opt).includes(model))
    return { ...routeForProvider(builtin), model }
  return undefined
}

export function lookupRouteByProvider(
  db: Database.Database,
  opt: ProviderOptions,
  providerId: string,
): ResolvedRoute | undefined {
  const stored = loadStoredSettings(db)
  if (providerId === BUILTIN_PROVIDER_ID)
    return routeForProvider(builtinEntry(opt, stored.builtinApiKey))
  const custom = stored.providers.find((provider) => provider.id === providerId)
  return custom ? routeForProvider(customEntry(custom)) : undefined
}

export function lookupSelectedRoute(
  db: Database.Database,
  opt: ProviderOptions,
  providerId: string,
  model?: string,
): ResolvedRoute | undefined {
  if (providerId === BUILTIN_PROVIDER_ID) {
    const stored = loadStoredSettings(db)
    const builtin = builtinEntry(opt, stored.builtinApiKey)
    const wanted = model ?? builtin.model
    if (!builtinModelIds(opt).includes(wanted)) return undefined
    return { ...routeForProvider(builtin), model: wanted }
  }
  const route = lookupRouteByProvider(db, opt, providerId)
  if (!route) return undefined
  if (model !== undefined && model !== route.model) return undefined
  return route
}

export function lookupRouteByModelEndpoint(
  db: Database.Database,
  opt: ProviderOptions,
  model: string,
  endpoint: string,
): ResolvedRoute | undefined {
  const legacy = legacyRoutes(opt).find(
    (route) => route.model === model && route.endpoint === endpoint,
  )
  if (legacy) return resolved(legacy)
  const stored = loadStoredSettings(db)
  const custom = stored.providers.find(
    (provider) => provider.model === model && provider.endpoint === endpoint,
  )
  if (custom) return routeForProvider(customEntry(custom))
  const builtin = builtinEntry(opt, stored.builtinApiKey)
  if (builtinModelIds(opt).includes(model) && builtin.endpoint === endpoint)
    return { ...routeForProvider(builtin), model }
  return undefined
}
