import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Check,
  FlaskConical,
  Info,
  KeyRound,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings as SettingsIcon,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import './settings.css'
import type { ThemeMode } from './theme.ts'

type Provider = {
  id: string
  name: string
  endpoint: string
  model: string
  builtin: boolean
  hasKey: boolean
  ready: boolean
  active: boolean
}

type SettingsData = {
  offline: boolean
  activeId: string
  providers: Provider[]
}

export type SettingsProps = {
  request: (path: string, body?: unknown, mock?: boolean) => Promise<any>
  mock: boolean
  close: () => void
  onChanged: () => void
  version?: string
  theme: ThemeMode
  onThemeChange: (theme: ThemeMode) => void
}

type Section = 'appearance' | 'models' | 'about'

const SECTIONS: {
  id: Section
  label: string
  Icon: typeof Palette
}[] = [
  { id: 'appearance', label: '外观', Icon: Palette },
  { id: 'models', label: '模型供应商', Icon: Server },
  { id: 'about', label: '关于', Icon: Info },
]

const THEME_OPTIONS: {
  value: ThemeMode
  label: string
  hint: string
  Icon: typeof Moon
}[] = [
  { value: 'dark', label: '深色', hint: '始终使用深色界面', Icon: Moon },
  { value: 'light', label: '浅色', hint: '始终使用浅色界面', Icon: Sun },
  {
    value: 'system',
    label: '跟随系统',
    hint: '随系统外观自动切换',
    Icon: Monitor,
  },
]

type Draft = {
  name: string
  endpoint: string
  model: string
  apiKey: string
}

type Pending =
  | { kind: 'save' }
  | { kind: 'activate'; id: string }
  | { kind: 'delete'; id: string }

const emptyDraft: Draft = { name: '', endpoint: '', model: '', apiKey: '' }

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return fallback
}

function pendingMessage(pending: Pending | null) {
  if (!pending) return ''
  if (pending.kind === 'save') return '正在保存供应商…'
  if (pending.kind === 'activate') return '正在切换当前供应商…'
  return '正在删除供应商…'
}

