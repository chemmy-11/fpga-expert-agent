import { useEffect, useId, useRef, useState } from 'react'
import { Play, RefreshCw, Rocket, Server } from 'lucide-react'
import './rag-panel.css'

export type RagPanelProps = {
  request: (path: string, body?: unknown, mock?: boolean) => Promise<any>
  mock?: boolean
  active?: boolean
}

type FeedbackKind = 'info' | 'success' | 'error'
type FeedbackMessage = { kind: FeedbackKind; text: string }
type StatusTone = 'pass' | 'warn' | 'info' | 'fail' | 'neutral'

const LATEST_LIMIT = 10
const LOG_TAIL_LINES = 24

function arr(value: unknown): any[] {
  return Array.isArray(value) ? value : []
}

function errorText(error: unknown, fallback = '未知错误'): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string' &&
    (error as { message: string }).message.trim()
  )
    return (error as { message: string }).message
  return fallback
}

function safeString(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function formatTime(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  try {
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
  } catch {
    return value
  }
}

function formatMs(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (Number.isInteger(value)) return `${value} ms`
  return `${Number(value.toFixed(2))} ms`
}

function formatPercent(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(1)}%`
}

function formatBytes(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value} B（${(value / 1048576).toFixed(2)} MiB）`
}

function serviceStateInfo(state: unknown): {
  label: string
  tone: StatusTone
} {
  switch (state) {
    case 'ready':
      return { label: '已就绪', tone: 'pass' }
    case 'stopped':
      return { label: '未启动', tone: 'warn' }
    case 'starting':
      return { label: '启动中', tone: 'info' }
    case 'unavailable':
      return { label: '不可用', tone: 'fail' }
    default:
      return { label: '不可用', tone: 'fail' }
  }
}

function hasRagResultShape(value: any): boolean {
  return Boolean(
    value &&
    typeof value === 'object' &&
    Array.isArray(value.cases) &&
    value.summary &&
    typeof value.summary === 'object',
  )
}

function Spinner() {
  return <span className="rag-spinner" aria-hidden="true" />
}

