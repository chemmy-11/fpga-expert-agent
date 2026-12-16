import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import {
  id as idSchema,
  recipe as recipeSchema,
  regressionAllowed,
  type regressionCandidate,
  type regressionCreate,
  type regressionMatrix,
  type regressionRerun,
} from '../../../packages/contracts/src/index.ts'
import type { tasks as tasksService } from './tasks.ts'
import { WorkspaceError } from './workspace.ts'
import { now } from './mock.ts'
import { ragEvaluations, type RagDependencies } from './rag.ts'

type AllowedKey = z.infer<typeof regressionAllowed>
type CreateInput = z.infer<typeof regressionCreate>
type CandidateInput = z.infer<typeof regressionCandidate>
type RerunInput = z.infer<typeof regressionRerun>
type MatrixInput = z.infer<typeof regressionMatrix>
type Verdict = 'pass' | 'fail' | 'insufficient' | 'pending_manual'

export type RegressDependencies = RagDependencies & {
  tasks?: Pick<ReturnType<typeof tasksService>, 'add' | 'plan' | 'start'>
}

type Condition = {
  key: AllowedKey
  label: string
  value: string
  display: string
}
type EvidenceArtifact = {
  id: string
  kind: string
  sha: string
  locator?: string
}
type FindingView = {
  key: string
  rule: string
  verdict: Verdict
  effectiveVerdict: string
  decision: string | null
  reason: string
  detail: unknown
  artifacts: EvidenceArtifact[]
}
type BaselineStored = {
  runId: string
  taskId: string | null
  taskTitle: string
  revision: number | null
  kind: string
  state: string
  accepted: boolean
  evaluationId: string
  review: string
  createdAt: string
  conditions: Condition[]
  findings: FindingView[]
  artifacts: { id: string; kind: string; sha: string }[]
  goal: string
  recipe: string
  projectId: string
}
type RunRow = {
  id: string
  session_id: string
  task_id: string | null
  revision: number | null
  state: string
  ended_at: string | null
  binding_json: string
  budget_json: string | null
  started_at: string
  project_id: string
  task_title: string | null
  task_goal: string | null
  task_spec_json: string | null
}
type RegressionRow = {
  id: string
  project_id: string
  title: string
  baseline_run_id: string
  baseline_json: string
  allowed_json: string
  checks_json: string
  created_at: string
  updated_at: string
}
type CandidateRow = {
  regression_id: string
  run_id: string
  label: string
  source: 'selected' | 'rerun'
  added_at: string
}
type EvaluationRow = {
  id: string
  run_id: string
  review_sha: string
  created_at: string
}
type Axis = { key: string; label: string }
type MatrixCellInput = {
  row: string
  col: string
  runId?: string
  note?: string
}
type MatrixDefinition = {
  rowLabel: string
  colLabel: string
  rows: Axis[]
  cols: Axis[]
  cells: MatrixCellInput[]
}

const conditionLabels: Record<AllowedKey, string> = {
  input: '输入摘要',
  tool: '工具/配方哈希',
  recipe: '实现策略/配方类型',
  criteria: '检查项集合',
  rules: '规则版本',
  skills: '技能锁摘要',
  board: '板卡条件',
  budget: '执行预算',
}

const emptyCounts = () => ({
  newFailure: 0,
  existingFailure: 0,
  recovered: 0,
  unchanged: 0,
  missingEvidence: 0,
})

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map((item) => {
      const normalized = canonicalValue(item)
      return normalized === undefined ? null : normalized
    })
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const output: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      if (source[key] === undefined) continue
      output[key] = canonicalValue(source[key])
    }
    return output
  }
  return value
}
function valueText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  const normalized = canonicalValue(value)
  return normalized === undefined ? '' : JSON.stringify(normalized)
}
function parseObject(
  raw: string | null | undefined,
  message: string,
): Record<string, any> {
  if (!raw) return {}
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : {}
  } catch {
    throw new WorkspaceError(message, 409)
  }
}
function displayValue(value: string) {
  if (!value) return '未记录'
  if (value.length <= 44) return value
  return value.slice(0, 18) + '…' + value.slice(-10)
}
const coord = (row: string, col: string) => row + '\u0000' + col