export function Settings({
  request,
  mock,
  close,
  onChanged,
  version,
  theme,
  onThemeChange,
}: SettingsProps) {
  const modal = useRef<HTMLDialogElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const firstField = useRef<HTMLInputElement>(null)
  const requestRef = useRef(request)
  const uid = useId()
  const titleId = `${uid}-title`
  const appearanceTitleId = `${uid}-appearance-title`
  const themeGroupLabelId = `${uid}-theme-group-label`
  const aboutTitleId = `${uid}-about-title`
  const nameId = `${uid}-name`
  const endpointId = `${uid}-endpoint`
  const endpointHintId = `${uid}-endpoint-hint`
  const modelId = `${uid}-model`
  const apiKeyId = `${uid}-api-key`
  const [settings, setSettings] = useState<SettingsData | null>(null)
  const [section, setSection] = useState<Section>('appearance')
  const [loading, setLoading] = useState(!mock)
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [pending, setPending] = useState<Pending | null>(null)
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [clearKey, setClearKey] = useState(false)
  const [formError, setFormError] = useState('')
  const busy = pending !== null
  const editing = editingId !== null
  const editingBuiltin = editingId === 'builtin'
  const shownVersion = (version?.trim() || '1.1.1').replace(/^v/i, '')

  useEffect(() => {
    requestRef.current = request
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const element = modal.current
    if (element && !element.open) element.showModal()
  }, [])

  useEffect(() => {
    if (mock) {
      setLoading(false)
      setLoadError('')
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadError('')
    requestRef
      .current('settings')
      .then((data: SettingsData) => {
        if (!cancelled) setSettings(data)
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(errorMessage(error, '载入设置失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [mock, reload])

  useEffect(() => {
    if (formOpen) firstField.current?.focus()
  }, [formOpen, editingId])

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [section])

  const providers = settings
    ? [...settings.providers].sort(
        (left, right) => Number(right.builtin) - Number(left.builtin),
      )
    : []
  const editingHasKey = Boolean(
    editingId &&
    settings?.providers.find((provider) => provider.id === editingId)?.hasKey,
  )

  function openAdd() {
    if (inFlight.current) return
    setEditingId(null)
    setDraft(emptyDraft)
    setClearKey(false)
    setFormError('')
    setActionError('')
    setNotice('')
    setConfirmId(null)
    setFormOpen(true)
  }

  function openEdit(provider: Provider) {
    if (inFlight.current) return
    setEditingId(provider.id)
    setDraft({
      name: provider.name,
      endpoint: provider.endpoint,
      model: provider.model,
      apiKey: '',
    })
    setClearKey(false)
    setFormError('')
    setActionError('')
    setNotice('')
    setConfirmId(null)
    setFormOpen(true)
  }

  function closeForm() {
    if (inFlight.current) return
    setFormOpen(false)
    setEditingId(null)
    setDraft(emptyDraft)
    setClearKey(false)
    setFormError('')
  }

  function beginDelete(provider: Provider) {
    if (inFlight.current || provider.builtin) return
    setConfirmId(provider.id)
    setNotice('')
    setActionError('')
    setFormOpen(false)
    setEditingId(null)
    setDraft(emptyDraft)
    setClearKey(false)
    setFormError('')
  }

  async function saveProvider(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current) return
    const apiKey = draft.apiKey.trim()
    if (editingBuiltin && !apiKey && !clearKey && !editingHasKey) {
      setFormError('请输入 DeepSeek API Key')
      return
    }
    inFlight.current = true
    setPending({ kind: 'save' })
    setFormError('')
    setActionError('')
    setNotice('')
    const body: {
      id?: string
      name: string
      endpoint: string
      model: string
      apiKey?: string
    } = {
      name: draft.name.trim(),
      endpoint: draft.endpoint.trim(),
      model: draft.model.trim(),
    }
    if (editingId !== null) body.id = editingId
    if (editingId !== null && clearKey) body.apiKey = ''
    else if (apiKey) body.apiKey = apiKey
    let updated: SettingsData | undefined
    try {
      updated = (await requestRef.current(
        editingBuiltin ? 'settings/builtin-key' : 'settings/providers',
        editingBuiltin
          ? {
              ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}),
            }
          : body,
        false,
      )) as SettingsData
    } catch (error: unknown) {
      if (mounted.current) setFormError(errorMessage(error, '保存供应商失败'))
    } finally {
      inFlight.current = false
      if (mounted.current) setPending(null)
    }
    if (!updated) return
    if (mounted.current) {
      setSettings(updated)
      setFormOpen(false)
      setEditingId(null)
      setDraft(emptyDraft)
      setClearKey(false)
      setFormError('')
      setActionError('')
      setConfirmId(null)
      setNotice(editingBuiltin ? '已保存内置模型密钥' : '已保存供应商')
    }
    onChanged()
  }

  async function activateProvider(provider: Provider) {
    if (inFlight.current || !provider.ready) return
    if (provider.active || provider.id === settings?.activeId) return
    inFlight.current = true
    setPending({ kind: 'activate', id: provider.id })
    setActionError('')
    setNotice('')
    let updated: SettingsData | undefined
    try {
      updated = (await requestRef.current(
        'settings/active',
        { id: provider.id },
        false,
      )) as SettingsData
    } catch (error: unknown) {
      if (mounted.current)
        setActionError(errorMessage(error, '切换当前供应商失败'))
    } finally {
      inFlight.current = false
      if (mounted.current) setPending(null)
    }
    if (!updated) return
    if (mounted.current) {
      setSettings(updated)
      setConfirmId(null)
      setNotice('已切换当前供应商')
    }
    onChanged()
  }

  async function removeProvider(provider: Provider) {
    if (inFlight.current || provider.builtin) return
    inFlight.current = true
    setPending({ kind: 'delete', id: provider.id })
    setActionError('')
    setNotice('')
    let updated: SettingsData | undefined
    try {
      updated = (await requestRef.current(
        'settings/providers/remove',
        { id: provider.id },
        false,
      )) as SettingsData
    } catch (error: unknown) {
      if (mounted.current) setActionError(errorMessage(error, '删除供应商失败'))
    } finally {
      inFlight.current = false
      if (mounted.current) setPending(null)
    }
    if (!updated) return
    if (mounted.current) {
      setSettings(updated)
      setConfirmId(null)
      setNotice('已删除供应商')
    }
    onChanged()
  }

  return (
    <dialog
      ref={modal}
      className="settings-dialog"
      aria-labelledby={titleId}
      aria-busy={busy}
      onCancel={close}
    >
      <header className="settings-header">
        <div className="settings-heading">
          <span className="settings-heading-icon" aria-hidden="true">
            <SettingsIcon />
          </span>
          <div className="settings-heading-text">
            <h2 id={titleId} className="settings-title">
              设置
            </h2>
            <p className="settings-subtitle">管理外观、模型供应商与版本信息</p>
          </div>
        </div>
        <button
          type="button"
          className="settings-close"
          aria-label="关闭设置"
          title="关闭设置"
          onClick={close}
        >
          <X aria-hidden="true" />
        </button>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          {SECTIONS.map(({ id, label, Icon }) => {
            const active = section === id
            return (
              <button
                key={id}
                type="button"
                className={
                  'settings-nav-item' +
                  (active ? ' settings-nav-item-active' : '')
                }
                aria-current={active ? 'page' : undefined}
                onClick={() => setSection(id)}
              >
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </button>
            )
          })}
        </nav>

        <div ref={bodyRef} className="settings-body">
          {section === 'appearance' && (
            <section
              className="settings-pane settings-appearance"
              aria-labelledby={appearanceTitleId}
            >
              <div className="settings-pane-head">
                <h3 id={appearanceTitleId} className="settings-section-title">
                  外观
                </h3>
                <p className="settings-desc">
                  选择界面主题。固定的深色或浅色主题会始终生效，跟随系统会随系统外观自动切换。
                </p>
              </div>

              <div
                className="settings-theme-panel"
                role="group"
                aria-labelledby={themeGroupLabelId}
              >
                <h4 id={themeGroupLabelId} className="settings-group-title">
                  主题
                </h4>
                <div className="settings-theme-options">
                  {THEME_OPTIONS.map(({ value, label, hint, Icon }) => {
                    const selected = theme === value
                    const hintId = `${uid}-theme-${value}-hint`
                    return (
                      <button
                        key={value}
                        type="button"
                        className="settings-theme-option"
                        aria-pressed={selected}
                        aria-label={label}
                        aria-describedby={hintId}
                        onClick={() => onThemeChange(value)}
                      >
                        <span className="settings-theme-option-top">
                          <span
                            className="settings-theme-option-icon"
                            aria-hidden="true"
                          >
                            <Icon />
                          </span>
                          {selected && (
                            <span
                              className="settings-theme-option-check"
                              aria-hidden="true"
                            >
                              <Check />
                            </span>
                          )}
                        </span>
                        <span className="settings-theme-option-label">
                          {label}
                        </span>
                        <span
                          id={hintId}
                          className="settings-theme-option-hint"
                        >
                          {hint}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <p className="settings-theme-note">
                <Info aria-hidden="true" />
                <span>主题会立即生效，并保存在本机浏览器。</span>
              </p>
            </section>
          )}

          {section === 'about' && (
            <section
              className="settings-pane settings-about"
              aria-labelledby={aboutTitleId}
            >
              <div className="settings-pane-head">
                <h3 id={aboutTitleId} className="settings-section-title">
                  关于
                </h3>
                <p className="settings-desc">版本信息与本机数据说明。</p>
              </div>

              <div className="settings-about-card">
                <div className="settings-about-brand">
                  <span className="settings-about-mark" aria-hidden="true">
                    <Info />
                  </span>
                  <div className="settings-about-brand-text">
                    <strong className="settings-about-name">
                      FPGA Expert Agent
                    </strong>
                    <span className="settings-about-version">
                      v{shownVersion}
                    </span>
                  </div>
                </div>
                <dl className="settings-about-list">
                  <div className="settings-about-row">
                    <dt>使用范围</dt>
                    <dd>本机单机试用限定</dd>
                  </div>
                  <div className="settings-about-row">
                    <dt>模型供应商配置</dt>
                    <dd>保存在本机应用数据库</dd>
                  </div>
                  <div className="settings-about-row">
                    <dt>主题偏好</dt>
                    <dd>保存在本机浏览器</dd>
                  </div>
                  <div className="settings-about-row">
                    <dt>硬件访问</dt>
                    <dd>禁用</dd>
                  </div>
                </dl>
              </div>
            </section>
          )}

          {section === 'models' && mock && (
            <div className="settings-mock" role="note">
              <FlaskConical aria-hidden="true" />
              <div>
                <strong>模拟模式</strong>
                <p>当前处于模拟模式，不会读取或保存本机供应商配置。</p>
              </div>
            </div>
          )}

          {section === 'models' && !mock && (
            <>
              <div className="settings-section-head">
                <div>
                  <h3 className="settings-section-title">模型供应商</h3>
                  <p className="settings-desc">
                    {
                      '当前模型供应商作为新会话默认值；对话卡片可按会话另选模型与思考深度。配置只保存在本机，API Key 不会回显。'
                    }
                  </p>
                  <p className="settings-desc">
                    内置 DeepSeek 官方提供 deepseek-flash 与
                    deepseek-v4-pro；API Key
                    可在下方内置卡片中保存到本机，也可由启动环境变量
                    DEEPSEEK_API_KEY 提供。也可以添加自定义兼容供应商。
                  </p>
                </div>
                {settings && !loading && !loadError && !formOpen && (
                  <button
                    type="button"
                    className="settings-btn settings-btn-add"
                    disabled={busy}
                    onClick={openAdd}
                  >
                    <Plus aria-hidden="true" />
                    添加供应商
                  </button>
                )}
              </div>

              {busy && (
                <div className="settings-busy" aria-live="polite">
                  <RefreshCw className="settings-spin" aria-hidden="true" />
                  {pendingMessage(pending)}
                </div>
              )}
              {notice && (
                <div className="settings-notice" role="status">
                  {notice}
                </div>
              )}
              {actionError && (
                <div className="settings-alert" role="alert">
                  {actionError}
                </div>
              )}

              {loading ? (
                <div className="settings-loading" aria-live="polite">
                  正在载入设置…
                </div>
              ) : loadError ? (
                <div className="settings-load-error">
                  <div className="settings-alert" role="alert">
                    {loadError}
                  </div>
                  <button
                    type="button"
                    className="settings-btn"
                    onClick={() => setReload((count) => count + 1)}
                  >
                    <RefreshCw aria-hidden="true" />
                    重试
                  </button>
                </div>
              ) : settings ? (
                <>
                  {settings.offline && (
                    <div className="settings-offline" role="note">
                      <Info aria-hidden="true" />
                      <span>
                        离线模式：模型已关闭；配置会保存，联网启动后生效。
                      </span>
                    </div>
                  )}

                  {formOpen && (
                    <form
                      className="settings-form"
                      onSubmit={saveProvider}
                      noValidate
                      aria-label={
                        editingBuiltin
                          ? '配置内置模型密钥'
                          : editing
                            ? '编辑供应商'
                            : '添加供应商'
                      }
                    >
                      <div className="settings-form-head">
                        <Server aria-hidden="true" />
                        <h4 className="settings-form-title">
                          {editingBuiltin
                            ? '配置 DeepSeek 官方密钥'
                            : editing
                              ? '编辑供应商'
                              : '添加供应商'}
                        </h4>
                      </div>
                      <div className="settings-field">
                        <label htmlFor={nameId}>供应商名称</label>
                        <input
                          ref={editingBuiltin ? undefined : firstField}
                          id={nameId}
                          className="settings-input"
                          name="name"
                          type="text"
                          autoComplete="off"
                          placeholder="例如：DeepSeek API"
                          value={draft.name}
                          disabled={busy || editingBuiltin}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              name: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="settings-field">
                        <label htmlFor={endpointId}>API 地址</label>
                        <input
                          id={endpointId}
                          className="settings-input settings-mono"
                          name="endpoint"
                          type="text"
                          inputMode="url"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="https://api.deepseek.com/v1"
                          aria-describedby={endpointHintId}
                          value={draft.endpoint}
                          disabled={busy || editingBuiltin}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              endpoint: event.target.value,
                            }))
                          }
                        />
                        <p id={endpointHintId} className="settings-hint">
                          {
                            '填写到 /v1，例如 https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1'
                          }
                        </p>
                      </div>
                      <div className="settings-form-row">
                        <div className="settings-field">
                          <label htmlFor={modelId}>模型 ID</label>
                          <input
                            id={modelId}
                            className="settings-input settings-mono"
                            name="model"
                            type="text"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="例如：deepseek-chat"
                            value={draft.model}
                            disabled={busy || editingBuiltin}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                model: event.target.value,
                              }))
                            }
                          />
                        </div>
                        <div className="settings-field">
                          <label htmlFor={apiKeyId}>API Key</label>
                          <input
                            ref={editingBuiltin ? firstField : undefined}
                            id={apiKeyId}
                            className="settings-input"
                            name="apiKey"
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder={
                              editingBuiltin
                                ? editingHasKey
                                  ? '已保存，留空保持原密钥；输入新值可替换'
                                  : '输入 DeepSeek API Key（不会回显）'
                                : editing
                                  ? clearKey
                                    ? '保存后将清除本机保存的密钥'
                                    : '已保存，留空保持原密钥'
                                  : '可选；本地兼容服务可留空'
                            }
                            value={draft.apiKey}
                            disabled={busy || clearKey}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                apiKey: event.target.value,
                              }))
                            }
                          />
                        </div>
                      </div>
                      {editing && editingHasKey && (
                        <label className="settings-checkbox">
                          <input
                            type="checkbox"
                            checked={clearKey}
                            disabled={busy}
                            onChange={(event) => {
                              setClearKey(event.target.checked)
                              if (event.target.checked)
                                setDraft((current) => ({
                                  ...current,
                                  apiKey: '',
                                }))
                            }}
                          />
                          {editingBuiltin
                            ? '清除本机保存的 DeepSeek API Key'
                            : '清除已保存的 API Key'}
                        </label>
                      )}
                      {formError && (
                        <div className="settings-alert" role="alert">
                          {formError}
                        </div>
                      )}
                      <div className="settings-form-actions">
                        <button
                          type="submit"
                          className="settings-btn settings-btn-save"
                          disabled={busy}
                        >
                          {editingBuiltin ? '保存密钥' : '保存供应商'}
                        </button>
                        <button
                          type="button"
                          className="settings-btn"
                          disabled={busy}
                          onClick={closeForm}
                        >
                          取消
                        </button>
                      </div>
                    </form>
                  )}

                  <ul
                    className="settings-providers"
                    aria-label="模型供应商列表"
                  >
                    {providers.map((provider) => {
                      const current =
                        provider.active || provider.id === settings.activeId
                      const confirming =
                        !provider.builtin && confirmId === provider.id
                      const editingProvider =
                        formOpen && editingId === provider.id
                      const showActivate =
                        !current || (provider.builtin && !provider.ready)
                      const showActions = true
                      const readyTitle = provider.builtin
                        ? '未配置密钥，暂时无法设为当前'
                        : '供应商尚未就绪，暂时无法设为当前'
                      const classes = [
                        'settings-provider',
                        current ? 'settings-provider-current' : '',
                        editingProvider ? 'settings-provider-editing' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')
                      return (
                        <li
                          key={provider.id}
                          className={classes}
                          aria-current={current ? 'true' : undefined}
                        >
                          <div className="settings-provider-top">
                            <span className="settings-provider-name">
                              {provider.name}
                            </span>
                            {provider.builtin && (
                              <span className="settings-tag settings-tag-builtin">
                                内置
                              </span>
                            )}
                            {current && (
                              <span className="settings-tag settings-tag-active">
                                当前使用
                              </span>
                            )}
                          </div>
                          <div className="settings-meta">
                            <div className="settings-meta-row">
                              <span className="settings-meta-key">模型</span>
                              <span className="settings-meta-value settings-mono">
                                {provider.model}
                              </span>
                            </div>
                            <div className="settings-meta-row">
                              <span className="settings-meta-key">
                                API 地址
                              </span>
                              <span className="settings-meta-value settings-mono">
                                {provider.endpoint}
                              </span>
                            </div>
                          </div>
                          <div className="settings-provider-foot">
                            <span
                              className={
                                'settings-key-state ' +
                                (provider.hasKey
                                  ? 'settings-key-saved'
                                  : 'settings-key-missing')
                              }
                            >
                              <KeyRound aria-hidden="true" />
                              {provider.hasKey ? '密钥已保存' : '未设置密钥'}
                            </span>
                            {showActions && (
                              <div className="settings-provider-actions">
                                {confirming ? (
                                  <>
                                    <span className="settings-confirm-text">
                                      确定删除此供应商？
                                    </span>
                                    <button
                                      type="button"
                                      className="settings-btn settings-btn-danger"
                                      disabled={busy}
                                      onClick={() => removeProvider(provider)}
                                    >
                                      确认删除
                                    </button>
                                    <button
                                      type="button"
                                      className="settings-btn"
                                      disabled={busy}
                                      onClick={() => setConfirmId(null)}
                                    >
                                      取消
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {showActivate && (
                                      <button
                                        type="button"
                                        className="settings-btn settings-btn-primary"
                                        disabled={busy || !provider.ready}
                                        title={
                                          provider.ready
                                            ? undefined
                                            : readyTitle
                                        }
                                        onClick={() =>
                                          activateProvider(provider)
                                        }
                                      >
                                        设为当前
                                      </button>
                                    )}
                                    {provider.builtin && (
                                      <button
                                        type="button"
                                        className="settings-btn"
                                        disabled={busy}
                                        onClick={() => openEdit(provider)}
                                      >
                                        <KeyRound aria-hidden="true" />
                                        {provider.hasKey
                                          ? '更新密钥'
                                          : '设置密钥'}
                                      </button>
                                    )}
                                    {!provider.builtin && (
                                      <>
                                        <button
                                          type="button"
                                          className="settings-btn"
                                          disabled={busy}
                                          onClick={() => openEdit(provider)}
                                        >
                                          <Pencil aria-hidden="true" />
                                          编辑
                                        </button>
                                        <button
                                          type="button"
                                          className="settings-btn settings-btn-delete"
                                          disabled={busy}
                                          onClick={() => beginDelete(provider)}
                                        >
                                          <Trash2 aria-hidden="true" />
                                          删除
                                        </button>
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>

      <footer className="settings-footer">
        <span>{`FPGA Expert Agent v${shownVersion}`}</span>
        <span className="settings-footer-note">配置仅保存在本机</span>
      </footer>
    </dialog>
  )
}
