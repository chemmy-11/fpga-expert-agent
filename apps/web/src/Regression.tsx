import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  Eye,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  X,
} from 'lucide-react'
import './regression.css'

type RequestFn = (path: string, body?: unknown, mock?: boolean) => Promise<any>
export type RegressionPanelProps = {
  pid: string
  request: RequestFn
  active?: boolean
}

type AllowedKey =
  | 'input'
  | 'tool'
  | 'recipe'
  | 'criteria'
  | 'rules'
  | 'skills'
  | 'board'
  | 'budget'
type FeedbackKind = 'success' | 'error' | 'info'
type FeedbackMessage = { kind: FeedbackKind; text: string }
type EvaluatedRun = { task: any; run: any }
type MatrixDraft = {
  rowLabel: string
  colLabel: string
  rows: { key: string; label: string }[]
  cols: { key: string; label: string }[]
  cells: Record<string, { runId: string; note: string }>
}

const ALLOWED_VARIABLES: ReadonlyArray<{ key: AllowedKey; label: string }> = [
  { key: 'input', label: '输入摘要' },
  { key: 'tool', label: '工具/配方哈希' },
  { key: 'recipe', label: '实现策略' },
  { key: 'criteria', label: '检查项集合' },
  { key: 'rules', label: '规则版本' },
  { key: 'skills', label: '技能锁' },
  { key: 'board', label: '板卡条件' },
  { key: 'budget', label: '执行预算' },
]

const VERDICT_LABELS: Record<string, string> = {
  pass: '通过',
  fail: '失败',
  insufficient: '缺证',
  pending_manual: '待人工复核',
}

const STATE_LABELS: Record<string, string> = {
  draft: '草稿',
  running: '运行中',
  review: '待签收',
  waiting: '待处理',
  done: '已签收',
  succeeded: '已执行',
  failed: '失败',
  queued: '排队中',
  blocked: '等待资源',
  cancelled: '已取消',
  cancelling: '等待安全停止',
  unknown: '状态待核查',
}

const COMPARISON_STATUS_INFO: Record<string, { label: string; tone: string }> =
  {
    comparable: { label: '可比', tone: 'info' },
    incomparable: { label: '不可比', tone: 'purple' },
    pending: { label: '等待评估', tone: 'pending' },
  }

const OUTCOME_INFO: Record<string, { label: string; tone: string }> = {
  incomparable: { label: '不可比', tone: 'purple' },
  pending: { label: '等待评估', tone: 'pending' },
  new_failure: { label: '新增失败', tone: 'fail' },
  existing_failure: { label: '已有失败', tone: 'fail' },
  recovered: { label: '恢复', tone: 'pass' },
  unchanged: { label: '无变化', tone: 'neutral' },
  missing_evidence: { label: '缺证', tone: 'warn' },
}

const CHECK_STATUS_INFO: Record<string, { label: string; tone: string }> = {
  new_failure: { label: '新增失败', tone: 'fail' },
  existing_failure: { label: '已有失败', tone: 'fail' },
  recovered: { label: '恢复', tone: 'pass' },
  unchanged: { label: '无变化', tone: 'neutral' },
  missing_evidence: { label: '缺证', tone: 'warn' },
}

const COUNT_FIELDS: ReadonlyArray<{
  key: string
  label: string
  tone: string
}> = [
  { key: 'newFailure', label: '新增失败', tone: 'fail' },
  { key: 'existingFailure', label: '已有失败', tone: 'fail' },
  { key: 'recovered', label: '恢复', tone: 'pass' },
  { key: 'unchanged', label: '无变化', tone: 'neutral' },
  { key: 'missingEvidence', label: '缺证', tone: 'warn' },
]

const COORD_SEPARATOR = '\u0000'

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

function shortId(value: unknown, length = 8): string {
  if (typeof value !== 'string' || !value) return '—'
  return value.slice(0, length)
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

function describeValue(value: unknown): string {
  const text = safeString(value)
  return text === '' ? '（空）' : text
}

function verdictTone(value: unknown): string {
  switch (value) {
    case 'pass':
      return 'pass'
    case 'fail':
      return 'fail'
    case 'insufficient':
      return 'warn'
    case 'pending_manual':
      return 'pending'
    default:
      return 'neutral'
  }
}

function verdictLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return '未记录'
  const key = String(value)
  return VERDICT_LABELS[key] ?? key
}

function localizeState(value: unknown): string {
  if (typeof value !== 'string' || !value) return '未知'
  return STATE_LABELS[value] ?? value
}

function allowedLabel(key: unknown): string {
  const entry = ALLOWED_VARIABLES.find((item) => item.key === key)
  return entry ? `${entry.label}（${entry.key}）` : String(key ?? '—')
}

function sourceLabel(source: unknown): string {
  if (source === 'selected') return '已选 Run（selected）'
  if (source === 'rerun') return '复跑（rerun）'
  return source ? String(source) : '—'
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
  if (value === null) return '不适用（null）'
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(1)}%`
}

function formatBytes(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value} B（${(value / 1048576).toFixed(2)} MiB）`
}

function effectiveVerdictOfFinding(finding: any): string | undefined {
  if (!finding || typeof finding !== 'object') return undefined
  if (
    finding.verdict === 'pending_manual' &&
    typeof finding.decision === 'string' &&
    finding.decision
  )
    return finding.decision
  return typeof finding.effectiveVerdict === 'string'
    ? finding.effectiveVerdict
    : typeof finding.verdict === 'string'
      ? finding.verdict
      : undefined
}

function uniqueFindings(findings: unknown): any[] {
  const seen = new Set<string>()
  const result: any[] = []
  for (const finding of arr(findings)) {
    if (!finding || typeof finding !== 'object') continue
    const key = typeof finding.key === 'string' ? finding.key.trim() : ''
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(finding)
  }
  return result
}

function evaluatedRunList(tasks: any[]): EvaluatedRun[] {
  const result: EvaluatedRun[] = []
  for (const task of arr(tasks)) {
    for (const run of arr(task?.runs)) {
      if (
        run &&
        typeof run.id === 'string' &&
        Boolean(run.evaluation) &&
        run.state !== 'running'
      )
        result.push({ task, run })
    }
  }
  return result
}

function runOptionLabel(entry: EvaluatedRun): string {
  const title = safeString(entry.task?.title).trim() || '未命名任务'
  const revision =
    entry.run?.revision === null || entry.run?.revision === undefined
      ? '?'
      : String(entry.run.revision)
  return `${title} · 第 ${revision} 次 · ${shortId(entry.run?.id)} · ${localizeState(entry.run?.state)}`
}

function hasFindingSide(side: any): boolean {
  return Boolean(
    side &&
    typeof side === 'object' &&
    (side.verdict != null ||
      side.effectiveVerdict != null ||
      side.reason != null ||
      side.rule != null),
  )
}

function artifactsOf(side: any): any[] {
  return arr(side?.artifacts).filter(
    (artifact: any) =>
      artifact &&
      typeof artifact === 'object' &&
      typeof artifact.id === 'string',
  )
}

function coord(row: string, col: string): string {
  return row + COORD_SEPARATOR + col
}

function matrixResponseView(value: any): any | null {
  if (value && typeof value === 'object' && Array.isArray(value.cells))
    return value
  if (
    value &&
    typeof value === 'object' &&
    value.data &&
    typeof value.data === 'object' &&
    Array.isArray(value.data.cells)
  )
    return value.data
  return null
}

function Spinner() {
  return <span className="regression-spinner" aria-hidden="true" />
}