function Feedback({ message }: { message: FeedbackMessage | null }) {
  if (!message) return null
  const isError = message.kind === 'error'
  return (
    <div
      className={`rag-feedback rag-feedback--${message.kind}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
    >
      {message.kind === 'info' ? <Spinner /> : null}
      <span>{message.text}</span>
    </div>
  )
}

function RagResultView({
  result,
  latest = false,
}: {
  result: any
  latest?: boolean
}) {
  const summary =
    result?.summary && typeof result.summary === 'object' ? result.summary : {}
  const resources =
    result?.resources && typeof result.resources === 'object'
      ? result.resources
      : {}
  const cases = arr(result?.cases)
  const summaryWarnings = arr(summary.warnings)
  const recallDefinition =
    typeof summary.recallDefinition === 'string' ? summary.recallDefinition : ''
  const stat = [
    {
      label: '总数',
      field: 'total',
      value: summary.total ?? (cases.length || '—'),
    },
    { label: '命中', field: 'hits', value: summary.hits ?? '—' },
    {
      label: '不可用',
      field: 'unavailable',
      value: summary.unavailable ?? '—',
    },
    { label: '召回率', field: 'recall', value: formatPercent(summary.recall) },
    {
      label: '平均延迟',
      field: 'avgLatencyMs',
      value: formatMs(summary.avgLatencyMs),
    },
    {
      label: '最大延迟',
      field: 'maxLatencyMs',
      value: formatMs(summary.maxLatencyMs),
    },
    {
      label: 'P95 延迟',
      field: 'p95LatencyMs',
      value: formatMs(summary.p95LatencyMs),
    },
  ]
  return (
    <div className="rag-result-body">
      <div className="rag-result-head">
        <h4>{latest ? '最新评测结果' : '评测结果'}</h4>
        <div className="rag-chip-row">
          <span className="rag-chip">{formatTime(result?.createdAt)}</span>
          {result?.dataset ? (
            <span className="rag-chip">
              数据集 {safeString(result.dataset)}
            </span>
          ) : null}
        </div>
      </div>
      {result?.id ? (
        <p className="rag-meta-line">
          记录 ID <code>{safeString(result.id)}</code>
        </p>
      ) : null}

      <h5 className="rag-subtitle" title="summary">
        摘要
      </h5>
      <dl className="rag-stats">
        {stat.map((item) => (
          <div
            className="rag-stat"
            key={item.field}
            data-stat={item.field}
            title={
              item.field === 'recall' && recallDefinition
                ? recallDefinition
                : item.field
            }
          >
            <dt>{item.label}</dt>
            <dd>{item.value}</dd>
          </div>
        ))}
      </dl>
      <div className="rag-warning-row">
        <span className="rag-field-tag">警告</span>
        {summaryWarnings.length ? (
          <span className="rag-chip-row">
            {summaryWarnings.map((warning: any, index: number) => (
              <span
                className="rag-badge rag-badge--warn"
                key={`${safeString(warning)}-${index}`}
              >
                {safeString(warning) || '—'}
              </span>
            ))}
          </span>
        ) : (
          <span className="rag-hint-inline">无</span>
        )}
      </div>

      <h5 className="rag-subtitle" title="resources">
        资源采样（工作台进程）
      </h5>
      <dl className="rag-facts">
        <div>
          <dt>评测前 RSS</dt>
          <dd>{formatBytes(resources.rssBefore)}</dd>
        </div>
        <div>
          <dt>评测后 RSS</dt>
          <dd>{formatBytes(resources.rssAfter)}</dd>
        </div>
        <div>
          <dt>RSS 差值</dt>
          <dd>{formatBytes(resources.rssDelta)}</dd>
        </div>
        <div>
          <dt>结束时堆使用</dt>
          <dd>{formatBytes(resources.heapUsed)}</dd>
        </div>
      </dl>
      <p className="rag-resource-note">
        <span className="rag-field-tag">说明</span>
        {resources.note ? String(resources.note) : '—'}
      </p>

      <h5 className="rag-subtitle" title="cases">
        逐项结果
      </h5>
      {cases.length === 0 ? (
        <p className="rag-hint">该记录没有逐项 cases。</p>
      ) : (
        <div
          className="rag-table-scroll"
          role="region"
          aria-label="本地 AMD RAG 逐项结果（可横向滚动）"
          tabIndex={0}
        >
          <table className="rag-table">
            <caption className="rag-sr-only">本地 AMD RAG 逐项检索结果</caption>
            <thead>
              <tr>
                <th scope="col">term</th>
                <th scope="col">状态</th>
                <th scope="col">hit</th>
                <th scope="col">延迟 latencyMs</th>
                <th scope="col">候选数 cards</th>
                <th scope="col">精确匹配 exactCards</th>
                <th scope="col">警告 warnings</th>
              </tr>
            </thead>
            <tbody>
              {cases.map((item: any, index: number) => {
                const warnings = arr(item?.warnings)
                const unavailable = warnings.some(
                  (warning: unknown) =>
                    safeString(warning) === 'DOC_LOCAL_UNAVAILABLE',
                )
                const hit = item?.hit === true
                const state = unavailable
                  ? { label: '不可用', tone: 'warn' }
                  : hit
                    ? { label: '命中', tone: 'pass' }
                    : { label: '未命中', tone: 'fail' }
                return (
                  <tr
                    key={`${safeString(item?.term)}-${index}`}
                    data-case-state={
                      unavailable ? 'unavailable' : hit ? 'hit' : 'miss'
                    }
                  >
                    <td>
                      <code>{safeString(item?.term) || '—'}</code>
                    </td>
                    <td>
                      <span className={`rag-badge rag-badge--${state.tone}`}>
                        {state.label}
                      </span>
                    </td>
                    <td>
                      <code>{String(hit)}</code>
                    </td>
                    <td>{formatMs(item?.latencyMs)}</td>
                    <td>{item?.cards ?? '—'}</td>
                    <td>{item?.exactCards ?? '—'}</td>
                    <td>
                      {warnings.length ? (
                        <ul className="rag-warning-list">
                          {warnings.map((warning: any, wi: number) => (
                            <li key={wi}>
                              <code>{safeString(warning) || '—'}</code>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="rag-hint-inline">—</span>
                      )}
                      {item?.error ? (
                        <div className="rag-case-error">
                          error：{safeString(item.error)}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export function RagPanel({
  request,
  mock = false,
  active = true,
}: RagPanelProps) {
  const rawUid = useId()
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '') || 'rag'
  const titleId = `${uid}-title`

  const aliveRef = useRef(true)
  const requestRef = useRef(request)
  requestRef.current = request
  const mockRef = useRef(mock)
  mockRef.current = mock
  const seqRef = useRef({ evals: 0, status: 0 })
  const loadedRef = useRef({ evals: false, status: false })
  const evalBusyRef = useRef(false)
  const startBusyRef = useRef(false)

  const [evals, setEvals] = useState<any[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [running, setRunning] = useState(false)
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null)

  const [service, setService] = useState<any>(null)
  const [serviceLoading, setServiceLoading] = useState(false)
  const [serviceError, setServiceError] = useState('')
  const [starting, setStarting] = useState(false)
  const [startLog, setStartLog] = useState<string[]>([])
  const [logOpen, setLogOpen] = useState(false)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      seqRef.current.evals += 1
      seqRef.current.status += 1
    }
  }, [])

  async function loadEvals(silent: boolean): Promise<boolean> {
    if (mockRef.current) return false
    const ticket = ++seqRef.current.evals
    if (aliveRef.current) setLoading(true)
    if (!silent && aliveRef.current) setLoadError('')
    try {
      const data = await requestRef.current('rag-evals', undefined, false)
      if (!aliveRef.current || ticket !== seqRef.current.evals) return false
      if (!Array.isArray(data)) throw new Error('返回数据格式无法识别')
      setEvals(data.slice(0, LATEST_LIMIT))
      setLoaded(true)
      setLoadError('')
      loadedRef.current.evals = true
      return true
    } catch (error) {
      if (aliveRef.current && ticket === seqRef.current.evals)
        setLoadError('加载评测记录失败：' + errorText(error))
      return false
    } finally {
      if (aliveRef.current && ticket === seqRef.current.evals) setLoading(false)
    }
  }

  async function loadService(silent: boolean): Promise<boolean> {
    if (mockRef.current) return false
    const ticket = ++seqRef.current.status
    if (aliveRef.current) setServiceLoading(true)
    if (!silent && aliveRef.current) setServiceError('')
    try {
      const data = await requestRef.current(
        'rag/service/status',
        undefined,
        false,
      )
      if (!aliveRef.current || ticket !== seqRef.current.status) return false
      if (!data || typeof data !== 'object')
        throw new Error('返回数据格式无法识别')
      setService(data)
      setServiceError('')
      loadedRef.current.status = true
      return true
    } catch (error) {
      if (aliveRef.current && ticket === seqRef.current.status)
        setServiceError('读取本地服务状态失败：' + errorText(error))
      return false
    } finally {
      if (aliveRef.current && ticket === seqRef.current.status)
        setServiceLoading(false)
    }
  }

  useEffect(() => {
    if (!active || mock) return
    void loadEvals(loadedRef.current.evals)
    void loadService(loadedRef.current.status)
    // Only visibility/mock transitions trigger a load. There is no polling;
    // explicit actions refresh the pieces they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, mock])

  async function startService() {
    if (mockRef.current || startBusyRef.current) return
    startBusyRef.current = true
    setStarting(true)
    setStartLog([])
    setLogOpen(false)
    setFeedback({ kind: 'info', text: '正在启动本地 RAG…' })
    try {
      const result = await requestRef.current('rag/service/start', {}, false)
      if (!aliveRef.current) return
      if (result?.status && typeof result.status === 'object') {
        seqRef.current.status += 1
        setService(result.status)
        setServiceError('')
        setServiceLoading(false)
        loadedRef.current.status = true
      }
      const ok = result?.ok === true
      const message =
        typeof result?.message === 'string' && result.message.trim()
          ? result.message
          : ok
            ? '本地 RAG 服务已就绪。'
            : '本地 RAG 服务启动失败。'
      const log = arr(result?.log).map((line: unknown) => safeString(line))
      setStartLog(log)
      if (ok) {
        setFeedback({ kind: 'success', text: message })
      } else {
        setFeedback({ kind: 'error', text: message })
        if (log.length > 0) setLogOpen(true)
      }
    } catch (error) {
      if (aliveRef.current) {
        setStartLog([])
        setFeedback({
          kind: 'error',
          text: '启动本地 RAG 失败：' + errorText(error),
        })
      }
    } finally {
      startBusyRef.current = false
      if (aliveRef.current) {
        setStarting(false)
        void loadService(true)
      }
    }
  }

  async function runEvaluation() {
    if (mockRef.current || evalBusyRef.current) return
    evalBusyRef.current = true
    setRunning(true)
    setFeedback({
      kind: 'info',
      text: '正在运行本地 AMD RAG 评测…',
    })
    try {
      const result = await requestRef.current('rag-evals', {}, false)
      if (!aliveRef.current) return
      if (hasRagResultShape(result)) {
        seqRef.current.evals += 1
        setLoading(false)
        setEvals((previous) =>
          [
            result,
            ...previous.filter((item: any) => item?.id !== result.id),
          ].slice(0, LATEST_LIMIT),
        )
        setLoaded(true)
        setLoadError('')
        loadedRef.current.evals = true
        setFeedback({
          kind: 'success',
          text: `本地 AMD RAG 评测完成：命中 ${result.summary.hits ?? '—'} / 总数 ${result.summary.total ?? result.cases.length}，不可用 ${result.summary.unavailable ?? '—'}。`,
        })
      } else {
        const refreshed = await loadEvals(true)
        if (!aliveRef.current) return
        setFeedback(
          refreshed
            ? { kind: 'success', text: '本地 AMD RAG 评测完成。' }
            : {
                kind: 'error',
                text: '本地 AMD RAG 评测已完成，但重新读取评测记录失败。',
              },
        )
      }
    } catch (error) {
      if (aliveRef.current)
        setFeedback({
          kind: 'error',
          text: '本地 AMD RAG 评测失败：' + errorText(error),
        })
    } finally {
      evalBusyRef.current = false
      if (aliveRef.current) setRunning(false)
    }
  }

  let serviceInfo: { label: string; tone: StatusTone }
  if (starting) serviceInfo = serviceStateInfo('starting')
  else if (serviceError) serviceInfo = { label: '不可用', tone: 'fail' }
  else if (service && typeof service === 'object')
    serviceInfo = serviceStateInfo(service.state)
  else if (serviceLoading) serviceInfo = { label: '读取中', tone: 'neutral' }
  else serviceInfo = { label: '未读取', tone: 'neutral' }

  const logTail = startLog.slice(-LOG_TAIL_LINES)
  const serviceNote =
    !mock &&
    !starting &&
    service &&
    service.state !== 'ready' &&
    typeof service.message === 'string' &&
    service.message.trim()
      ? service.message
      : ''

  return (
    <section className="rag-panel" aria-labelledby={titleId}>
      <div className="rag-head">
        <h3 id={titleId} className="rag-title">
          <Server aria-hidden="true" />
          本地 AMD RAG 评测
        </h3>
        <p className="rag-desc">
          仅评测本机 <code>127.0.0.1:8080</code> 本地检索端点；资源数值为工作台
          Node 进程采样，不等同于独立 AMD 部署。
        </p>
      </div>

      {mock ? (
        <p className="rag-mock-note">
          Mock 模式不调用真实本地 RAG
          接口；快捷启动、服务状态与本地评测仅在真实本机工作台可用。
        </p>
      ) : null}

      <div className="rag-service-row">
        {mock ? (
          <span className="rag-status rag-status--neutral">
            <span className="rag-dot" aria-hidden="true" />
            Mock 模式
          </span>
        ) : (
          <span
            className={`rag-status rag-status--${serviceInfo.tone}`}
            role="status"
            aria-live="polite"
            data-service-state={starting ? 'starting' : service?.state}
            title="本地服务状态"
          >
            <span className="rag-dot" aria-hidden="true" />
            本地服务：{serviceInfo.label}
          </span>
        )}
        <button
          type="button"
          className="rag-btn rag-btn--ghost rag-btn--small"
          onClick={() => void loadService(false)}
          disabled={mock || serviceLoading || starting}
          aria-busy={serviceLoading || undefined}
          title={mock ? 'Mock 模式下不调用真实接口' : '刷新本地服务状态'}
        >
          {serviceLoading ? <Spinner /> : <RefreshCw aria-hidden="true" />}
          刷新状态
        </button>
      </div>
      {serviceNote ? <p className="rag-service-note">{serviceNote}</p> : null}
      {!mock && serviceError ? (
        <p className="rag-inline-error" role="alert">
          {serviceError}
        </p>
      ) : null}

      <div className="rag-actions">
        <button
          type="button"
          className="rag-btn rag-btn--primary"
          onClick={() => void startService()}
          disabled={mock || starting}
          aria-busy={starting || undefined}
          title={
            mock
              ? 'Mock 模式下不调用真实本地 RAG 接口'
              : '一键启动本机本地 RAG 服务'
          }
        >
          {starting ? <Spinner /> : <Rocket aria-hidden="true" />}
          快捷启动本地 RAG
        </button>
        <button
          type="button"
          className="rag-btn"
          onClick={() => void runEvaluation()}
          disabled={mock || running}
          aria-busy={running || undefined}
          title={
            mock
              ? 'Mock 模式下不调用真实本地 RAG 接口'
              : '运行本地 AMD RAG 评测（约十余条本地查询）'
          }
        >
          {running ? <Spinner /> : <Play aria-hidden="true" />}
          运行本地 AMD RAG 评测
        </button>
      </div>
      <Feedback message={feedback} />
      {startLog.length > 0 ? (
        <details
          className="rag-log"
          open={logOpen}
          onToggle={(event) => setLogOpen(event.currentTarget.open)}
        >
          <summary>
            启动日志（末尾 {logTail.length} 行
            {logTail.length < startLog.length
              ? `，共 ${startLog.length} 行`
              : ''}
            ）
          </summary>
          <pre>
            {logTail.length < startLog.length
              ? `… 仅显示末尾 ${logTail.length} 行\n`
              : ''}
            {logTail.join('\n')}
          </pre>
        </details>
      ) : null}

      <section className="rag-results" aria-label="本地 AMD RAG 评测记录">
        <div className="rag-results-head">
          <h4 className="rag-results-title">评测记录</h4>
          <span className="rag-results-count">
            最近最多 {LATEST_LIMIT} 条
            {evals.length > 0 ? ` · 当前 ${evals.length} 条` : ''}
          </span>
          <button
            type="button"
            className="rag-btn rag-btn--ghost rag-btn--small rag-results-refresh"
            onClick={() => void loadEvals(false)}
            disabled={mock || loading || running}
            aria-busy={loading || undefined}
            title={
              mock ? 'Mock 模式下不读取真实评测记录' : '刷新评测记录（GET）'
            }
          >
            {loading ? <Spinner /> : <RefreshCw aria-hidden="true" />}
            刷新评测记录
          </button>
        </div>
        {loading && !loaded ? (
          <p className="rag-loading" role="status">
            <Spinner />
            正在加载评测记录…
          </p>
        ) : null}
        {loading && loaded ? (
          <p className="rag-loading" role="status">
            <Spinner />
            正在刷新评测记录…
          </p>
        ) : null}
        {loadError ? (
          <div
            className="rag-feedback rag-feedback--error"
            role="alert"
            aria-live="assertive"
          >
            <span>{loadError}</span>
            <button
              type="button"
              className="rag-btn rag-btn--small rag-btn--ghost"
              onClick={() => void loadEvals(loadedRef.current.evals)}
              disabled={loading || running}
            >
              重试加载评测
            </button>
          </div>
        ) : null}
        {loaded && !loadError && evals.length === 0 ? (
          <div className="rag-empty">
            <strong>尚无评测记录</strong>
            <p>
              点击“运行本地 AMD RAG
              评测”后，这里会显示摘要、资源采样与逐项结果；评测只访问本机本地检索端点。
            </p>
          </div>
        ) : null}
        {evals.length > 0 ? (
          <div className="rag-results-list">
            {evals.map((result: any, index: number) =>
              index === 0 ? (
                <article
                  className="rag-result"
                  key={result?.id ?? `rag-${index}`}
                  data-rag-record="latest"
                >
                  <RagResultView result={result} latest />
                </article>
              ) : (
                <details
                  className="rag-history"
                  key={result?.id ?? `rag-${index}`}
                  data-rag-record="history"
                >
                  <summary>
                    更早的评测记录 · {formatTime(result?.createdAt)} · 命中{' '}
                    {result?.summary?.hits ?? '—'} / 总数{' '}
                    {result?.summary?.total ?? arr(result?.cases).length} ·
                    不可用 {result?.summary?.unavailable ?? '—'}
                  </summary>
                  <RagResultView result={result} />
                </details>
              ),
            )}
          </div>
        ) : null}
      </section>
    </section>
  )
}