export function regress(
  db: Database.Database,
  _dir: string,
  deps: RegressDependencies = {},
) {
  const rag = ragEvaluations(db, deps)
  const one = (sql: string, ...args: any[]) =>
    db.prepare(sql).get(...args) as any
  const all = (sql: string, ...args: any[]) =>
    db.prepare(sql).all(...args) as any[]

  function runRow(runId: string) {
    return one(
      `SELECT r.*,s.project_id AS project_id,t.title AS task_title,
        tr.goal AS task_goal,tr.spec_json AS task_spec_json
       FROM runs r
       JOIN sessions s ON s.id=r.session_id
       LEFT JOIN tasks t ON t.id=r.task_id
       LEFT JOIN task_revisions tr ON tr.task_id=r.task_id AND tr.revision=r.revision
       WHERE r.id=?`,
      runId,
    ) as RunRow | undefined
  }
  function latestEvaluation(runId: string) {
    return one(
      'SELECT * FROM evaluations WHERE run_id=? ORDER BY rowid DESC LIMIT 1',
      runId,
    ) as EvaluationRow | undefined
  }
  function accepted(runId: string) {
    return !!one('SELECT 1 FROM acceptances WHERE run_id=?', runId)
  }
  function runArtifacts(runId: string) {
    return all(
      'SELECT id,kind,sha FROM artifacts WHERE run_id=? ORDER BY rowid',
      runId,
    ).map((item) => ({
      id: String(item.id),
      kind: String(item.kind),
      sha: String(item.sha),
    }))
  }
  function evaluationFindings(evaluationId: string): FindingView[] {
    const rows = all(
      `SELECT f.key,f.rule,f.verdict,f.reason_code,f.detail_json,
        (SELECT d.decision FROM manual_decisions d
          WHERE d.evaluation_id=f.evaluation_id AND d.key=f.key
          ORDER BY d.rowid DESC LIMIT 1) AS decision
       FROM findings f WHERE f.evaluation_id=? ORDER BY f.key`,
      evaluationId,
    )
    const refs = all(
      `SELECT x.key,x.locator,a.id,a.kind,a.sha
       FROM finding_refs x JOIN artifacts a ON a.id=x.artifact_id
       WHERE x.evaluation_id=? ORDER BY x.key,x.rowid`,
      evaluationId,
    )
    const byKey = new Map<string, EvidenceArtifact[]>()
    for (const ref of refs) {
      const artifacts = byKey.get(ref.key) ?? []
      if (!byKey.has(ref.key)) byKey.set(ref.key, artifacts)
      if (artifacts.some((artifact) => artifact.id === ref.id)) continue
      const artifact: EvidenceArtifact = {
        id: String(ref.id),
        kind: String(ref.kind),
        sha: String(ref.sha),
      }
      if (typeof ref.locator === 'string' && ref.locator)
        artifact.locator = ref.locator
      artifacts.push(artifact)
    }
    return rows.map((row) => {
      let detail: unknown = row.detail_json
      try {
        detail = JSON.parse(row.detail_json)
      } catch {
        // Keep the stored text if an old row is not valid JSON.
      }
      const verdict = row.verdict as Verdict
      const decision = row.decision ?? null
      return {
        key: String(row.key),
        rule: String(row.rule),
        verdict,
        effectiveVerdict:
          verdict === 'pending_manual' && decision ? String(decision) : verdict,
        decision,
        reason: String(row.reason_code),
        detail,
        artifacts: byKey.get(row.key) ?? [],
      }
    })
  }
  function conditionsFor(run: RunRow): Condition[] {
    const binding = parseObject(run.binding_json, 'Run binding 已损坏')
    const spec = parseObject(run.task_spec_json, '任务 revision 已损坏')
    const criteria = Array.isArray(spec.criteria)
      ? [...spec.criteria].map(String).sort().join(',')
      : ''
    const ruleRows =
      run.task_id !== null && run.revision !== null
        ? (all(
            'SELECT key,rule,required FROM criteria WHERE task_id=? AND revision=?',
            run.task_id,
            run.revision,
          ) as { key: string; rule: string; required: number }[])
        : []
    const rules = ruleRows
      .map((row) => `${row.key}:${row.rule}:${row.required}`)
      .sort()
      .join(',')
    const budget =
      binding.budget !== undefined && binding.budget !== null
        ? binding.budget
        : spec.budget
    const boardName = valueText(binding.board).trim()
    const boardPart = valueText(binding.part).trim()
    const board =
      (boardName || boardPart ? boardName || '不适用' : '不适用') +
      (boardPart ? ' · 器件 ' + boardPart : '')
    const values: Record<AllowedKey, string> = {
      input: valueText(binding.input),
      tool: valueText(binding.recipeHash),
      recipe: valueText(binding.kind ?? spec.recipe),
      criteria,
      rules,
      skills: valueText(binding.skills),
      board,
      budget: valueText(budget),
    }
    return regressionAllowed.options.map((key) => ({
      key,
      label: conditionLabels[key],
      value: values[key],
      display: displayValue(values[key]),
    }))
  }
  function inputDigestFor(run: RunRow) {
    const binding = parseObject(run.binding_json, 'Run binding 已损坏')
    if (binding.input !== undefined && binding.input !== null) {
      const value = valueText(binding.input)
      if (value) return value
    }
    const snapshot = one(
      'SELECT input_digest FROM snapshots WHERE run_id=? ORDER BY rowid DESC LIMIT 1',
      run.id,
    )
    return snapshot?.input_digest ? String(snapshot.input_digest) : undefined
  }

  function regressionRow(id: string) {
    return one('SELECT * FROM regressions WHERE id=?', id) as
      RegressionRow | undefined
  }
  function requireRegression(id: string) {
    if (typeof id !== 'string') throw new WorkspaceError('回归不存在', 404)
    const row = regressionRow(id)
    if (!row) throw new WorkspaceError('回归不存在', 404)
    return row
  }
  function parseSnapshot(row: RegressionRow) {
    try {
      const value = JSON.parse(row.baseline_json)
      if (!value || typeof value !== 'object' || !Array.isArray(value.findings))
        throw Error()
      return value as BaselineStored
    } catch {
      throw new WorkspaceError('回归基线快照已损坏', 409)
    }
  }
  function summary(row: RegressionRow) {
    const baseline = parseSnapshot(row)
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      baselineRunId: row.baseline_run_id,
      baselineKind: baseline.kind,
      baselineLabel:
        baseline.taskTitle?.trim() || baseline.kind || row.baseline_run_id,
      candidateCount: Number(
        one(
          'SELECT count(*) AS n FROM regression_candidates WHERE regression_id=?',
          row.id,
        ).n,
      ),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }
  function list(projectId: unknown) {
    if (typeof projectId !== 'string' || !idSchema.safeParse(projectId).success)
      throw new WorkspaceError('缺少或无效的 project 参数', 400)
    return (
      all(
        'SELECT * FROM regressions WHERE project_id=? ORDER BY created_at DESC,rowid DESC',
        projectId,
      ) as RegressionRow[]
    ).map(summary)
  }

  function normalizeAllowed(input: unknown): AllowedKey[] {
    if (!Array.isArray(input))
      throw new WorkspaceError('allowed 必须是变量键数组', 400)
    const allowed: AllowedKey[] = []
    for (const raw of input) {
      const parsed = regressionAllowed.safeParse(raw)
      if (!parsed.success)
        throw new WorkspaceError(
          'allowed 包含不支持的变量键: ' + String(raw),
          400,
        )
      if (!allowed.includes(parsed.data)) allowed.push(parsed.data)
    }
    if (allowed.length > 8)
      throw new WorkspaceError('allowed 最多允许 8 个变量键', 400)
    return allowed
  }
  function normalizeChecks(input: unknown, available: string[]): string[] {
    if (input === undefined) {
      if (!available.length)
        throw new WorkspaceError('基线没有可比较的检查项', 400)
      return [...available]
    }
    if (!Array.isArray(input) || !input.length)
      throw new WorkspaceError('checks 至少包含一个检查项', 400)
    const checks: string[] = []
    const unknown: string[] = []
    for (const raw of input) {
      if (typeof raw !== 'string')
        throw new WorkspaceError('checks 必须由检查项 key 组成', 400)
      const key = raw.trim()
      if (!key) throw new WorkspaceError('checks 不能包含空检查项', 400)
      if (!available.includes(key)) unknown.push(key)
      else if (!checks.includes(key)) checks.push(key)
    }
    if (unknown.length)
      throw new WorkspaceError(
        '检查项不存在于基线 findings: ' + unknown.join(', '),
        400,
      )
    return checks
  }
  function normalizeLabel(input: unknown): string | undefined {
    if (input === undefined) return undefined
    if (typeof input !== 'string')
      throw new WorkspaceError('label 必须是文本', 400)
    const label = input.trim()
    if (!label || label.length > 120)
      throw new WorkspaceError('label 长度须为 1 至 120 字', 400)
    return label
  }
  function defaultCandidateLabel(run: RunRow) {
    const title = run.task_title?.trim()
    if (!title) return `Run r${run.revision ?? '-'} · ${run.id.slice(0, 8)}`
    const meta = ` · r${run.revision ?? '?'} · ${run.id.slice(0, 8)}`
    const head =
      title.length + meta.length <= 120
        ? title
        : title.slice(0, Math.max(0, 120 - meta.length))
    return head + meta
  }

  function create(projectId: string, input: Omit<CreateInput, 'projectId'>) {
    if (!one('SELECT 1 FROM projects WHERE id=?', projectId))
      throw new WorkspaceError('项目不存在', 404)
    const title = typeof input?.title === 'string' ? input.title.trim() : ''
    if (!title || title.length > 120)
      throw new WorkspaceError('回归标题长度须为 1 至 120 字', 400)
    const allowed = normalizeAllowed(input?.allowed)
    const baselineRunId = input?.baselineRunId
    if (typeof baselineRunId !== 'string')
      throw new WorkspaceError('基线 Run 不存在', 404)
    const run = runRow(baselineRunId)
    if (!run) throw new WorkspaceError('基线 Run 不存在', 404)
    if (run.project_id !== projectId)
      throw new WorkspaceError('基线 Run 不属于该项目', 409)
    if (!run.ended_at) throw new WorkspaceError('基线 Run 尚未结束', 409)
    const evaluation = latestEvaluation(run.id)
    if (!evaluation)
      throw new WorkspaceError('基线 Run 尚未完成 evaluation', 409)
    const findings = evaluationFindings(evaluation.id)
    const checks = normalizeChecks(
      input?.checks,
      findings.map((finding) => finding.key),
    )
    const spec = parseObject(run.task_spec_json, '任务 revision 已损坏')
    const binding = parseObject(run.binding_json, 'Run binding 已损坏')
    const recipe =
      typeof spec.recipe === 'string'
        ? spec.recipe
        : typeof binding.kind === 'string'
          ? binding.kind
          : ''
    const snapshot: BaselineStored = {
      runId: run.id,
      taskId: run.task_id,
      taskTitle: run.task_title ?? '',
      revision: run.revision,
      kind: recipe,
      state: run.state,
      accepted: accepted(run.id),
      evaluationId: evaluation.id,
      review: evaluation.review_sha,
      createdAt: run.started_at,
      conditions: conditionsFor(run),
      findings,
      artifacts: runArtifacts(run.id),
      goal: typeof spec.goal === 'string' ? spec.goal : '',
      recipe,
      projectId: run.project_id,
    }
    const id = randomUUID(),
      at = now()
    db.prepare(
      `INSERT INTO regressions(id,project_id,title,baseline_run_id,baseline_json,allowed_json,checks_json,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      projectId,
      title,
      run.id,
      JSON.stringify(snapshot),
      JSON.stringify(allowed),
      JSON.stringify(checks),
      at,
      at,
    )
    return { id }
  }

  function sideOf(finding: FindingView | undefined) {
    if (!finding)
      return {
        verdict: null,
        effectiveVerdict: null,
        reason: null,
        rule: null,
        decision: null,
        detail: null,
        artifacts: [] as EvidenceArtifact[],
      }
    return {
      verdict: finding.verdict,
      effectiveVerdict: finding.effectiveVerdict,
      reason: finding.reason,
      rule: finding.rule,
      decision: finding.decision,
      detail: finding.detail,
      artifacts: finding.artifacts.map((artifact) => ({ ...artifact })),
    }
  }
  function classify(baseline: string | null, candidate: string | null) {
    if (
      baseline === null ||
      candidate === null ||
      baseline === 'insufficient' ||
      candidate === 'insufficient' ||
      baseline === 'pending_manual' ||
      candidate === 'pending_manual'
    )
      return 'missing_evidence' as const
    if (baseline === 'pass' && candidate === 'pass') return 'unchanged' as const
    if (baseline === 'fail' && candidate === 'fail')
      return 'existing_failure' as const
    if (baseline === 'fail' && candidate === 'pass') return 'recovered' as const
    if (baseline === 'pass' && candidate === 'fail')
      return 'new_failure' as const
    return 'missing_evidence' as const
  }
  function comparison(
    baseline: BaselineStored,
    run: RunRow,
    evaluation: EvaluationRow | undefined,
    allowed: AllowedKey[],
    checks: string[],
  ) {
    if (!run.ended_at || !evaluation)
      return {
        status: 'pending' as const,
        outcome: 'pending' as const,
        reasons: [],
        allowedChanges: [],
        counts: emptyCounts(),
        checks: [],
      }
    const candidateConditions = conditionsFor(run)
    const candidateByKey = new Map(
      candidateConditions.map((condition) => [condition.key, condition]),
    )
    const allowedSet = new Set(allowed)
    const changes = baseline.conditions
      .map((condition) => {
        const candidate = candidateByKey.get(condition.key)
        if (!candidate || candidate.value === condition.value) return null
        return {
          key: condition.key,
          label: condition.label,
          baseline: condition.value,
          candidate: candidate.value,
        }
      })
      .filter((change): change is NonNullable<typeof change> => !!change)
    const reasons = changes.filter((change) => !allowedSet.has(change.key))
    const allowedChanges = changes.filter((change) =>
      allowedSet.has(change.key),
    )
    const candidateFindings = evaluationFindings(evaluation.id)
    const baselineByKey = new Map(
      baseline.findings.map((finding) => [finding.key, finding]),
    )
    const candidateByFindingKey = new Map(
      candidateFindings.map((finding) => [finding.key, finding]),
    )
    const counts = emptyCounts()
    const results = checks.map((key) => {
      const before = baselineByKey.get(key)
      const after = candidateByFindingKey.get(key)
      const status = classify(
        before?.effectiveVerdict ?? null,
        after?.effectiveVerdict ?? null,
      )
      if (status === 'new_failure') counts.newFailure++
      else if (status === 'existing_failure') counts.existingFailure++
      else if (status === 'recovered') counts.recovered++
      else if (status === 'unchanged') counts.unchanged++
      else counts.missingEvidence++
      return {
        key,
        status,
        baseline: sideOf(before),
        candidate: sideOf(after),
      }
    })
    let outcome: string
    if (reasons.length) outcome = 'incomparable'
    else if (counts.newFailure) outcome = 'new_failure'
    else if (counts.missingEvidence) outcome = 'missing_evidence'
    else if (counts.existingFailure) outcome = 'existing_failure'
    else if (counts.recovered) outcome = 'recovered'
    else outcome = 'unchanged'
    return {
      status: reasons.length
        ? ('incomparable' as const)
        : ('comparable' as const),
      outcome,
      reasons,
      allowedChanges,
      counts,
      checks: results,
    }
  }
  function candidateView(
    candidate: CandidateRow,
    baseline: BaselineStored,
    allowed: AllowedKey[],
    selectedChecks: string[],
  ) {
    const run = runRow(candidate.run_id)
    if (!run) throw new WorkspaceError('候选 Run 已不存在', 409)
    const binding = parseObject(run.binding_json, 'Run binding 已损坏')
    const spec = parseObject(run.task_spec_json, '任务 revision 已损坏')
    const evaluation = latestEvaluation(run.id)
    const inputDigest = inputDigestFor(run)
    return {
      runId: run.id,
      label: candidate.label,
      source: candidate.source,
      addedAt: candidate.added_at,
      taskId: run.task_id,
      taskTitle: run.task_title ?? '',
      revision: run.revision,
      kind:
        typeof binding.kind === 'string'
          ? binding.kind
          : typeof spec.recipe === 'string'
            ? spec.recipe
            : '',
      state: run.state,
      accepted: accepted(run.id),
      evaluationId: evaluation?.id ?? null,
      ...(inputDigest === undefined ? {} : { inputDigest }),
      comparison: comparison(
        baseline,
        run,
        evaluation,
        allowed,
        selectedChecks,
      ),
    }
  }
  function detail(id: string) {
    const row = requireRegression(id)
    const baseline = parseSnapshot(row)
    let allowed: AllowedKey[]
    let checks: string[]
    try {
      allowed = normalizeAllowed(JSON.parse(row.allowed_json))
      const parsedChecks = JSON.parse(row.checks_json)
      if (
        !Array.isArray(parsedChecks) ||
        parsedChecks.some((key) => typeof key !== 'string')
      )
        throw Error()
      checks = parsedChecks
    } catch {
      throw new WorkspaceError('回归记录已损坏', 409)
    }
    const candidates = (
      all(
        'SELECT * FROM regression_candidates WHERE regression_id=? ORDER BY added_at,rowid',
        row.id,
      ) as CandidateRow[]
    ).map((candidate) => candidateView(candidate, baseline, allowed, checks))
    const matrixRow = one(
      'SELECT * FROM regression_matrices WHERE regression_id=?',
      row.id,
    )
    let matrix: ReturnType<typeof buildMatrix> | null = null
    if (matrixRow) {
      try {
        matrix = buildMatrix(
          JSON.parse(matrixRow.definition_json) as MatrixDefinition,
          row.project_id,
        )
      } catch {
        throw new WorkspaceError('对照矩阵记录已损坏', 409)
      }
    }
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      baselineRunId: row.baseline_run_id,
      allowed,
      checks,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      baseline: {
        runId: baseline.runId,
        taskId: baseline.taskId,
        taskTitle: baseline.taskTitle,
        revision: baseline.revision,
        kind: baseline.kind,
        state: baseline.state,
        accepted: baseline.accepted,
        evaluationId: baseline.evaluationId,
        review: baseline.review,
        createdAt: baseline.createdAt,
        conditions: baseline.conditions,
        findings: baseline.findings,
        artifacts: baseline.artifacts,
      },
      candidates,
      matrix,
    }
  }

  function addCandidate(id: string, input: CandidateInput) {
    return db
      .transaction(() => {
        const regression = requireRegression(id)
        const requestedLabel = normalizeLabel(input?.label)
        const runId = input?.runId
        if (typeof runId !== 'string')
          throw new WorkspaceError('候选 Run 不存在', 404)
        if (runId === regression.baseline_run_id)
          throw new WorkspaceError('基线 Run 不能作为候选', 409)
        if (
          one(
            'SELECT 1 FROM regression_candidates WHERE regression_id=? AND run_id=?',
            regression.id,
            runId,
          )
        )
          throw new WorkspaceError('该 Run 已加入候选', 409)
        const run = runRow(runId)
        if (!run) throw new WorkspaceError('候选 Run 不存在', 404)
        if (run.project_id !== regression.project_id)
          throw new WorkspaceError('候选 Run 不属于该项目', 409)
        if (!run.ended_at) throw new WorkspaceError('候选 Run 尚未结束', 409)
        if (!latestEvaluation(run.id))
          throw new WorkspaceError('候选 Run 尚未完成 evaluation', 409)
        const label = requestedLabel ?? defaultCandidateLabel(run)
        const at = now()
        db.prepare(
          `INSERT INTO regression_candidates(regression_id,run_id,label,source,added_at)
           VALUES(?,?,?,'selected',?)`,
        ).run(regression.id, run.id, label, at)
        db.prepare('UPDATE regressions SET updated_at=? WHERE id=?').run(
          at,
          regression.id,
        )
        return { runId: run.id, label }
      })
      .immediate()
  }

  function rerun(id: string, input: RerunInput = {}) {
    const regression = requireRegression(id)
    const requestedLabel = normalizeLabel(input?.label)
    if (!deps.tasks)
      throw new WorkspaceError('当前未连接任务服务，无法复跑', 503)
    const baseline = parseSnapshot(regression)
    const original = runRow(regression.baseline_run_id)
    if (!original || original.project_id !== regression.project_id)
      throw new WorkspaceError('基线 Run 不属于该项目', 409)
    if (baseline.projectId && baseline.projectId !== regression.project_id)
      throw new WorkspaceError('基线 Run 不属于该项目', 409)
    const goal = typeof baseline.goal === 'string' ? baseline.goal.trim() : ''
    const baseTitle =
      typeof baseline.taskTitle === 'string' ? baseline.taskTitle.trim() : ''
    const parsedRecipe = recipeSchema.safeParse(baseline.recipe)
    if (!goal || !baseTitle || !parsedRecipe.success)
      throw new WorkspaceError('基线快照缺少可复跑的 recipe/goal/title', 409)
    const suffix = ' · 复跑'
    const title =
      (baseTitle.length + suffix.length <= 120
        ? baseTitle
        : baseTitle.slice(0, 120 - suffix.length)) + suffix
    const { id: taskId } = deps.tasks.add({
      projectId: regression.project_id,
      title,
      goal,
      recipe: parsedRecipe.data,
    })
    const planned = deps.tasks.plan(taskId)
    const started = deps.tasks.start(taskId, planned.digest)
    const run = runRow(started.id)
    if (!run || run.project_id !== regression.project_id)
      throw new WorkspaceError('复跑 Run 不属于该回归工程', 409)
    const label = requestedLabel ?? defaultCandidateLabel(run)
    const at = now()
    db.transaction(() => {
      db.prepare(
        `INSERT INTO regression_candidates(regression_id,run_id,label,source,added_at)
         VALUES(?,?,?,'rerun',?)`,
      ).run(regression.id, run.id, label, at)
      db.prepare('UPDATE regressions SET updated_at=? WHERE id=?').run(
        at,
        regression.id,
      )
    }).immediate()
    return { runId: run.id, taskId, label }
  }

  function normalizeAxis(kind: 'rows' | 'cols', value: unknown): Axis[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 8)
      throw new WorkspaceError(kind + ' 必须包含 1 至 8 项', 400)
    const axes: Axis[] = []
    for (const raw of value) {
      if (!raw || typeof raw !== 'object')
        throw new WorkspaceError(kind + ' 项格式错误', 400)
      const item = raw as { key?: unknown; label?: unknown }
      if (typeof item.key !== 'string' || !idSchema.safeParse(item.key).success)
        throw new WorkspaceError(kind + ' 的 key 格式错误', 400)
      if (typeof item.label !== 'string')
        throw new WorkspaceError(kind + ' 的 label 必须是文本', 400)
      const label = item.label.trim()
      if (!label || label.length > 120)
        throw new WorkspaceError(kind + ' 的 label 长度须为 1 至 120 字', 400)
      if (axes.some((axis) => axis.key === item.key))
        throw new WorkspaceError(kind + ' 的 key 不能重复: ' + item.key, 400)
      axes.push({ key: item.key, label })
    }
    return axes
  }
  function normalizeMatrix(
    input: MatrixInput,
    regression: RegressionRow,
  ): MatrixDefinition {
    if (!input || typeof input !== 'object')
      throw new WorkspaceError('矩阵定义格式错误', 400)
    const rowLabel =
      typeof input.rowLabel === 'string' ? input.rowLabel.trim() : ''
    const colLabel =
      typeof input.colLabel === 'string' ? input.colLabel.trim() : ''
    if (
      !rowLabel ||
      rowLabel.length > 120 ||
      !colLabel ||
      colLabel.length > 120
    )
      throw new WorkspaceError('矩阵行、列维度名称长度须为 1 至 120 字', 400)
    const rows = normalizeAxis('rows', input.rows)
    const cols = normalizeAxis('cols', input.cols)
    if (
      !Array.isArray(input.cells) ||
      input.cells.length > rows.length * cols.length
    )
      throw new WorkspaceError('矩阵 cells 格式错误或超过行列组合数', 400)
    const rowByKey = new Map(rows.map((row) => [row.key, row]))
    const colByKey = new Map(cols.map((col) => [col.key, col]))
    const seen = new Set<string>()
    const cells: MatrixCellInput[] = []
    for (const raw of input.cells) {
      if (!raw || typeof raw !== 'object')
        throw new WorkspaceError('矩阵格格式错误', 400)
      const row = rowByKey.get(raw.row)
      const col = colByKey.get(raw.col)
      if (!row)
        throw new WorkspaceError(
          '矩阵格引用了不存在的行: ' + String(raw.row),
          400,
        )
      if (!col)
        throw new WorkspaceError(
          '矩阵格引用了不存在的列: ' + String(raw.col),
          400,
        )
      const key = coord(row.key, col.key)
      if (seen.has(key))
        throw new WorkspaceError(
          '矩阵格重复: ' + row.key + ' × ' + col.key,
          400,
        )
      seen.add(key)
      if (raw.runId !== undefined) {
        if (
          typeof raw.runId !== 'string' ||
          !idSchema.safeParse(raw.runId).success
        )
          throw new WorkspaceError('矩阵格的 runId 格式错误', 400)
        const run = runRow(raw.runId)
        if (!run)
          throw new WorkspaceError(
            `矩阵格「${row.label} × ${col.label}」的 Run 不存在`,
            404,
          )
        if (run.project_id !== regression.project_id)
          throw new WorkspaceError(
            `矩阵格「${row.label} × ${col.label}」的 Run 不属于该项目`,
            409,
          )
        if (!run.ended_at)
          throw new WorkspaceError(
            `矩阵格「${row.label} × ${col.label}」的 Run 尚未结束`,
            409,
          )
        if (!latestEvaluation(run.id))
          throw new WorkspaceError(
            `矩阵格「${row.label} × ${col.label}」的 Run 尚未完成 evaluation`,
            409,
          )
      }
      let note: string | undefined
      if (raw.note !== undefined) {
        if (typeof raw.note !== 'string' || raw.note.length > 2000)
          throw new WorkspaceError('矩阵格 note 格式错误', 400)
        note = raw.note.trim()
      }
      cells.push({
        row: row.key,
        col: col.key,
        ...(raw.runId === undefined ? {} : { runId: raw.runId }),
        ...(note === undefined ? {} : { note }),
      })
    }
    return { rowLabel, colLabel, rows, cols, cells }
  }
  function buildMatrix(definition: MatrixDefinition, projectId: string) {
    const cells: any[] = []
    const missing: {
      row: string
      col: string
      rowLabel: string
      colLabel: string
    }[] = []
    const observed = new Set<string>()
    const locations = new Map(
      definition.cells.map((cell) => [coord(cell.row, cell.col), cell]),
    )
    for (const row of definition.rows) {
      for (const col of definition.cols) {
        const key = coord(row.key, col.key)
        const location = locations.get(key)
        const run = location?.runId ? runRow(location.runId) : undefined
        const evaluation = run ? latestEvaluation(run.id) : undefined
        if (
          !location?.runId ||
          !run ||
          run.project_id !== projectId ||
          !run.ended_at ||
          !evaluation
        ) {
          const cell: Record<string, unknown> = {
            row: row.key,
            col: col.key,
            rowLabel: row.label,
            colLabel: col.label,
            missing: true,
          }
          if (location?.note !== undefined) cell.note = location.note
          cells.push(cell)
          missing.push({
            row: row.key,
            col: col.key,
            rowLabel: row.label,
            colLabel: col.label,
          })
          continue
        }
        observed.add(key)
        const inputDigest = inputDigestFor(run)
        const title = run.task_title?.trim()
        const cell: Record<string, unknown> = {
          row: row.key,
          col: col.key,
          rowLabel: row.label,
          colLabel: col.label,
          runId: run.id,
          label: title || `Run r${run.revision ?? '-'} · ${run.id.slice(0, 8)}`,
          ...(inputDigest === undefined ? {} : { inputDigest }),
          ...(location.note === undefined ? {} : { note: location.note }),
          missing: false,
          observation: {
            evaluationId: evaluation.id,
            ...(title ? { taskTitle: title } : {}),
            checks: evaluationFindings(evaluation.id).map((finding) => ({
              key: finding.key,
              verdict: finding.verdict,
              effectiveVerdict: finding.effectiveVerdict,
              reason: finding.reason,
            })),
          },
        }
        cells.push(cell)
      }
    }
    const cannotConclude: string[] = []
    const addConclusion = (text: string) => {
      if (!cannotConclude.includes(text)) cannotConclude.push(text)
    }
    for (const cell of cells) {
      if (!cell.missing) continue
      for (const col of definition.cols) {
        if (col.key === cell.col) continue
        if (!observed.has(coord(cell.row, col.key))) continue
        addConclusion(
          `不能比较「${cell.rowLabel}」下「${col.label}」与「${cell.colLabel}」的差异：缺少「${cell.rowLabel} × ${cell.colLabel}」观测`,
        )
      }
      for (const row of definition.rows) {
        if (row.key === cell.row) continue
        if (!observed.has(coord(row.key, cell.col))) continue
        addConclusion(
          `不能比较「${cell.colLabel}」下「${row.label}」与「${cell.rowLabel}」的差异：缺少「${cell.rowLabel} × ${cell.colLabel}」观测`,
        )
      }
    }
    return {
      rowLabel: definition.rowLabel,
      colLabel: definition.colLabel,
      rows: definition.rows,
      cols: definition.cols,
      cells,
      missing,
      cannotConclude,
    }
  }
  function saveMatrix(id: string, input: MatrixInput) {
    const regression = requireRegression(id)
    const definition = normalizeMatrix(input, regression)
    const at = now()
    db.transaction(() => {
      db.prepare(
        `INSERT INTO regression_matrices(regression_id,definition_json,updated_at)
         VALUES(?,?,?)
         ON CONFLICT(regression_id) DO UPDATE SET
           definition_json=excluded.definition_json,updated_at=excluded.updated_at`,
      ).run(regression.id, JSON.stringify(definition), at)
      db.prepare('UPDATE regressions SET updated_at=? WHERE id=?').run(
        at,
        regression.id,
      )
    }).immediate()
    return buildMatrix(definition, regression.project_id)
  }

  return {
    list,
    create,
    detail,
    addCandidate,
    rerun,
    saveMatrix,
    rag,
    listRag: rag.list,
    evaluateRag: rag.evaluate,
  }
}