function Feedback({ message }: { message: FeedbackMessage | null }) {
  if (!message) return null
  const isError = message.kind === 'error'
  return (
    <div
      className={`regression-feedback regression-feedback--${message.kind}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
    >
      {message.text}
    </div>
  )
}

function VerdictBadge({
  value,
  prefix,
}: {
  value: string | null | undefined
  prefix?: string
}) {
  return (
    <span
      className={`regression-badge regression-badge--${verdictTone(value)}`}
    >
      {`${prefix ? prefix + '：' : ''}${verdictLabel(value)}${
        value !== null && value !== undefined && value !== ''
          ? ' · ' + String(value)
          : ''
      }`}
    </span>
  )
}

function ChangeList({ changes }: { changes: any[] }) {
  if (!changes.length) return <p className="regression-hint">无。</p>
  return (
    <ul className="regression-change-list">
      {changes.map((change: any, index: number) => (
        <li
          className="regression-change"
          key={`${change?.key ?? 'change'}-${index}`}
        >
          <div className="regression-change-label">
            {change?.label ?? change?.key ?? '变量'}
          </div>
          <div className="regression-change-values">
            <div>
              <span className="regression-change-side">基线</span>
              <code>{describeValue(change?.baseline)}</code>
            </div>
            <div>
              <span className="regression-change-side">候选</span>
              <code>{describeValue(change?.candidate)}</code>
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}

function FindingSide({ title, side }: { title: string; side: any }) {
  if (!hasFindingSide(side)) {
    return (
      <div className="regression-check-side regression-check-side--missing">
        <div className="regression-check-side-head">
          <span className="regression-side-title">{title}</span>
          <span className="regression-badge regression-badge--warn">缺证</span>
        </div>
        <p className="regression-hint">
          该侧没有此检查项的 finding，不能据此判断通过或失败。
        </p>
      </div>
    )
  }
  const effective = side.effectiveVerdict ?? side.verdict
  return (
    <div className="regression-check-side">
      <div className="regression-check-side-head">
        <span className="regression-side-title">{title}</span>
        <VerdictBadge value={effective} prefix="effectiveVerdict" />
      </div>
      <dl className="regression-side-facts">
        <div>
          <dt>verdict</dt>
          <dd>
            {verdictLabel(side.verdict)}
            {side.verdict ? (
              <>
                {' '}
                · <code>{String(side.verdict)}</code>
              </>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>rule</dt>
          <dd>
            <code>
              {side.rule === null || side.rule === undefined || side.rule === ''
                ? '—'
                : String(side.rule)}
            </code>
          </dd>
        </div>
        <div>
          <dt>decision</dt>
          <dd>
            <code>
              {side.decision === null ||
              side.decision === undefined ||
              side.decision === ''
                ? '—'
                : String(side.decision)}
            </code>
          </dd>
        </div>
      </dl>
      <div className="regression-side-reason">
        <span className="regression-field-tag">reason</span>
        <p>{side.reason ? String(side.reason) : '（空）'}</p>
      </div>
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
    <div className="regression-rag-result-body">
      <div className="regression-rag-result-head">
        <h4>{latest ? '最新评测结果' : '评测结果'}</h4>
        <div className="regression-chip-row">
          <span className="regression-chip regression-chip--neutral">
            {formatTime(result?.createdAt)}
          </span>
          {result?.dataset ? (
            <span className="regression-chip regression-chip--neutral">
              数据集 {String(result.dataset)}
            </span>
          ) : null}
        </div>
      </div>
      {result?.id ? (
        <p className="regression-meta-line">
          记录 ID <code>{String(result.id)}</code>
        </p>
      ) : null}

      <h5 className="regression-subtitle-label">摘要 summary</h5>
      <dl className="regression-stat-grid">
        {stat.map((item) => (
          <div className="regression-stat" key={item.field}>
            <dt>
              <span>{item.label}</span>
              <code>{item.field}</code>
            </dt>
            <dd>{item.value}</dd>
          </div>
        ))}
      </dl>
      {summary.recallDefinition ? (
        <p className="regression-hint">
          口径：{String(summary.recallDefinition)}
        </p>
      ) : null}
      <div className="regression-warning-row">
        <span className="regression-field-tag">警告 warnings</span>
        {summaryWarnings.length ? (
          <span className="regression-chip-row">
            {summaryWarnings.map((warning: any, index: number) => (
              <span
                className="regression-badge regression-badge--warn"
                key={`${String(warning)}-${index}`}
              >
                {safeString(warning) || '—'}
              </span>
            ))}
          </span>
        ) : (
          <span className="regression-hint-inline">无</span>
        )}
      </div>

      <h5 className="regression-subtitle-label">资源采样 resources</h5>
      <dl className="regression-facts regression-facts--compact">
        <div>
          <dt>rssBefore（评测前 RSS）</dt>
          <dd>{formatBytes(resources.rssBefore)}</dd>
        </div>
        <div>
          <dt>rssAfter（评测后 RSS）</dt>
          <dd>{formatBytes(resources.rssAfter)}</dd>
        </div>
        <div>
          <dt>rssDelta（前后差值）</dt>
          <dd>{formatBytes(resources.rssDelta)}</dd>
        </div>
        <div>
          <dt>heapUsed（结束时堆使用）</dt>
          <dd>{formatBytes(resources.heapUsed)}</dd>
        </div>
      </dl>
      <p className="regression-resource-note">
        <span className="regression-field-tag">note</span>
        {resources.note ? String(resources.note) : '—'}
      </p>

      <h5 className="regression-subtitle-label">逐项结果 cases</h5>
      {cases.length === 0 ? (
        <p className="regression-hint">该记录没有逐项 cases。</p>
      ) : (
        <div
          className="regression-table-scroll"
          role="region"
          aria-label="本地 AMD RAG 逐项结果（可横向滚动）"
          tabIndex={0}
        >
          <table className="regression-table regression-rag-table">
            <caption className="regression-sr-only">
              本地 AMD RAG 逐项检索结果
            </caption>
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
                const state = unavailable
                  ? { label: '不可用', tone: 'warn' }
                  : item?.hit === true
                    ? { label: '命中', tone: 'pass' }
                    : { label: '未命中', tone: 'fail' }
                return (
                  <tr
                    key={`${safeString(item?.term)}-${index}`}
                    data-case-state={
                      unavailable ? 'unavailable' : item?.hit ? 'hit' : 'miss'
                    }
                  >
                    <td>
                      <code>{item?.term ?? '—'}</code>
                    </td>
                    <td>
                      <span
                        className={`regression-badge regression-badge--${state.tone}`}
                      >
                        {state.label}
                      </span>
                    </td>
                    <td>
                      <code>{String(item?.hit === true)}</code>
                    </td>
                    <td>{formatMs(item?.latencyMs)}</td>
                    <td>{item?.cards ?? '—'}</td>
                    <td>{item?.exactCards ?? '—'}</td>
                    <td>
                      {warnings.length ? (
                        <ul className="regression-warning-list">
                          {warnings.map((warning: any, wi: number) => (
                            <li key={wi}>
                              <code>{safeString(warning) || '—'}</code>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="regression-hint-inline">—</span>
                      )}
                      {item?.error ? (
                        <div className="regression-case-error">
                          error：{String(item.error)}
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

export function RegressionPanel({
  pid,
  request,
  active = true,
}: RegressionPanelProps) {
  const rawUid = useId()
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '') || 'regression'
  const rid = (suffix: string) => `${uid}-${suffix}`
  const panelTitleId = rid('panel-title')
  const listTitleId = rid('list-title')
  const createTitleId = rid('create-title-heading')
  const detailTitleId = rid('detail-title')
  const baselineHeadingId = rid('baseline-heading')
  const candidatesHeadingId = rid('candidates-heading')
  const matrixHeadingId = rid('matrix-heading')
  const ragHeadingId = rid('rag-heading')
  const createFieldTitleId = rid('create-title')
  const createBaselineId = rid('create-baseline')
  const createAllowedHintId = rid('create-allowed-hint')
  const createChecksHintId = rid('create-checks-hint')
  const candidateRunSelectId = rid('candidate-run')
  const candidateLabelInputId = rid('candidate-label')
  const matrixRowNameId = rid('matrix-row-name')
  const matrixColNameId = rid('matrix-col-name')
  const matrixRowsTextId = rid('matrix-rows-text')
  const matrixColsTextId = rid('matrix-cols-text')
  const matrixRowsHintId = rid('matrix-rows-hint')
  const matrixColsHintId = rid('matrix-cols-hint')

  const aliveRef = useRef(true)
  const requestRef = useRef(request)
  requestRef.current = request
  const seqRef = useRef({ list: 0, tasks: 0, detail: 0, rag: 0, viewer: 0 })
  const loadedRef = useRef({ list: false, tasks: false, rag: false })
  const previousPidRef = useRef(pid)
  const createEpochRef = useRef(0)
  const detailEpochRef = useRef(0)
  const detailIdRef = useRef('')
  const createBusyRef = useRef(false)
  const addBusyRef = useRef(false)
  const rerunBusyRef = useRef(false)
  const saveMatrixBusyRef = useRef(false)
  const ragBusyRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  const [view, setView] = useState<'list' | 'create' | 'detail'>('list')
  const [notice, setNotice] = useState<FeedbackMessage | null>(null)

  const [regressions, setRegressions] = useState<any[]>([])
  const [listLoaded, setListLoaded] = useState(false)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState('')

  const [tasks, setTasks] = useState<any[]>([])
  const [tasksLoaded, setTasksLoaded] = useState(false)
  const [tasksLoading, setTasksLoading] = useState(false)
  const [tasksError, setTasksError] = useState('')

  const [detailId, setDetailId] = useState('')
  const [detail, setDetail] = useState<any>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [viewer, setViewer] = useState<any>(null)

  const [candidateRunId, setCandidateRunId] = useState('')
  const [candidateLabel, setCandidateLabel] = useState('')
  const [adding, setAdding] = useState(false)
  const [rerunning, setRerunning] = useState(false)
  const [candidateStatus, setCandidateStatus] =
    useState<FeedbackMessage | null>(null)

  const [formTitle, setFormTitle] = useState('')
  const [formTitleTouched, setFormTitleTouched] = useState(false)
  const [formBaselineRunId, setFormBaselineRunId] = useState('')
  const [formAllowed, setFormAllowed] = useState<AllowedKey[]>([])
  const [formChecks, setFormChecks] = useState<string[]>([])
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')

  const [matrixRowName, setMatrixRowName] = useState('')
  const [matrixColName, setMatrixColName] = useState('')
  const [matrixRowsText, setMatrixRowsText] = useState('')
  const [matrixColsText, setMatrixColsText] = useState('')
  const [matrixDraft, setMatrixDraft] = useState<MatrixDraft | null>(null)
  const [matrixFormMsg, setMatrixFormMsg] = useState<FeedbackMessage | null>(
    null,
  )
  const [matrixSaveMsg, setMatrixSaveMsg] = useState<FeedbackMessage | null>(
    null,
  )
  const [savingMatrix, setSavingMatrix] = useState(false)

  const [ragEvals, setRagEvals] = useState<any[]>([])
  const [ragLoaded, setRagLoaded] = useState(false)
  const [ragLoading, setRagLoading] = useState(false)
  const [ragLoadError, setRagLoadError] = useState('')
  const [ragRunning, setRagRunning] = useState(false)
  const [ragStatus, setRagStatus] = useState<FeedbackMessage | null>(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      seqRef.current.list += 1
      seqRef.current.tasks += 1
      seqRef.current.detail += 1
      seqRef.current.rag += 1
      seqRef.current.viewer += 1
    }
  }, [])

  function resetCreateFields() {
    setFormTitle('')
    setFormTitleTouched(false)
    setFormBaselineRunId('')
    setFormAllowed([])
    setFormChecks([])
    setCreateError('')
  }

  function resetDetailFields() {
    setDetailId('')
    setDetail(null)
    setDetailError('')
    setDetailLoading(false)
    setCandidateRunId('')
    setCandidateLabel('')
    setAdding(false)
    setRerunning(false)
    setCandidateStatus(null)
    setViewer(null)
    setMatrixRowName('')
    setMatrixColName('')
    setMatrixRowsText('')
    setMatrixColsText('')
    setMatrixDraft(null)
    setMatrixFormMsg(null)
    setMatrixSaveMsg(null)
    setSavingMatrix(false)
    detailIdRef.current = ''
  }

  function resetForProject() {
    createEpochRef.current += 1
    detailEpochRef.current += 1
    seqRef.current.list += 1
    seqRef.current.tasks += 1
    seqRef.current.detail += 1
    seqRef.current.rag += 1
    seqRef.current.viewer += 1
    loadedRef.current = { list: false, tasks: false, rag: false }
    createBusyRef.current = false
    addBusyRef.current = false
    rerunBusyRef.current = false
    saveMatrixBusyRef.current = false
    setView('list')
    setNotice(null)
    setRegressions([])
    setListLoaded(false)
    setListLoading(false)
    setListError('')
    setTasks([])
    setTasksLoaded(false)
    setTasksLoading(false)
    setTasksError('')
    resetDetailFields()
    resetCreateFields()
    setCreating(false)
    setRagEvals([])
    setRagLoaded(false)
    setRagLoading(false)
    setRagLoadError('')
    if (!ragBusyRef.current) setRagStatus(null)
  }

  async function loadList(
    projectId: string,
    silent: boolean,
  ): Promise<boolean> {
    const ticket = ++seqRef.current.list
    if (aliveRef.current) setListLoading(true)
    if (!silent && aliveRef.current) setListError('')
    try {
      const data = await requestRef.current(
        'regressions?project=' + encodeURIComponent(projectId),
        undefined,
        false,
      )
      if (!aliveRef.current || ticket !== seqRef.current.list) return false
      if (!Array.isArray(data)) throw new Error('返回数据格式无法识别')
      setRegressions(data)
      setListLoaded(true)
      setListError('')
      loadedRef.current.list = true
      return true
    } catch (error) {
      if (aliveRef.current && ticket === seqRef.current.list)
        setListError('加载回归列表失败：' + errorText(error))
      return false
    } finally {
      if (aliveRef.current && ticket === seqRef.current.list)
        setListLoading(false)
    }
  }

  async function loadTasks(
    projectId: string,
    silent: boolean,
  ): Promise<boolean> {
    const ticket = ++seqRef.current.tasks
    if (aliveRef.current) setTasksLoading(true)
    if (!silent && aliveRef.current) setTasksError('')
    try {
      const data = await requestRef.current(
        'tasks/' + encodeURIComponent(projectId),
        undefined,
        false,
      )
      if (!aliveRef.current || ticket !== seqRef.current.tasks) return false
      if (!Array.isArray(data)) throw new Error('返回数据格式无法识别')
      setTasks(data)
      setTasksLoaded(true)
      setTasksError('')
      loadedRef.current.tasks = true
      return true
    } catch (error) {
      if (aliveRef.current && ticket === seqRef.current.tasks)
        setTasksError('加载项目任务失败：' + errorText(error))
      return false
    } finally {
      if (aliveRef.current && ticket === seqRef.current.tasks)
        setTasksLoading(false)
    }
  }

  async function loadRags(silent: boolean): Promise<boolean> {
    const ticket = ++seqRef.current.rag
    if (aliveRef.current) setRagLoading(true)
    if (!silent && aliveRef.current) setRagLoadError('')
    try {
      const data = await requestRef.current('rag-evals', undefined, false)
      if (!aliveRef.current || ticket !== seqRef.current.rag) return false
      if (!Array.isArray(data)) throw new Error('返回数据格式无法识别')
      setRagEvals(data)
      setRagLoaded(true)
      setRagLoadError('')
      loadedRef.current.rag = true
      return true
    } catch (error) {
      if (aliveRef.current && ticket === seqRef.current.rag)
        setRagLoadError('加载评测记录失败：' + errorText(error))
      return false
    } finally {
      if (aliveRef.current && ticket === seqRef.current.rag)
        setRagLoading(false)
    }
  }

  async function loadDetail(
    regressionId: string,
    silent: boolean,
  ): Promise<boolean> {
    const ticket = ++seqRef.current.detail
    if (aliveRef.current) setDetailLoading(true)
    if (!silent && aliveRef.current) setDetailError('')
    try {
      const data = await requestRef.current(
        'regressions/' + encodeURIComponent(regressionId),
        undefined,
        false,
      )
      if (!aliveRef.current || ticket !== seqRef.current.detail) return false
      if (!data || typeof data !== 'object')
        throw new Error('返回数据格式无法识别')
      setDetail(data)
      setDetailError('')
      return true
    } catch (error) {
      if (aliveRef.current && ticket === seqRef.current.detail)
        setDetailError('加载回归详情失败：' + errorText(error))
      return false
    } finally {
      if (aliveRef.current && ticket === seqRef.current.detail)
        setDetailLoading(false)
    }
  }

  useEffect(() => {
    const pidChanged = previousPidRef.current !== pid
    if (pidChanged) {
      previousPidRef.current = pid
      resetForProject()
    }
    if (!active) return
    void loadList(pid, loadedRef.current.list)
    void loadTasks(pid, loadedRef.current.tasks)
    void loadRags(loadedRef.current.rag)
    if (detailIdRef.current) void loadDetail(detailIdRef.current, true)
    // Only project and visibility transitions trigger a reload; action handlers
    // explicitly refresh the pieces they change. There is no polling here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, active])

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [view, detailId])

  function isCurrentDetail(regressionId: string, epoch: number): boolean {
    return (
      aliveRef.current &&
      detailEpochRef.current === epoch &&
      detailIdRef.current === regressionId
    )
  }

  function openDetail(regressionId: string) {
    detailEpochRef.current += 1
    detailIdRef.current = regressionId
    seqRef.current.detail += 1
    seqRef.current.viewer += 1
    addBusyRef.current = false
    rerunBusyRef.current = false
    saveMatrixBusyRef.current = false
    setView('detail')
    setDetailId(regressionId)
    setDetail(null)
    setDetailError('')
    setDetailLoading(false)
    setCandidateRunId('')
    setCandidateLabel('')
    setAdding(false)
    setRerunning(false)
    setCandidateStatus(null)
    setViewer(null)
    setMatrixRowName('')
    setMatrixColName('')
    setMatrixRowsText('')
    setMatrixColsText('')
    setMatrixDraft(null)
    setMatrixFormMsg(null)
    setMatrixSaveMsg(null)
    setSavingMatrix(false)
    setCreateError('')
    void loadDetail(regressionId, false)
    void loadTasks(pid, loadedRef.current.tasks)
  }

  function openCreate() {
    createEpochRef.current += 1
    createBusyRef.current = false
    setView('create')
    setNotice(null)
    detailIdRef.current = ''
    seqRef.current.detail += 1
    seqRef.current.viewer += 1
    setDetailId('')
    setDetail(null)
    setDetailError('')
    setDetailLoading(false)
    resetCreateFields()
    setCreating(false)
    void loadTasks(pid, loadedRef.current.tasks)
  }

  function backToList() {
    createEpochRef.current += 1
    detailEpochRef.current += 1
    createBusyRef.current = false
    addBusyRef.current = false
    rerunBusyRef.current = false
    saveMatrixBusyRef.current = false
    seqRef.current.detail += 1
    seqRef.current.viewer += 1
    setView('list')
    setNotice(null)
    setCreating(false)
    setCreateError('')
    resetDetailFields()
    void loadList(pid, loadedRef.current.list)
  }

  function refreshDetailView() {
    const id = detailIdRef.current
    if (!id) return
    void loadDetail(id, true)
    void loadTasks(pid, true)
  }

  function openArtifact(checkKey: string, side: string, artifact: any) {
    const ticket = ++seqRef.current.viewer
    setViewer({
      checkKey,
      side,
      artifact,
      artifactId: artifact.id,
      kind: artifact.kind,
      loading: true,
      error: '',
      text: '',
    })
    void (async () => {
      try {
        const data = await requestRef.current(
          'artifacts/' + encodeURIComponent(String(artifact.id)),
          undefined,
          false,
        )
        if (!aliveRef.current || ticket !== seqRef.current.viewer) return
        if (!data || typeof data.text !== 'string')
          throw new Error('报告不包含可读文本')
        setViewer((previous: any) =>
          previous && previous.artifactId === artifact.id
            ? {
                ...previous,
                loading: false,
                error: '',
                text: data.text,
              }
            : previous,
        )
      } catch (error) {
        if (!aliveRef.current || ticket !== seqRef.current.viewer) return
        setViewer((previous: any) =>
          previous && previous.artifactId === artifact.id
            ? {
                ...previous,
                loading: false,
                error: '读取报告失败：' + errorText(error),
              }
            : previous,
        )
      }
    })()
  }

  function closeArtifact() {
    seqRef.current.viewer += 1
    setViewer(null)
  }

  function handleBaselineChange(runId: string) {
    setFormBaselineRunId(runId)
    setCreateError('')
    const entry = evaluatedRuns.find((item) => item.run.id === runId) ?? null
    if (!formTitleTouched) {
      const title = safeString(entry?.task?.title).trim()
      setFormTitle(title ? `${title} 回归`.slice(0, 120) : '')
    }
    setFormChecks(
      uniqueFindings(entry?.run?.findings).map((finding) =>
        String(finding.key),
      ),
    )
  }

  function toggleFormAllowed(key: AllowedKey) {
    setFormAllowed((previous) =>
      previous.includes(key)
        ? previous.filter((item) => item !== key)
        : [...previous, key],
    )
    setCreateError('')
  }

  function toggleFormCheck(key: string) {
    setFormChecks((previous) =>
      previous.includes(key)
        ? previous.filter((item) => item !== key)
        : [...previous, key],
    )
    setCreateError('')
  }

  async function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (createBusyRef.current) return
    const title = formTitle.trim()
    if (!title) {
      setCreateError('请填写回归标题。')
      return
    }
    if (title.length > 120) {
      setCreateError('回归标题不能超过 120 个字。')
      return
    }
    const baseline = evaluatedRuns.find(
      (item) => item.run.id === formBaselineRunId,
    )
    if (!baseline) {
      setCreateError(
        evaluatedRuns.length
          ? '请选择一条已评估且已结束的基线 Run。'
          : '当前项目没有已评估且已结束的 Run，暂不能创建回归。',
      )
      return
    }
    if (!baselineCheckFindings.length) {
      setCreateError('所选基线 Run 没有可用的 findings，无法创建回归。')
      return
    }
    const availableKeys = new Set(
      baselineCheckFindings.map((finding) => String(finding.key)),
    )
    const checks = baselineCheckFindings
      .map((finding) => String(finding.key))
      .filter((key) => formChecks.includes(key) && availableKeys.has(key))
    if (!checks.length) {
      setCreateError('至少选择一个基线检查项。')
      return
    }
    const allowed = ALLOWED_VARIABLES.map((item) => item.key).filter((key) =>
      formAllowed.includes(key),
    )
    const body = {
      projectId: pid,
      title,
      baselineRunId: baseline.run.id,
      allowed,
      checks,
    }
    const epoch = createEpochRef.current
    const projectId = pid
    createBusyRef.current = true
    setCreating(true)
    setCreateError('')
    try {
      const created = await requestRef.current('regressions', body, false)
      if (!aliveRef.current || epoch !== createEpochRef.current) return
      const newId =
        created && typeof created.id === 'string'
          ? created.id
          : created?.data && typeof created.data.id === 'string'
            ? created.data.id
            : ''
      if (!newId) throw new Error('创建响应缺少回归 id')
      await loadList(projectId, true)
      if (!aliveRef.current || epoch !== createEpochRef.current) return
      setNotice({ kind: 'success', text: `已创建回归「${title}」。` })
      openDetail(newId)
    } catch (error) {
      if (aliveRef.current && epoch === createEpochRef.current)
        setCreateError('创建回归失败：' + errorText(error))
    } finally {
      if (epoch === createEpochRef.current) {
        createBusyRef.current = false
        if (aliveRef.current) setCreating(false)
      }
    }
  }

  async function submitCandidate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (addBusyRef.current || rerunBusyRef.current || !detail) return
    if (!validCandidateRunId) {
      setCandidateStatus({
        kind: 'error',
        text: '请选择要加入对比的已评估 Run。',
      })
      return
    }
    const regressionId = String(detail.id)
    const epoch = detailEpochRef.current
    const runId = validCandidateRunId
    const label = candidateLabel.trim()
    const body: { runId: string; label?: string } = { runId }
    if (label) body.label = label
    addBusyRef.current = true
    setAdding(true)
    setCandidateStatus({ kind: 'info', text: '正在加入对比…' })
    try {
      const added = await requestRef.current(
        `regressions/${encodeURIComponent(regressionId)}/candidates`,
        body,
        false,
      )
      if (!isCurrentDetail(regressionId, epoch)) return
      setCandidateRunId('')
      setCandidateLabel('')
      setCandidateStatus({
        kind: 'success',
        text: `已加入对比：${added?.label ?? added?.runId ?? runId}。`,
      })
      await loadDetail(regressionId, true)
    } catch (error) {
      if (isCurrentDetail(regressionId, epoch))
        setCandidateStatus({
          kind: 'error',
          text: '加入对比失败：' + errorText(error),
        })
    } finally {
      if (epoch === detailEpochRef.current) {
        addBusyRef.current = false
        if (aliveRef.current) setAdding(false)
      }
    }
  }

  async function rerunBaseline() {
    if (rerunBusyRef.current || addBusyRef.current || !detail) return
    const regressionId = String(detail.id)
    const projectId = pid
    const epoch = detailEpochRef.current
    rerunBusyRef.current = true
    setRerunning(true)
    setCandidateStatus({ kind: 'info', text: '正在提交复跑并创建任务…' })
    try {
      const result = await requestRef.current(
        `regressions/${encodeURIComponent(regressionId)}/rerun`,
        {},
        false,
      )
      if (!isCurrentDetail(regressionId, epoch)) return
      setCandidateStatus({
        kind: 'success',
        text: `已提交复跑并加入候选：${result?.label ?? result?.runId ?? '新候选'}。评估完成前将显示“等待评估”，请稍后点击“刷新详情”。`,
      })
      await Promise.all([
        loadDetail(regressionId, true),
        loadTasks(projectId, true),
      ])
    } catch (error) {
      if (isCurrentDetail(regressionId, epoch))
        setCandidateStatus({
          kind: 'error',
          text: '复跑基线失败：' + errorText(error),
        })
    } finally {
      if (epoch === detailEpochRef.current) {
        rerunBusyRef.current = false
        if (aliveRef.current) setRerunning(false)
      }
    }
  }

  function handleGenerateMatrix(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const rowLabel = matrixRowName.trim()
    const colLabel = matrixColName.trim()
    const rowValues = matrixRowsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const colValues = matrixColsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (!rowLabel || !colLabel) {
      setMatrixFormMsg({ kind: 'error', text: '请填写行轴名称和列轴名称。' })
      return
    }
    if (rowLabel.length > 120 || colLabel.length > 120) {
      setMatrixFormMsg({
        kind: 'error',
        text: '行轴名称和列轴名称均不能超过 120 个字。',
      })
      return
    }
    if (rowValues.length < 2 || rowValues.length > 8) {
      setMatrixFormMsg({
        kind: 'error',
        text: `行值需填写 2–8 个（当前 ${rowValues.length} 个，每行一个值）。`,
      })
      return
    }
    if (colValues.length < 2 || colValues.length > 8) {
      setMatrixFormMsg({
        kind: 'error',
        text: `列值需填写 2–8 个（当前 ${colValues.length} 个，每行一个值）。`,
      })
      return
    }
    if (
      rowValues.some((label) => label.length > 120) ||
      colValues.some((label) => label.length > 120)
    ) {
      setMatrixFormMsg({
        kind: 'error',
        text: '每个行值和列值均不能超过 120 个字。',
      })
      return
    }
    const rows = rowValues.map((label, index) => ({
      key: `r${index + 1}`,
      label,
    }))
    const cols = colValues.map((label, index) => ({
      key: `c${index + 1}`,
      label,
    }))
    const cells: MatrixDraft['cells'] = {}
    for (const row of rows)
      for (const col of cols)
        cells[coord(row.key, col.key)] = { runId: '', note: '' }
    setMatrixDraft({ rowLabel, colLabel, rows, cols, cells })
    setMatrixSaveMsg(null)
    setMatrixFormMsg({
      kind: 'info',
      text: `已在本地生成 ${rows.length} × ${cols.length} 共 ${rows.length * cols.length} 个格子（尚未保存）。为格子选择 Run 后点击“保存矩阵”。`,
    })
  }

  function updateMatrixCell(
    rowKey: string,
    colKey: string,
    patch: Partial<{ runId: string; note: string }>,
  ) {
    setMatrixDraft((previous) => {
      if (!previous) return previous
      const key = coord(rowKey, colKey)
      const current = previous.cells[key] ?? { runId: '', note: '' }
      return {
        ...previous,
        cells: { ...previous.cells, [key]: { ...current, ...patch } },
      }
    })
    setMatrixSaveMsg(null)
  }

  function editMatrix() {
    const matrix = detail?.matrix
    if (!matrix) return
    const sourceRows = arr(matrix.rows).filter(
      (row: any) => row && typeof row.key === 'string',
    )
    const sourceCols = arr(matrix.cols).filter(
      (col: any) => col && typeof col.key === 'string',
    )
    if (
      !sourceRows.length ||
      !sourceCols.length ||
      typeof matrix.rowLabel !== 'string' ||
      typeof matrix.colLabel !== 'string'
    ) {
      setMatrixFormMsg({
        kind: 'error',
        text: '当前矩阵缺少可编辑的轴定义，无法载入表单。',
      })
      return
    }
    const rows = sourceRows.map((row: any, index: number) => ({
      key: `r${index + 1}`,
      label: safeString(row.label),
    }))
    const cols = sourceCols.map((col: any, index: number) => ({
      key: `c${index + 1}`,
      label: safeString(col.label),
    }))
    const oldCells = new Map<string, any>()
    for (const cell of arr(matrix.cells))
      if (cell && typeof cell === 'object')
        oldCells.set(coord(String(cell.row), String(cell.col)), cell)
    const cells: MatrixDraft['cells'] = {}
    rows.forEach((row, rowIndex) => {
      cols.forEach((col, colIndex) => {
        const old = oldCells.get(
          coord(
            String(sourceRows[rowIndex].key),
            String(sourceCols[colIndex].key),
          ),
        )
        cells[coord(row.key, col.key)] = {
          runId: old && typeof old.runId === 'string' ? old.runId : '',
          note: old && typeof old.note === 'string' ? old.note : '',
        }
      })
    })
    setMatrixRowName(matrix.rowLabel)
    setMatrixColName(matrix.colLabel)
    setMatrixRowsText(rows.map((row) => row.label).join('\n'))
    setMatrixColsText(cols.map((col) => col.label).join('\n'))
    setMatrixDraft({
      rowLabel: matrix.rowLabel,
      colLabel: matrix.colLabel,
      rows,
      cols,
      cells,
    })
    setMatrixSaveMsg(null)
    setMatrixFormMsg({
      kind: 'info',
      text: '已把当前矩阵定义和已关联的 Run 载入表单；如需调整轴或取值，请修改后点击“生成矩阵”，再点击“保存矩阵”。',
    })
  }

  function cancelMatrixEdit() {
    setMatrixDraft(null)
    setMatrixSaveMsg(null)
    setMatrixFormMsg(null)
  }

  async function saveMatrix() {
    if (saveMatrixBusyRef.current || !detail || !matrixDraft) return
    const regressionId = String(detail.id)
    const epoch = detailEpochRef.current
    const draft = matrixDraft
    const cells: any[] = []
    for (const row of draft.rows) {
      for (const col of draft.cols) {
        const value = draft.cells[coord(row.key, col.key)] ?? {
          runId: '',
          note: '',
        }
        const cell: {
          row: string
          col: string
          runId?: string
          note?: string
        } = { row: row.key, col: col.key }
        if (value.runId) cell.runId = value.runId
        const note = value.note.trim()
        if (note) cell.note = note
        cells.push(cell)
      }
    }
    const body = {
      rowLabel: draft.rowLabel,
      colLabel: draft.colLabel,
      rows: draft.rows,
      cols: draft.cols,
      cells,
    }
    saveMatrixBusyRef.current = true
    setSavingMatrix(true)
    setMatrixSaveMsg({ kind: 'info', text: '正在保存对照矩阵…' })
    try {
      const saved = await requestRef.current(
        `regressions/${encodeURIComponent(regressionId)}/matrix`,
        body,
        false,
      )
      if (!isCurrentDetail(regressionId, epoch)) return
      const matrixView = matrixResponseView(saved)
      if (matrixView) {
        setDetail((previous: any) =>
          previous && previous.id === regressionId
            ? { ...previous, matrix: matrixView }
            : previous,
        )
      }
      setMatrixDraft(null)
      setMatrixSaveMsg(null)
      setMatrixFormMsg({ kind: 'success', text: '已保存对照矩阵。' })
      await loadDetail(regressionId, true)
    } catch (error) {
      if (isCurrentDetail(regressionId, epoch))
        setMatrixSaveMsg({
          kind: 'error',
          text: '保存矩阵失败：' + errorText(error),
        })
    } finally {
      if (epoch === detailEpochRef.current) {
        saveMatrixBusyRef.current = false
        if (aliveRef.current) setSavingMatrix(false)
      }
    }
  }

  async function runLocalRag() {
    if (ragBusyRef.current) return
    ragBusyRef.current = true
    setRagRunning(true)
    setRagStatus({
      kind: 'info',
      text: '正在运行本地 AMD RAG 评测（最多约十余条本地查询），请稍候…',
    })
    try {
      const result = await requestRef.current('rag-evals', {}, false)
      if (!aliveRef.current) return
      if (
        result &&
        typeof result === 'object' &&
        Array.isArray(result.cases) &&
        result.summary &&
        typeof result.summary === 'object'
      ) {
        seqRef.current.rag += 1
        setRagLoading(false)
        setRagEvals((previous) =>
          [
            result,
            ...previous.filter((item: any) => item?.id !== result.id),
          ].slice(0, 10),
        )
        setRagLoaded(true)
        setRagLoadError('')
        loadedRef.current.rag = true
        setRagStatus({
          kind: 'success',
          text: `本地 AMD RAG 评测完成：命中 ${result.summary.hits ?? '—'} / 总数 ${result.summary.total ?? result.cases.length}，不可用 ${result.summary.unavailable ?? '—'}。`,
        })
      } else {
        const refreshed = await loadRags(true)
        if (!aliveRef.current) return
        setRagStatus(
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
        setRagStatus({
          kind: 'error',
          text: '本地 AMD RAG 评测失败：' + errorText(error),
        })
    } finally {
      ragBusyRef.current = false
      if (aliveRef.current) setRagRunning(false)
    }
  }

  const evaluatedRuns = evaluatedRunList(tasks)
  const baselineEntry =
    evaluatedRuns.find((item) => item.run.id === formBaselineRunId) ?? null
  const baselineCheckFindings = uniqueFindings(baselineEntry?.run?.findings)

  const detailCandidates = arr(detail?.candidates)
  const addedRunIds = new Set(
    detailCandidates.map((candidate: any) => candidate?.runId).filter(Boolean),
  )
  const baselineDetailRunId =
    detail?.baseline?.runId ?? detail?.baselineRunId ?? ''
  const availableRuns = evaluatedRuns.filter(
    (item) =>
      item.run.id !== baselineDetailRunId && !addedRunIds.has(item.run.id),
  )
  const validCandidateRunId = availableRuns.some(
    (item) => item.run.id === candidateRunId,
  )
    ? candidateRunId
    : ''
  const baselineConditions = arr(detail?.baseline?.conditions)
  const baselineFindings = arr(detail?.baseline?.findings)
  const baselineArtifacts = arr(detail?.baseline?.artifacts)
  const detailAllowed = arr(detail?.allowed)
  const detailChecks = arr(detail?.checks)
  const detailMatrix = detail?.matrix ?? null
  const matrixCells = new Map<string, any>()
  if (detailMatrix)
    for (const cell of arr(detailMatrix.cells))
      if (cell && typeof cell === 'object')
        matrixCells.set(coord(String(cell.row), String(cell.col)), cell)
  const busyAddingOrRerunning = adding || rerunning

  return (
    <section
      className="regression-panel"
      aria-labelledby={panelTitleId}
      aria-busy={detailLoading && view === 'detail' ? true : undefined}
    >
      <header className="regression-top">
        <div className="regression-top-copy">
          <h2 id={panelTitleId} className="regression-app-title">
            回归与对照
          </h2>
          <p className="regression-subtitle">
            {view === 'list'
              ? '回归复现、对照矩阵与本地 AMD RAG 评测'
              : view === 'create'
                ? '新建回归 · 冻结基线条件与检查项'
                : '基线、候选对比与对照矩阵'}
          </p>
        </div>
        {view === 'create' ? (
          <div className="regression-top-actions">
            <button
              type="button"
              className="regression-btn regression-btn--ghost"
              onClick={backToList}
            >
              <ArrowLeft aria-hidden="true" />
              返回列表
            </button>
          </div>
        ) : null}
        {view === 'detail' ? (
          <div className="regression-top-actions">
            <button
              type="button"
              className="regression-btn regression-btn--primary"
              onClick={refreshDetailView}
              disabled={detailLoading}
              aria-busy={detailLoading || undefined}
            >
              {detailLoading ? <Spinner /> : <RefreshCw aria-hidden="true" />}
              刷新详情
            </button>
            <button
              type="button"
              className="regression-btn regression-btn--ghost"
              onClick={backToList}
            >
              <ArrowLeft aria-hidden="true" />
              返回列表
            </button>
          </div>
        ) : null}
      </header>

      <div className="regression-scroll" ref={scrollRef}>
        <Feedback message={notice} />

        {view === 'list' ? (
          <>
            <section
              className="regression-section"
              aria-labelledby={listTitleId}
            >
              <div className="regression-section-head">
                <div className="regression-section-heading">
                  <h3 id={listTitleId}>回归列表</h3>
                  <p className="regression-hint">
                    冻结一条已评估 Run 的基线，然后加入候选 Run 做逐项对照。
                  </p>
                </div>
                <div className="regression-actions">
                  <button
                    type="button"
                    className="regression-btn regression-btn--primary"
                    onClick={openCreate}
                  >
                    <Plus aria-hidden="true" />
                    新建回归
                  </button>
                  <button
                    type="button"
                    className="regression-btn"
                    onClick={() => void loadList(pid, loadedRef.current.list)}
                    disabled={listLoading}
                    aria-busy={listLoading || undefined}
                  >
                    {listLoading ? (
                      <Spinner />
                    ) : (
                      <RefreshCw aria-hidden="true" />
                    )}
                    刷新列表
                  </button>
                </div>
              </div>

              {listLoading && !listLoaded ? (
                <p className="regression-loading-line" role="status">
                  <Spinner />
                  正在加载回归列表…
                </p>
              ) : null}
              {listLoading && listLoaded ? (
                <p className="regression-loading-line" role="status">
                  <Spinner />
                  正在刷新回归列表…
                </p>
              ) : null}
              {listError ? (
                <div
                  className="regression-feedback regression-feedback--error"
                  role="alert"
                  aria-live="assertive"
                >
                  <span>{listError}</span>
                  <button
                    type="button"
                    className="regression-btn regression-btn--small"
                    onClick={() => void loadList(pid, loadedRef.current.list)}
                    disabled={listLoading}
                  >
                    重试加载回归列表
                  </button>
                </div>
              ) : null}
              {listLoaded && !listError && regressions.length === 0 ? (
                <div className="regression-empty">
                  <strong>还没有回归</strong>
                  <p>
                    回归会冻结基线 Run 的条件、选定检查项和
                    findings，再对比后续候选。点击“新建回归”，选择一条已评估且已结束的
                    Run 作为基线开始。
                  </p>
                </div>
              ) : null}
              {regressions.length > 0 ? (
                <ul className="regression-list">
                  {regressions.map((item: any, index: number) => (
                    <li key={item?.id ?? index}>
                      <button
                        type="button"
                        className="regression-list-item"
                        onClick={() => {
                          setNotice(null)
                          openDetail(String(item.id))
                        }}
                      >
                        <span className="regression-list-main">
                          <span className="regression-list-title">
                            {item?.title || '未命名回归'}
                          </span>
                          <span className="regression-list-meta">
                            基线：{item?.baselineLabel || '未命名任务'} ·{' '}
                            <code>{item?.baselineKind || '—'}</code>
                          </span>
                          <span className="regression-list-meta">
                            候选 {item?.candidateCount ?? 0} 个 · 创建{' '}
                            {formatTime(item?.createdAt)}
                            {item?.updatedAt &&
                            item.updatedAt !== item.createdAt
                              ? ` · 更新 ${formatTime(item.updatedAt)}`
                              : ''}
                          </span>
                        </span>
                        <span className="regression-chip regression-chip--neutral">
                          查看详情
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            <section
              className="regression-section regression-rag"
              aria-labelledby={ragHeadingId}
            >
              <div className="regression-section-head">
                <div className="regression-section-heading">
                  <h3 id={ragHeadingId}>本地 AMD RAG 评测</h3>
                </div>
                <div className="regression-actions">
                  <button
                    type="button"
                    className="regression-btn regression-btn--primary"
                    onClick={() => void runLocalRag()}
                    disabled={ragRunning}
                    aria-busy={ragRunning || undefined}
                  >
                    {ragRunning ? <Spinner /> : <Play aria-hidden="true" />}
                    运行本地 AMD RAG 评测
                  </button>
                </div>
              </div>
              <p className="regression-rag-note">
                评测本机 AMD 本地检索端点；资源为工作台进程采样，不等同于独立
                AMD 部署进程资源。
              </p>
              <Feedback message={ragStatus} />
              {ragLoading && !ragLoaded ? (
                <p className="regression-loading-line" role="status">
                  <Spinner />
                  正在加载评测记录…
                </p>
              ) : null}
              {ragLoading && ragLoaded ? (
                <p className="regression-loading-line" role="status">
                  <Spinner />
                  正在刷新评测记录…
                </p>
              ) : null}
              {ragLoadError ? (
                <div
                  className="regression-feedback regression-feedback--error"
                  role="alert"
                  aria-live="assertive"
                >
                  <span>{ragLoadError}</span>
                  <button
                    type="button"
                    className="regression-btn regression-btn--small"
                    onClick={() => void loadRags(loadedRef.current.rag)}
                    disabled={ragLoading}
                  >
                    重试加载评测
                  </button>
                </div>
              ) : null}
              {ragLoaded && !ragLoadError && ragEvals.length === 0 ? (
                <div className="regression-empty">
                  <strong>尚无评测记录</strong>
                  <p>
                    点击“运行本地 AMD RAG
                    评测”后，这里会显示摘要、资源采样和逐项结果。评测只访问本机
                    AMD 本地检索端点。
                  </p>
                </div>
              ) : null}
              {ragEvals.length > 0 ? (
                <div className="regression-rag-results">
                  {ragEvals.map((result: any, index: number) =>
                    index === 0 ? (
                      <article
                        className="regression-card regression-rag-result"
                        key={result?.id ?? `rag-${index}`}
                      >
                        <RagResultView result={result} latest />
                      </article>
                    ) : (
                      <details
                        className="regression-card regression-rag-history"
                        key={result?.id ?? `rag-${index}`}
                      >
                        <summary>
                          更早的评测记录 · {formatTime(result?.createdAt)} ·
                          命中 {result?.summary?.hits ?? '—'} / 总数{' '}
                          {result?.summary?.total ?? arr(result?.cases).length}{' '}
                          · 不可用 {result?.summary?.unavailable ?? '—'}
                        </summary>
                        <RagResultView result={result} />
                      </details>
                    ),
                  )}
                </div>
              ) : null}
            </section>
          </>
        ) : null}

        {view === 'create' ? (
          <section
            className="regression-section"
            aria-labelledby={createTitleId}
          >
            <div className="regression-section-head">
              <div className="regression-section-heading">
                <h3 id={createTitleId}>新建回归</h3>
                <p className="regression-hint">
                  基线条件与 findings
                  会在创建时冻结；创建后不能修改允许变量或检查项。
                </p>
              </div>
            </div>

            {tasksLoading && !tasksLoaded ? (
              <p className="regression-loading-line" role="status">
                <Spinner />
                正在加载项目任务与已评估 Run…
              </p>
            ) : null}
            {tasksError ? (
              <div
                className="regression-feedback regression-feedback--error"
                role="alert"
                aria-live="assertive"
              >
                <span>{tasksError}</span>
                <button
                  type="button"
                  className="regression-btn regression-btn--small"
                  onClick={() => void loadTasks(pid, loadedRef.current.tasks)}
                  disabled={tasksLoading}
                >
                  重试加载任务
                </button>
              </div>
            ) : null}

            <form
              className="regression-card regression-create-form"
              onSubmit={(event) => void submitCreate(event)}
            >
              <div className="regression-field">
                <label htmlFor={createFieldTitleId}>回归标题</label>
                <input
                  id={createFieldTitleId}
                  className="regression-input"
                  type="text"
                  value={formTitle}
                  maxLength={120}
                  placeholder="例如：基线任务 回归"
                  onChange={(event) => {
                    setFormTitle(event.target.value)
                    setFormTitleTouched(true)
                    setCreateError('')
                  }}
                />
                <p className="regression-hint">
                  选择基线 Run 后默认填入“基线任务标题 回归”，可手动修改；最多
                  120 个字。
                </p>
              </div>

              <div className="regression-field">
                <label htmlFor={createBaselineId}>基线 Run</label>
                {tasksError && !tasksLoaded ? null : (
                  <select
                    id={createBaselineId}
                    className="regression-select"
                    value={baselineEntry ? baselineEntry.run.id : ''}
                    onChange={(event) =>
                      handleBaselineChange(event.target.value)
                    }
                    disabled={tasksLoading && !tasksLoaded}
                  >
                    <option value="">
                      {evaluatedRuns.length
                        ? '请选择已评估且已结束的基线 Run'
                        : '暂无可选的已评估 Run'}
                    </option>
                    {evaluatedRuns.map((entry) => (
                      <option key={entry.run.id} value={entry.run.id}>
                        {runOptionLabel(entry)}
                      </option>
                    ))}
                  </select>
                )}
                {tasksLoaded && !tasksError && evaluatedRuns.length === 0 ? (
                  <div className="regression-empty regression-empty--inline">
                    <strong>暂无可用的基线 Run</strong>
                    <p>
                      当前项目没有已评估且已结束的
                      Run。请先到任务页创建并运行任务，等待评估完成（出现
                      evaluation 且 Run 不再处于 running）后再回来创建回归。
                    </p>
                  </div>
                ) : null}
                {!tasksLoaded && !tasksLoading && !tasksError ? (
                  <p className="regression-loading-line" role="status">
                    <Spinner />
                    正在加载已评估 Run…
                  </p>
                ) : null}
                {baselineEntry ? (
                  <div className="regression-selected-hint">
                    <span>
                      <strong>已选基线：</strong>
                      {safeString(baselineEntry.task?.title).trim() ||
                        '未命名任务'}
                    </span>
                    <span>
                      第{' '}
                      {baselineEntry.run.revision === null ||
                      baselineEntry.run.revision === undefined
                        ? '?'
                        : baselineEntry.run.revision}{' '}
                      次 · <code>{baselineEntry.run.id}</code> ·{' '}
                      {localizeState(baselineEntry.run.state)}（
                      <code>{baselineEntry.run.state}</code>）
                    </span>
                    <span>
                      evaluationId：<code>{baselineEntry.run.evaluation}</code>
                    </span>
                  </div>
                ) : null}
              </div>

              <fieldset
                className="regression-fieldset"
                aria-describedby={createAllowedHintId}
              >
                <legend>允许变量</legend>
                <p className="regression-hint" id={createAllowedHintId}>
                  勾选表示对照时允许该变量不同；未勾选的变量必须一致，否则候选会被判为不可比。默认全部不勾选。
                </p>
                <div className="regression-check-grid">
                  {ALLOWED_VARIABLES.map((variable) => {
                    const id = rid(`allowed-${variable.key}`)
                    return (
                      <label
                        key={variable.key}
                        className="regression-check-label"
                        htmlFor={id}
                      >
                        <input
                          id={id}
                          type="checkbox"
                          checked={formAllowed.includes(variable.key)}
                          onChange={() => toggleFormAllowed(variable.key)}
                        />
                        <span>
                          {variable.label}（<code>{variable.key}</code>）
                        </span>
                      </label>
                    )
                  })}
                </div>
              </fieldset>

              <fieldset
                className="regression-fieldset"
                aria-describedby={createChecksHintId}
              >
                <legend>选定检查项</legend>
                <p className="regression-hint" id={createChecksHintId}>
                  从所选基线 Run 的 findings
                  生成；切换基线会重新生成并默认全选，至少保留一个。
                </p>
                {baselineEntry ? (
                  baselineCheckFindings.length ? (
                    <div className="regression-check-grid regression-check-grid--single">
                      {baselineCheckFindings.map((finding, index) => {
                        const key = String(finding.key)
                        const id = rid(`check-${index}`)
                        const effective = effectiveVerdictOfFinding(finding)
                        const rawVerdict =
                          typeof finding.verdict === 'string'
                            ? finding.verdict
                            : undefined
                        const effectiveText = effective
                          ? `${verdictLabel(effective)}（${effective}）`
                          : '未记录'
                        const rawText =
                          rawVerdict && rawVerdict !== effective
                            ? `，原始 verdict ${rawVerdict}`
                            : ''
                        return (
                          <label
                            key={key}
                            className="regression-check-label"
                            htmlFor={id}
                          >
                            <input
                              id={id}
                              type="checkbox"
                              checked={formChecks.includes(key)}
                              onChange={() => toggleFormCheck(key)}
                            />
                            <span>
                              <code>{key}</code> · {effectiveText}
                              {rawText}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="regression-empty regression-empty--inline">
                      <strong>该基线没有 findings</strong>
                      <p>
                        所选基线 Run
                        的评估没有检查项提供给回归，请选择其他已评估 Run。
                      </p>
                    </div>
                  )
                ) : (
                  <p className="regression-hint">
                    请先选择基线 Run，随后在此选择要对比的检查项（默认全选）。
                  </p>
                )}
                {baselineEntry && baselineCheckFindings.length ? (
                  <p className="regression-hint">
                    已选{' '}
                    {
                      baselineCheckFindings.filter((finding) =>
                        formChecks.includes(String(finding.key)),
                      ).length
                    }{' '}
                    / {baselineCheckFindings.length} 项。
                  </p>
                ) : null}
              </fieldset>

              {createError ? (
                <div
                  className="regression-feedback regression-feedback--error"
                  role="alert"
                  aria-live="assertive"
                >
                  {createError}
                </div>
              ) : null}

              <div className="regression-actions regression-actions--end">
                <button
                  type="submit"
                  className="regression-btn regression-btn--primary"
                  disabled={
                    creating ||
                    !baselineEntry ||
                    !baselineEntry.run?.id ||
                    !formTitle.trim() ||
                    formChecks.length === 0
                  }
                  aria-busy={creating || undefined}
                >
                  {creating ? <Spinner /> : <Plus aria-hidden="true" />}
                  创建回归
                </button>
              </div>
              {!baselineEntry ? (
                <p className="regression-hint">
                  请选择基线 Run
                  并至少保留一个检查项；无基线或无可选检查项时不能创建。
                </p>
              ) : formChecks.length === 0 ? (
                <p className="regression-hint">
                  至少选择一个检查项后才能创建回归。
                </p>
              ) : null}
            </form>
          </section>
        ) : null}

        {view === 'detail' ? (
          <>
            {!detail && detailError ? (
              <div
                className="regression-feedback regression-feedback--error"
                role="alert"
                aria-live="assertive"
              >
                <span>{detailError}</span>
                <button
                  type="button"
                  className="regression-btn regression-btn--small"
                  onClick={() => void loadDetail(detailId, false)}
                  disabled={detailLoading}
                >
                  重试加载详情
                </button>
              </div>
            ) : null}
            {!detail && detailLoading ? (
              <p className="regression-loading-line" role="status">
                <Spinner />
                正在加载回归详情…
              </p>
            ) : null}
            {detail && detailError ? (
              <div
                className="regression-feedback regression-feedback--error"
                role="alert"
                aria-live="assertive"
              >
                <span>
                  {detailError}
                  （已保留上次加载的详情）
                </span>
                <button
                  type="button"
                  className="regression-btn regression-btn--small"
                  onClick={refreshDetailView}
                  disabled={detailLoading}
                >
                  重试加载详情
                </button>
              </div>
            ) : null}
            {detail && detailLoading ? (
              <p className="regression-loading-line" role="status">
                <Spinner />
                正在刷新详情…
              </p>
            ) : null}

            {detail ? (
              <>
                <div className="regression-detail-heading">
                  <p className="regression-eyebrow">回归详情</p>
                  <h2 id={detailTitleId} className="regression-detail-title">
                    {detail.title || '未命名回归'}
                  </h2>
                  <p className="regression-meta-line">
                    创建 {formatTime(detail.createdAt)} · 更新{' '}
                    {formatTime(detail.updatedAt)} · 回归 ID{' '}
                    <code>{detail.id}</code>
                  </p>
                </div>

                <section
                  className="regression-card regression-baseline"
                  aria-labelledby={baselineHeadingId}
                >
                  <div className="regression-card-head">
                    <h3 id={baselineHeadingId}>基线</h3>
                    <span className="regression-chip regression-chip--neutral">
                      冻结快照
                    </span>
                  </div>
                  <dl className="regression-facts">
                    <div>
                      <dt>任务标题</dt>
                      <dd>
                        {detail.baseline?.taskTitle?.trim() || '未命名任务'}
                      </dd>
                    </div>
                    <div>
                      <dt>run id</dt>
                      <dd>
                        <code>
                          {detail.baseline?.runId ??
                            detail.baselineRunId ??
                            '—'}
                        </code>
                      </dd>
                    </div>
                    <div>
                      <dt>kind</dt>
                      <dd>
                        <code>{detail.baseline?.kind || '—'}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>state</dt>
                      <dd>
                        {localizeState(detail.baseline?.state)}（
                        <code>{detail.baseline?.state ?? '—'}</code>）
                      </dd>
                    </div>
                    <div>
                      <dt>accepted</dt>
                      <dd>
                        {detail.baseline?.accepted
                          ? '是（true）'
                          : '否（false）'}
                      </dd>
                    </div>
                    <div>
                      <dt>evaluationId</dt>
                      <dd>
                        <code>{detail.baseline?.evaluationId || '—'}</code>
                      </dd>
                    </div>
                    {detail.baseline?.revision !== null &&
                    detail.baseline?.revision !== undefined ? (
                      <div>
                        <dt>revision</dt>
                        <dd>第 {String(detail.baseline.revision)} 次</dd>
                      </div>
                    ) : null}
                  </dl>

                  <div className="regression-subblock">
                    <h4>允许变量</h4>
                    {detailAllowed.length ? (
                      <div className="regression-chip-row">
                        {detailAllowed.map((key: any) => (
                          <span
                            className="regression-chip regression-chip--info"
                            key={String(key)}
                          >
                            {allowedLabel(key)}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="regression-hint">
                        无（未允许任何变量变化；所有变量必须一致）。
                      </p>
                    )}
                  </div>

                  <div className="regression-subblock">
                    <h4>选定检查项</h4>
                    {detailChecks.length ? (
                      <div className="regression-chip-row">
                        {detailChecks.map((key: any) => (
                          <code className="regression-key" key={String(key)}>
                            {String(key)}
                          </code>
                        ))}
                      </div>
                    ) : (
                      <p className="regression-hint">未选择检查项。</p>
                    )}
                  </div>

                  <div className="regression-subblock">
                    <h4>基线冻结条件</h4>
                    {baselineConditions.length ? (
                      <ul className="regression-condition-list">
                        {baselineConditions.map(
                          (condition: any, index: number) => (
                            <li
                              className="regression-condition"
                              key={`${condition?.key ?? 'condition'}-${index}`}
                            >
                              <div className="regression-condition-head">
                                <span className="regression-condition-label">
                                  {condition?.label ?? condition?.key ?? '条件'}
                                </span>
                                <code className="regression-condition-display">
                                  {condition?.display ?? '未记录'}
                                </code>
                              </div>
                              <code className="regression-condition-value">
                                {describeValue(condition?.value)}
                              </code>
                            </li>
                          ),
                        )}
                      </ul>
                    ) : (
                      <p className="regression-hint">无冻结条件记录。</p>
                    )}
                  </div>

                  <div className="regression-subblock">
                    <h4>基线 findings</h4>
                    {baselineFindings.length ? (
                      <ul className="regression-finding-list">
                        {baselineFindings.map((finding: any, index: number) => {
                          const effective =
                            finding?.effectiveVerdict ??
                            effectiveVerdictOfFinding(finding)
                          return (
                            <li
                              className="regression-finding"
                              key={`${finding?.key ?? 'finding'}-${index}`}
                            >
                              <div className="regression-finding-head">
                                <code className="regression-key">
                                  {finding?.key ?? '—'}
                                </code>
                                <VerdictBadge
                                  value={effective}
                                  prefix="effectiveVerdict"
                                />
                                <VerdictBadge
                                  value={finding?.verdict}
                                  prefix="verdict"
                                />
                              </div>
                              <p className="regression-reason-text">
                                <span className="regression-field-tag">
                                  reason
                                </span>
                                {finding?.reason
                                  ? String(finding.reason)
                                  : '（空）'}
                              </p>
                              <div className="regression-finding-foot">
                                <span>
                                  rule：<code>{finding?.rule ?? '—'}</code>
                                </span>
                                <span>
                                  decision：
                                  <code>{finding?.decision ?? '—'}</code>
                                </span>
                                {artifactsOf(finding).length ? (
                                  <span>
                                    artifacts：{artifactsOf(finding).length} 个
                                  </span>
                                ) : null}
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    ) : (
                      <p className="regression-hint">基线没有 findings。</p>
                    )}
                  </div>

                  <div className="regression-subblock">
                    <h4>基线 artifacts</h4>
                    {baselineArtifacts.length ? (
                      <ul className="regression-artifact-list">
                        {baselineArtifacts.map(
                          (artifact: any, index: number) => (
                            <li
                              className="regression-artifact-item"
                              key={`${artifact?.id ?? 'artifact'}-${index}`}
                            >
                              <span className="regression-artifact-kind">
                                {artifact?.kind || '未知类型'}
                              </span>
                              <span>
                                id <code>{artifact?.id ?? '—'}</code>
                              </span>
                              <span title={safeString(artifact?.sha)}>
                                sha <code>{shortId(artifact?.sha, 16)}</code>
                              </span>
                            </li>
                          ),
                        )}
                      </ul>
                    ) : (
                      <p className="regression-hint">无基线 artifacts。</p>
                    )}
                  </div>
                </section>

                <section
                  className="regression-section"
                  aria-labelledby={candidatesHeadingId}
                >
                  <div className="regression-section-head">
                    <div className="regression-section-heading">
                      <h3 id={candidatesHeadingId}>
                        候选对比
                        <span className="regression-count">
                          {detailCandidates.length}
                        </span>
                      </h3>
                      <p className="regression-hint">
                        选定检查项按基线快照逐项对照；不可比时不作推断性结论。
                      </p>
                    </div>
                  </div>

                  <form
                    className="regression-card regression-candidate-form"
                    onSubmit={(event) => void submitCandidate(event)}
                  >
                    <div className="regression-field">
                      <label htmlFor={candidateRunSelectId}>选择候选 Run</label>
                      <select
                        id={candidateRunSelectId}
                        className="regression-select"
                        value={validCandidateRunId}
                        onChange={(event) => {
                          setCandidateRunId(event.target.value)
                          setCandidateStatus(null)
                        }}
                        disabled={
                          busyAddingOrRerunning || availableRuns.length === 0
                        }
                      >
                        <option value="">
                          {availableRuns.length
                            ? '请选择同项目的其他已评估 Run'
                            : '没有可加入的已评估 Run'}
                        </option>
                        {availableRuns.map((entry) => (
                          <option key={entry.run.id} value={entry.run.id}>
                            {runOptionLabel(entry)}
                          </option>
                        ))}
                      </select>
                      <p className="regression-hint">
                        仅列出同项目中已评估且已结束的
                        Run，已排除基线和已加入的候选；矩阵格子不受此限制。
                      </p>
                    </div>
                    <div className="regression-field">
                      <label htmlFor={candidateLabelInputId}>
                        候选标签（可选）
                      </label>
                      <input
                        id={candidateLabelInputId}
                        className="regression-input"
                        type="text"
                        value={candidateLabel}
                        maxLength={120}
                        placeholder="留空则由后端生成默认标签"
                        onChange={(event) => {
                          setCandidateLabel(event.target.value)
                          setCandidateStatus(null)
                        }}
                        disabled={busyAddingOrRerunning}
                      />
                    </div>
                    {tasksError ? (
                      <div
                        className="regression-feedback regression-feedback--error"
                        role="alert"
                        aria-live="assertive"
                      >
                        <span>{tasksError}</span>
                        <button
                          type="button"
                          className="regression-btn regression-btn--small"
                          onClick={() =>
                            void loadTasks(pid, loadedRef.current.tasks)
                          }
                          disabled={tasksLoading}
                        >
                          重试加载任务
                        </button>
                      </div>
                    ) : null}
                    <div className="regression-actions">
                      <button
                        type="submit"
                        className="regression-btn regression-btn--primary"
                        disabled={
                          busyAddingOrRerunning || availableRuns.length === 0
                        }
                        aria-busy={adding || undefined}
                      >
                        {adding ? <Spinner /> : <Plus aria-hidden="true" />}
                        加入对比
                      </button>
                      <button
                        type="button"
                        className="regression-btn"
                        onClick={() => void rerunBaseline()}
                        disabled={busyAddingOrRerunning}
                        aria-busy={rerunning || undefined}
                      >
                        {rerunning ? <Spinner /> : <Play aria-hidden="true" />}
                        复跑基线
                      </button>
                    </div>
                    <p className="regression-hint">
                      “复跑基线”会用冻结的基线配方新建任务并启动
                      Run，随后自动加入候选项；完成评估前候选会显示“等待评估”。本面板不自动轮询，请稍后点击“刷新详情”。
                    </p>
                    <Feedback message={candidateStatus} />
                  </form>

                  {detailCandidates.length === 0 ? (
                    <div className="regression-empty">
                      <strong>尚未加入候选</strong>
                      <p>
                        从上方选择一个同项目的已评估 Run
                        加入对比，或点击“复跑基线”生成新的候选 Run。
                      </p>
                    </div>
                  ) : (
                    <ul className="regression-candidates">
                      {detailCandidates.map((candidate: any, index: number) => {
                        const comparison = candidate?.comparison ?? {}
                        const statusKey = String(comparison.status ?? '')
                        const comparisonInfo = COMPARISON_STATUS_INFO[
                          statusKey
                        ] ?? {
                          label: statusKey || '未知状态',
                          tone: 'neutral',
                        }
                        const outcomeKey = String(comparison.outcome ?? '')
                        const outcomeInfo = OUTCOME_INFO[outcomeKey] ?? {
                          label: outcomeKey || '—',
                          tone: 'neutral',
                        }
                        const checks = arr(comparison.checks)
                        const counts = comparison.counts ?? {}
                        const reasons = arr(comparison.reasons)
                        const allowedChanges = arr(comparison.allowedChanges)
                        const incomparable =
                          comparison.status === 'incomparable'
                        const pending = comparison.status === 'pending'
                        return (
                          <li
                            className="regression-card regression-candidate"
                            key={candidate?.runId ?? index}
                            data-comparison-status={statusKey || undefined}
                          >
                            <div className="regression-candidate-head">
                              <div className="regression-candidate-title">
                                <span className="regression-eyebrow">候选</span>
                                <h4>
                                  {candidate?.label ||
                                    candidate?.runId ||
                                    '未命名候选'}
                                </h4>
                              </div>
                              <div className="regression-chip-row">
                                <span
                                  className={`regression-badge regression-badge--${comparisonInfo.tone}`}
                                >
                                  {comparisonInfo.label}
                                </span>
                                {!incomparable && !pending ? (
                                  <span
                                    className={`regression-badge regression-badge--${outcomeInfo.tone}`}
                                  >
                                    outcome：{outcomeInfo.label}
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <dl className="regression-facts">
                              <div>
                                <dt>source</dt>
                                <dd>{sourceLabel(candidate?.source)}</dd>
                              </div>
                              <div>
                                <dt>任务标题</dt>
                                <dd>
                                  {candidate?.taskTitle?.trim?.() ||
                                    '未命名任务'}
                                </dd>
                              </div>
                              <div>
                                <dt>run id</dt>
                                <dd>
                                  <code>{candidate?.runId ?? '—'}</code>
                                </dd>
                              </div>
                              <div>
                                <dt>kind</dt>
                                <dd>
                                  <code>{candidate?.kind || '—'}</code>
                                </dd>
                              </div>
                              <div>
                                <dt>accepted</dt>
                                <dd>
                                  {candidate?.accepted
                                    ? '是（true）'
                                    : '否（false）'}
                                </dd>
                              </div>
                              <div>
                                <dt>evaluationId</dt>
                                <dd>
                                  {candidate?.evaluationId ? (
                                    <code>{candidate.evaluationId}</code>
                                  ) : (
                                    '尚未生成'
                                  )}
                                </dd>
                              </div>
                              {candidate?.revision !== null &&
                              candidate?.revision !== undefined ? (
                                <div>
                                  <dt>revision</dt>
                                  <dd>第 {String(candidate.revision)} 次</dd>
                                </div>
                              ) : null}
                              {candidate?.state ? (
                                <div>
                                  <dt>state</dt>
                                  <dd>
                                    {localizeState(candidate.state)}（
                                    <code>{candidate.state}</code>）
                                  </dd>
                                </div>
                              ) : null}
                            </dl>

                            {pending ? (
                              <div className="regression-state-banner regression-state-banner--pending">
                                <strong>等待评估</strong>
                                <p>
                                  候选已创建，但评估尚未完成，当前没有可比较的检查结果。arb3/dcp
                                  等配方需要 runner
                                  执行；请稍后点击顶部“刷新详情”手动查看，本面板不会自动轮询。
                                </p>
                              </div>
                            ) : null}

                            {incomparable ? (
                              <>
                                <div className="regression-state-banner regression-state-banner--incomparable">
                                  <strong>不可比</strong>
                                  <p>
                                    固定条件存在未允许的差异。本次不判定为可比，也不据此给出推断性结论或根因；以下仅列出后端返回的原因、已允许变化和逐项原始记录。
                                  </p>
                                </div>
                                <div className="regression-reasons">
                                  <h5>不可比原因（未允许的固定条件差异）</h5>
                                  {reasons.length ? (
                                    <ChangeList changes={reasons} />
                                  ) : (
                                    <p className="regression-hint">
                                      后端未返回具体原因；仍以“不可比”状态为准。
                                    </p>
                                  )}
                                </div>
                                <div className="regression-allowed-changes">
                                  <h5>已允许变化（不是不可比原因）</h5>
                                  <p className="regression-hint">
                                    这些变量已允许不同，因此不是不可比原因；下方“不可比原因”只包含未允许的固定条件差异。
                                  </p>
                                  <ChangeList changes={allowedChanges} />
                                </div>
                              </>
                            ) : null}

                            {!incomparable &&
                            !pending &&
                            allowedChanges.length ? (
                              <div className="regression-allowed-changes">
                                <h5>已允许变化（不是不可比原因）</h5>
                                <ChangeList changes={allowedChanges} />
                              </div>
                            ) : null}

                            {!pending ? (
                              <div className="regression-counts-block">
                                <h5>
                                  {incomparable
                                    ? '逐项分类计数（不改变“不可比”判定）'
                                    : '检查项计数 counts'}
                                </h5>
                                <dl
                                  className="regression-count-grid"
                                  aria-label="检查项计数"
                                >
                                  {COUNT_FIELDS.map((field) => (
                                    <div
                                      className={`regression-count${Number(counts[field.key] ?? 0) > 0 ? ` regression-count--${field.tone}` : ''}`}
                                      key={field.key}
                                    >
                                      <dt>{field.label}</dt>
                                      <dd>{counts[field.key] ?? 0}</dd>
                                    </div>
                                  ))}
                                </dl>
                                {incomparable ? (
                                  <p className="regression-hint">
                                    不可比时，计数和逐项状态仅作为后端检查记录，不能作为回归结论或根因。
                                  </p>
                                ) : null}
                              </div>
                            ) : null}

                            {checks.length ? (
                              <div className="regression-checks-block">
                                <h5>
                                  逐项检查
                                  <span className="regression-count">
                                    {checks.length}
                                  </span>
                                </h5>
                                {incomparable ? (
                                  <p className="regression-hint">
                                    “不可比”状态下，以下逐项状态不构成可比性结论。
                                  </p>
                                ) : null}
                                <ul className="regression-checks">
                                  {checks.map(
                                    (check: any, checkIndex: number) => {
                                      const checkInfo = CHECK_STATUS_INFO[
                                        String(check?.status)
                                      ] ?? {
                                        label: String(
                                          check?.status ?? '未知状态',
                                        ),
                                        tone: 'neutral',
                                      }
                                      const checkKey = String(check?.key ?? '')
                                      const baselineSide = check?.baseline
                                      const candidateSide = check?.candidate
                                      return (
                                        <li
                                          className="regression-check"
                                          key={`${checkKey}-${checkIndex}`}
                                          data-check-status={String(
                                            check?.status ?? '',
                                          )}
                                        >
                                          <div className="regression-check-head">
                                            <code className="regression-key">
                                              {checkKey || '—'}
                                            </code>
                                            <span
                                              className={`regression-badge regression-badge--${checkInfo.tone}`}
                                            >
                                              {checkInfo.label}
                                            </span>
                                          </div>
                                          <div className="regression-check-sides">
                                            <FindingSide
                                              title="基线"
                                              side={baselineSide}
                                            />
                                            <FindingSide
                                              title="候选"
                                              side={candidateSide}
                                            />
                                          </div>
                                          <details className="regression-check-evidence">
                                            <summary>
                                              展开原始理由与证据
                                            </summary>
                                            <div className="regression-evidence-body">
                                              <div className="regression-evidence-sides">
                                                {(
                                                  [
                                                    'baseline',
                                                    'candidate',
                                                  ] as const
                                                ).map((side) => {
                                                  const sideData =
                                                    side === 'baseline'
                                                      ? baselineSide
                                                      : candidateSide
                                                  const sideName =
                                                    side === 'baseline'
                                                      ? '基线'
                                                      : '候选'
                                                  const artifacts =
                                                    artifactsOf(sideData)
                                                  return (
                                                    <div
                                                      className="regression-evidence-side"
                                                      key={side}
                                                    >
                                                      <div className="regression-evidence-title">
                                                        {sideName}证据
                                                      </div>
                                                      <div className="regression-raw-reason">
                                                        <span className="regression-field-tag">
                                                          {sideName}原始 reason
                                                        </span>
                                                        <p>
                                                          {hasFindingSide(
                                                            sideData,
                                                          )
                                                            ? sideData?.reason
                                                              ? String(
                                                                  sideData.reason,
                                                                )
                                                              : '（空）'
                                                            : '缺证：该侧没有 finding。'}
                                                        </p>
                                                      </div>
                                                      <div className="regression-evidence-artifacts">
                                                        <span className="regression-field-tag">
                                                          {sideName} artifacts
                                                        </span>
                                                        {artifacts.length ? (
                                                          <div className="regression-artifact-actions">
                                                            {artifacts.map(
                                                              (
                                                                artifact: any,
                                                                artifactIndex: number,
                                                              ) => {
                                                                const sameLoading =
                                                                  viewer?.loading &&
                                                                  viewer?.checkKey ===
                                                                    checkKey &&
                                                                  viewer?.side ===
                                                                    side &&
                                                                  viewer?.artifactId ===
                                                                    artifact.id
                                                                return (
                                                                  <button
                                                                    type="button"
                                                                    className="regression-btn regression-btn--small regression-btn--ghost"
                                                                    key={`${artifact.id}-${artifactIndex}`}
                                                                    title={`${artifact.kind ?? ''} · ${artifact.id}${artifact.locator ? ' · ' + artifact.locator : ''}`}
                                                                    onClick={() =>
                                                                      openArtifact(
                                                                        checkKey,
                                                                        side,
                                                                        artifact,
                                                                      )
                                                                    }
                                                                    aria-busy={
                                                                      sameLoading ||
                                                                      undefined
                                                                    }
                                                                  >
                                                                    {sameLoading ? (
                                                                      <Spinner />
                                                                    ) : (
                                                                      <Eye aria-hidden="true" />
                                                                    )}
                                                                    查看
                                                                    {sideName}
                                                                    报告 ·{' '}
                                                                    {artifact.kind ||
                                                                      '未知类型'}{' '}
                                                                    ·{' '}
                                                                    {shortId(
                                                                      artifact.id,
                                                                    )}
                                                                  </button>
                                                                )
                                                              },
                                                            )}
                                                          </div>
                                                        ) : (
                                                          <span className="regression-hint-inline">
                                                            该侧无报告 artifacts
                                                          </span>
                                                        )}
                                                      </div>
                                                    </div>
                                                  )
                                                })}
                                              </div>
                                              {viewer &&
                                              viewer.checkKey === checkKey ? (
                                                <div className="regression-artifact-viewer">
                                                  <div className="regression-artifact-viewer-head">
                                                    <h5>
                                                      报告预览 ·{' '}
                                                      {viewer.side ===
                                                      'baseline'
                                                        ? '基线'
                                                        : '候选'}{' '}
                                                      ·{' '}
                                                      {viewer.kind ||
                                                        '未知类型'}{' '}
                                                      ·{' '}
                                                      <code>
                                                        {shortId(
                                                          viewer.artifactId,
                                                        )}
                                                      </code>
                                                    </h5>
                                                    <button
                                                      type="button"
                                                      className="regression-btn regression-btn--small"
                                                      onClick={closeArtifact}
                                                    >
                                                      <X aria-hidden="true" />
                                                      关闭预览
                                                    </button>
                                                  </div>
                                                  {viewer.loading ? (
                                                    <p
                                                      className="regression-loading-line"
                                                      role="status"
                                                    >
                                                      <Spinner />
                                                      正在读取报告…
                                                    </p>
                                                  ) : viewer.error ? (
                                                    <div
                                                      className="regression-feedback regression-feedback--error"
                                                      role="alert"
                                                      aria-live="assertive"
                                                    >
                                                      <span>
                                                        {viewer.error}
                                                      </span>
                                                      <button
                                                        type="button"
                                                        className="regression-btn regression-btn--small"
                                                        onClick={() =>
                                                          openArtifact(
                                                            viewer.checkKey,
                                                            viewer.side,
                                                            viewer.artifact,
                                                          )
                                                        }
                                                      >
                                                        重试读取报告
                                                      </button>
                                                    </div>
                                                  ) : (
                                                    <>
                                                      <pre
                                                        className="regression-artifact-text"
                                                        tabIndex={0}
                                                        aria-label={`${viewer.side === 'baseline' ? '基线' : '候选'}报告文本（只读）`}
                                                      >
                                                        {viewer.text}
                                                      </pre>
                                                      {!viewer.text ? (
                                                        <p className="regression-hint">
                                                          报告文本为空。
                                                        </p>
                                                      ) : null}
                                                    </>
                                                  )}
                                                </div>
                                              ) : null}
                                            </div>
                                          </details>
                                        </li>
                                      )
                                    },
                                  )}
                                </ul>
                              </div>
                            ) : !pending ? (
                              <p className="regression-hint">
                                没有可显示的逐项检查。
                              </p>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </section>

                <section
                  className="regression-section"
                  aria-labelledby={matrixHeadingId}
                >
                  <div className="regression-section-head">
                    <div className="regression-section-heading">
                      <h3 id={matrixHeadingId}>对照矩阵</h3>
                      <p className="regression-hint">
                        行、列各 2–8 个取值；为每格关联同项目一条已评估
                        Run，留空即缺格。“生成矩阵”只在本地生成草稿，“保存矩阵”才写入。
                      </p>
                    </div>
                  </div>

                  <Feedback message={matrixFormMsg} />

                  {!detailMatrix || matrixDraft ? (
                    <>
                      <form
                        className="regression-card regression-matrix-form"
                        onSubmit={handleGenerateMatrix}
                        noValidate
                      >
                        <div className="regression-form-grid">
                          <div className="regression-field">
                            <label htmlFor={matrixRowNameId}>行轴名称</label>
                            <input
                              id={matrixRowNameId}
                              className="regression-input"
                              type="text"
                              value={matrixRowName}
                              maxLength={120}
                              placeholder="例如：版本"
                              onChange={(event) => {
                                setMatrixRowName(event.target.value)
                                setMatrixFormMsg(null)
                              }}
                              disabled={savingMatrix}
                            />
                          </div>
                          <div className="regression-field">
                            <label htmlFor={matrixColNameId}>列轴名称</label>
                            <input
                              id={matrixColNameId}
                              className="regression-input"
                              type="text"
                              value={matrixColName}
                              maxLength={120}
                              placeholder="例如：观测方式"
                              onChange={(event) => {
                                setMatrixColName(event.target.value)
                                setMatrixFormMsg(null)
                              }}
                              disabled={savingMatrix}
                            />
                          </div>
                        </div>
                        <div className="regression-form-grid">
                          <div className="regression-field">
                            <label htmlFor={matrixRowsTextId}>
                              行值（每行一个）
                            </label>
                            <textarea
                              id={matrixRowsTextId}
                              className="regression-textarea"
                              value={matrixRowsText}
                              rows={4}
                              placeholder={'例如：\n基线版本\n候选版本'}
                              aria-describedby={matrixRowsHintId}
                              onChange={(event) => {
                                setMatrixRowsText(event.target.value)
                                setMatrixFormMsg(null)
                              }}
                              disabled={savingMatrix}
                            />
                            <p
                              className="regression-hint"
                              id={matrixRowsHintId}
                            >
                              每行填写一个行值，需 2–8 个（当前{' '}
                              {
                                matrixRowsText
                                  .split(/\r?\n/)
                                  .map((line) => line.trim())
                                  .filter(Boolean).length
                              }{' '}
                              个）。
                            </p>
                          </div>
                          <div className="regression-field">
                            <label htmlFor={matrixColsTextId}>
                              列值（每行一个）
                            </label>
                            <textarea
                              id={matrixColsTextId}
                              className="regression-textarea"
                              value={matrixColsText}
                              rows={4}
                              placeholder={'例如：\n静态检查\n实测波形'}
                              aria-describedby={matrixColsHintId}
                              onChange={(event) => {
                                setMatrixColsText(event.target.value)
                                setMatrixFormMsg(null)
                              }}
                              disabled={savingMatrix}
                            />
                            <p
                              className="regression-hint"
                              id={matrixColsHintId}
                            >
                              每行填写一个列值，需 2–8 个（当前{' '}
                              {
                                matrixColsText
                                  .split(/\r?\n/)
                                  .map((line) => line.trim())
                                  .filter(Boolean).length
                              }{' '}
                              个）。
                            </p>
                          </div>
                        </div>
                        <div className="regression-actions">
                          <button
                            type="submit"
                            className="regression-btn regression-btn--primary"
                            disabled={savingMatrix}
                          >
                            <Pencil aria-hidden="true" />
                            生成矩阵
                          </button>
                          <span className="regression-hint-inline">
                            行、列的 key 会按顺序在本地生成为 r1、r2… 与
                            c1、c2…；轴标签使用你填写的文字。
                          </span>
                        </div>
                      </form>

                      {matrixDraft ? (
                        <div className="regression-matrix-draft">
                          <div className="regression-card-head">
                            <div>
                              <h4>
                                矩阵草稿：{matrixDraft.rowLabel} ×{' '}
                                {matrixDraft.colLabel}
                              </h4>
                              <p className="regression-hint">
                                已生成 {matrixDraft.rows.length} ×{' '}
                                {matrixDraft.cols.length} 共{' '}
                                {matrixDraft.rows.length *
                                  matrixDraft.cols.length}{' '}
                                个格子；尚未保存。每格可关联一条已评估
                                Run（可选基线、候选或其他同项目
                                Run），留空即缺格。
                              </p>
                            </div>
                            <span className="regression-chip regression-chip--warn">
                              草稿
                            </span>
                          </div>
                          <div className="regression-matrix-editor">
                            {matrixDraft.rows.map((row) => (
                              <fieldset
                                className="regression-matrix-row"
                                key={row.key}
                              >
                                <legend>
                                  {row.label} <code>{row.key}</code>
                                </legend>
                                {matrixDraft.cols.map((col) => {
                                  const key = coord(row.key, col.key)
                                  const value = matrixDraft.cells[key] ?? {
                                    runId: '',
                                    note: '',
                                  }
                                  const selectId = rid(
                                    `matrix-${row.key}-${col.key}-run`,
                                  )
                                  const noteId = rid(
                                    `matrix-${row.key}-${col.key}-note`,
                                  )
                                  return (
                                    <div
                                      className="regression-matrix-cell-editor"
                                      key={key}
                                    >
                                      <div className="regression-matrix-cell-title">
                                        「{row.label}」×「{col.label}」{' '}
                                        <code>
                                          {row.key} / {col.key}
                                        </code>
                                      </div>
                                      <div className="regression-field">
                                        <label htmlFor={selectId}>
                                          「{row.label}」×「{col.label}」的 Run
                                        </label>
                                        <select
                                          id={selectId}
                                          className="regression-select"
                                          value={value.runId}
                                          onChange={(event) =>
                                            updateMatrixCell(row.key, col.key, {
                                              runId: event.target.value,
                                            })
                                          }
                                          disabled={savingMatrix}
                                        >
                                          <option value="">
                                            缺格（不关联 Run）
                                          </option>
                                          {evaluatedRuns.map((entry) => (
                                            <option
                                              key={entry.run.id}
                                              value={entry.run.id}
                                            >
                                              {runOptionLabel(entry)}
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                      <div className="regression-field">
                                        <label htmlFor={noteId}>
                                          「{row.label}」×「{col.label}
                                          」备注（可选）
                                        </label>
                                        <input
                                          id={noteId}
                                          className="regression-input"
                                          type="text"
                                          value={value.note}
                                          maxLength={2000}
                                          placeholder="可填写该格的观测说明"
                                          onChange={(event) =>
                                            updateMatrixCell(row.key, col.key, {
                                              note: event.target.value,
                                            })
                                          }
                                          disabled={savingMatrix}
                                        />
                                      </div>
                                    </div>
                                  )
                                })}
                              </fieldset>
                            ))}
                          </div>
                          <div className="regression-actions">
                            <button
                              type="button"
                              className="regression-btn regression-btn--primary"
                              onClick={() => void saveMatrix()}
                              disabled={savingMatrix}
                              aria-busy={savingMatrix || undefined}
                            >
                              {savingMatrix ? (
                                <Spinner />
                              ) : (
                                <Save aria-hidden="true" />
                              )}
                              保存矩阵
                            </button>
                            {detailMatrix ? (
                              <button
                                type="button"
                                className="regression-btn"
                                onClick={cancelMatrixEdit}
                                disabled={savingMatrix}
                              >
                                取消编辑
                              </button>
                            ) : null}
                            <span className="regression-hint-inline">
                              留空的格子保存为缺格，不提交
                              runId；提交时包含全部行×列组合。
                            </span>
                          </div>
                          <Feedback message={matrixSaveMsg} />
                        </div>
                      ) : null}
                    </>
                  ) : null}

                  {detailMatrix ? (
                    <div className="regression-matrix-view">
                      <div className="regression-card-head">
                        <div>
                          <h4>
                            {detailMatrix.rowLabel} × {detailMatrix.colLabel}
                          </h4>
                          <p className="regression-hint">
                            已保存的 enriched
                            matrix：每格展示任务标签、输入摘要与观测判定；空格明确为“缺格”。
                          </p>
                        </div>
                        <button
                          type="button"
                          className="regression-btn"
                          onClick={editMatrix}
                          disabled={savingMatrix}
                        >
                          <Pencil aria-hidden="true" />
                          编辑矩阵
                        </button>
                      </div>

                      <div
                        className="regression-table-scroll"
                        role="region"
                        aria-label={`对照矩阵 ${detailMatrix.rowLabel} × ${detailMatrix.colLabel}（可横向滚动）`}
                        tabIndex={0}
                      >
                        <table
                          className="regression-table regression-matrix-table"
                          style={{
                            minWidth: `${Math.max(1, arr(detailMatrix.cols).length) * 160 + 110}px`,
                          }}
                        >
                          <caption className="regression-sr-only">
                            对照矩阵：行 {detailMatrix.rowLabel}，列{' '}
                            {detailMatrix.colLabel}
                          </caption>
                          <thead>
                            <tr>
                              <th scope="col">
                                行 {detailMatrix.rowLabel} ＼ 列{' '}
                                {detailMatrix.colLabel}
                              </th>
                              {arr(detailMatrix.cols).map((col: any) => (
                                <th scope="col" key={String(col?.key)}>
                                  {col?.label ?? '—'}
                                  <small>
                                    <code>{col?.key ?? '—'}</code>
                                  </small>
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {arr(detailMatrix.rows).map((row: any) => (
                              <tr key={String(row?.key)}>
                                <th scope="row">
                                  {row?.label ?? '—'}
                                  <small>
                                    <code>{row?.key ?? '—'}</code>
                                  </small>
                                </th>
                                {arr(detailMatrix.cols).map((col: any) => {
                                  const cell = matrixCells.get(
                                    coord(String(row?.key), String(col?.key)),
                                  )
                                  if (!cell || cell.missing) {
                                    return (
                                      <td
                                        key={String(col?.key)}
                                        className="regression-matrix-td regression-matrix-td--missing"
                                      >
                                        <div className="regression-matrix-missing">
                                          <span className="regression-badge regression-badge--warn">
                                            缺格
                                          </span>
                                          {cell?.note ? (
                                            <p className="regression-cell-note">
                                              备注：{String(cell.note)}
                                            </p>
                                          ) : null}
                                        </div>
                                      </td>
                                    )
                                  }
                                  const checks = arr(cell.observation?.checks)
                                  return (
                                    <td
                                      key={String(col?.key)}
                                      className="regression-matrix-td"
                                    >
                                      <div className="regression-matrix-observed">
                                        <strong>
                                          {cell.label || '未命名 Run'}
                                        </strong>
                                        {cell.runId ? (
                                          <div className="regression-cell-line">
                                            <span>runId</span>
                                            <code>{String(cell.runId)}</code>
                                          </div>
                                        ) : null}
                                        <div className="regression-cell-line">
                                          <span>inputDigest</span>
                                          <code>
                                            {cell.inputDigest === null ||
                                            cell.inputDigest === undefined ||
                                            cell.inputDigest === ''
                                              ? '未记录'
                                              : String(cell.inputDigest)}
                                          </code>
                                        </div>
                                        {cell.observation?.taskTitle ? (
                                          <div className="regression-cell-line">
                                            <span>任务</span>
                                            <span>
                                              {String(
                                                cell.observation.taskTitle,
                                              )}
                                            </span>
                                          </div>
                                        ) : null}
                                        {cell.observation?.evaluationId ? (
                                          <div className="regression-cell-line">
                                            <span>evaluationId</span>
                                            <code>
                                              {String(
                                                cell.observation.evaluationId,
                                              )}
                                            </code>
                                          </div>
                                        ) : null}
                                        <div className="regression-cell-checks">
                                          <span className="regression-field-tag">
                                            判定列表 observation.checks
                                          </span>
                                          {checks.length ? (
                                            <ul>
                                              {checks.map(
                                                (finding: any, fi: number) => {
                                                  const effective =
                                                    finding?.effectiveVerdict ??
                                                    finding?.verdict
                                                  return (
                                                    <li
                                                      key={`${finding?.key ?? 'finding'}-${fi}`}
                                                    >
                                                      <code>
                                                        {finding?.key ?? '—'}
                                                      </code>{' '}
                                                      <VerdictBadge
                                                        value={effective}
                                                      />
                                                      {finding?.verdict &&
                                                      finding.verdict !==
                                                        effective ? (
                                                        <span className="regression-verdict-raw">
                                                          verdict{' '}
                                                          <code>
                                                            {String(
                                                              finding.verdict,
                                                            )}
                                                          </code>
                                                        </span>
                                                      ) : null}
                                                      {finding?.reason ? (
                                                        <span className="regression-cell-reason">
                                                          {String(
                                                            finding.reason,
                                                          )}
                                                        </span>
                                                      ) : null}
                                                    </li>
                                                  )
                                                },
                                              )}
                                            </ul>
                                          ) : (
                                            <span className="regression-hint-inline">
                                              无检查项
                                            </span>
                                          )}
                                        </div>
                                        {cell.note ? (
                                          <p className="regression-cell-note">
                                            备注：{String(cell.note)}
                                          </p>
                                        ) : null}
                                      </div>
                                    </td>
                                  )
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="regression-matrix-notes">
                        <div className="regression-matrix-note-block">
                          <h5>
                            缺格（missing）
                            <span className="regression-count">
                              {arr(detailMatrix.missing).length}
                            </span>
                          </h5>
                          {arr(detailMatrix.missing).length ? (
                            <ul className="regression-missing-list">
                              {arr(detailMatrix.missing).map(
                                (item: any, index: number) => (
                                  <li
                                    key={`${item?.row ?? 'row'}-${item?.col ?? 'col'}-${index}`}
                                  >
                                    <span className="regression-badge regression-badge--warn">
                                      缺格
                                    </span>{' '}
                                    {item?.rowLabel ?? item?.row ?? '—'} ×{' '}
                                    {item?.colLabel ?? item?.col ?? '—'}
                                  </li>
                                ),
                              )}
                            </ul>
                          ) : (
                            <p className="regression-hint">
                              无缺格，所有行×列组合都有观测。
                            </p>
                          )}
                        </div>
                        <div className="regression-matrix-note-block">
                          <h5>不能得出的结论（cannotConclude）</h5>
                          {arr(detailMatrix.cannotConclude).length ? (
                            <ul className="regression-cannot-list">
                              {arr(detailMatrix.cannotConclude).map(
                                (text: any, index: number) => (
                                  <li key={index}>{String(text)}</li>
                                ),
                              )}
                            </ul>
                          ) : (
                            <p className="regression-hint">
                              {arr(detailMatrix.missing).length
                                ? '服务端未列出受缺格限制的直接比较；但缺格不是通过、失败或缺证。'
                                : '无（没有因缺格而无法列出的比较结论）。'}
                            </p>
                          )}
                          {arr(detailMatrix.missing).length ? (
                            <p className="regression-hint">
                              缺格不提供判定，不得从缺格推断“通过”“失败”或“缺证”。
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  )
}

export default RegressionPanel
