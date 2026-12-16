import { test, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase, info } from '../../packages/db/src/index.ts'
import { app } from '../../apps/server/src/app.ts'
import {
  seed,
  create as createSession,
  now,
} from '../../apps/server/src/mock.ts'
import { workspace, WorkspaceError } from '../../apps/server/src/workspace.ts'
import { tasks } from '../../apps/server/src/tasks.ts'
import { regress } from '../../apps/server/src/regress.ts'
import { ragEvaluations } from '../../apps/server/src/rag.ts'
import { amdTerms } from '../../packages/contracts/src/index.ts'
import { sha } from '../../packages/runner/src/recipe.ts'

function synthetic() {
  const db = openDatabase(':memory:')
  seed(db)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-regress-synthetic-'))
  const r = regress(db, dir)
  return {
    db,
    dir,
    r,
    close: () => {
      db.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

const xpr = [
  '<Project><Option Name="Part" Val="test"/>',
  '<FileSet Name="sources_1"><Option Name="TopModule" Val="top"/>',
  '<File Path="$PPRDIR/top.v"/></FileSet>',
  '<FileSet Name="constrs_1" Type="Constrs">',
  '<File Path="$PPRDIR/clock.xdc"/></FileSet></Project>',
].join('')

function filesFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-regress-files-')),
    root = join(dir, 'proj'),
    data = join(dir, 'data')
  mkdirSync(root)
  const xprPath = join(root, 'test.xpr')
  writeFileSync(xprPath, xpr)
  writeFileSync(join(root, 'top.v'), 'module top; endmodule\n')
  writeFileSync(
    join(root, 'clock.xdc'),
    'create_clock -period 8 [get_ports clk]\n',
  )
  return {
    dir,
    root,
    data,
    xpr: xprPath,
    close: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  }
}

function realFixture() {
  const files = filesFixture()
  const db = openDatabase(':memory:')
  seed(db)
  const ws = workspace(db, { dir: files.data, projects: {} })
  const pid = ws.create({
    name: '回归测试工程',
    root: files.root,
    xpr: 'test.xpr',
    encoding: 'utf-8',
    localOnly: true,
    editable: true,
  })
  const t = tasks(db, ws, files.data)
  const r = regress(db, files.data, { tasks: t })
  return {
    ...files,
    db,
    ws,
    pid,
    t,
    r,
    close: () => {
      try {
        t.close()
      } finally {
        db.close()
        files.close()
      }
    },
  }
}

type FindingSpec = {
  key: string
  verdict?: 'pass' | 'fail' | 'insufficient' | 'pending_manual'
  reason?: string
  rule?: string
  detail?: unknown
  decision?: 'pass' | 'fail'
  refs?: 'first' | 'all' | 'none'
  locator?: string
}
type CriteriaSpec = string | { key: string; rule?: string; required?: 0 | 1 }
type Allowed =
  | 'input'
  | 'tool'
  | 'recipe'
  | 'criteria'
  | 'rules'
  | 'skills'
  | 'board'
  | 'budget'
type RunConfig = {
  title?: string
  goal?: string
  recipe?: string
  state?: string
  ended?: boolean
  evaluation?: boolean
  accepted?: boolean
  criteriaKeys?: string[]
  criteriaRules?: CriteriaSpec[]
  findings?: FindingSpec[]
  binding?: Record<string, any>
  spec?: Record<string, any>
  artifactCount?: number
  artifactKind?: string
  refAll?: boolean
  startedAt?: string
}

function makeRun(
  db: Database.Database,
  projectId: string,
  config: RunConfig = {},
) {
  const taskId = randomUUID(),
    runId = randomUUID(),
    evaluationId = config.evaluation === false ? undefined : randomUUID(),
    title = config.title ?? '测试任务',
    goal = config.goal ?? '核对工程',
    recipe = config.recipe ?? 'diag',
    findings = config.findings ?? [
      { key: 'identity', verdict: 'pass' as const },
      { key: 'constraints', verdict: 'pass' as const },
    ],
    criteriaKeys =
      config.criteriaKeys ??
      (findings.length
        ? findings.map((finding) => finding.key)
        : ['identity', 'constraints']),
    criteriaRules = (config.criteriaRules ?? criteriaKeys).map((item) =>
      typeof item === 'string'
        ? { key: item, rule: item + '.v1', required: 1 as const }
        : {
            key: item.key,
            rule: item.rule ?? item.key + '.v1',
            required: item.required ?? 1,
          },
    )
  const startedAt = config.startedAt ?? now()
  const state =
    config.state ??
    (config.ended === false
      ? 'running'
      : config.evaluation === false
        ? 'waiting'
        : 'review')
  const ended = config.ended ?? state !== 'running'
  const specObj: Record<string, any> = {
    title,
    goal,
    projectId,
    recipe,
    budget: { jobs: 1, activeMinutes: 15 },
    criteria: criteriaKeys,
    ...config.spec,
  }
  const specJson = JSON.stringify(specObj),
    specSha = sha(specJson)
  const taskStatus =
    state === 'running'
      ? 'running'
      : config.evaluation === false
        ? 'waiting'
        : 'review'
  db.prepare(
    `INSERT INTO tasks(id,project_id,parent_id,title,status,revision,version,reason,updated_at)
     VALUES(?,?,NULL,?,?,?,?,NULL,?)`,
  ).run(taskId, projectId, title, taskStatus, 1, 1, startedAt)
  db.prepare(
    `INSERT INTO task_revisions(task_id,revision,template,goal,spec_json,sha,created_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(taskId, 1, 'diag', goal, specJson, specSha, startedAt)
  for (const criterion of criteriaRules)
    db.prepare(
      `INSERT INTO criteria(task_id,revision,key,rule,params_json,required)
       VALUES(?,?,?,?,?,?)`,
    ).run(taskId, 1, criterion.key, criterion.rule, '{}', criterion.required)
  const binding: Record<string, any> = {
    recipeHash: sha('recipe:' + recipe),
    skills: 'skills-v1',
    tid: taskId,
    version: 1,
    revision: 1,
    spec: specSha,
    kind: recipe,
    input: sha('input:' + projectId),
    project: projectId,
    budget: specObj.budget,
    part: 'test',
    ...config.binding,
  }
  const sid = createSession(db, projectId, 'build')
  db.prepare(
    `INSERT INTO runs(id,session_id,task_id,revision,state,resume_state,reason,binding_json,budget_json,version,started_at,ended_at)
     VALUES(?,?,?,?,?,NULL,NULL,?,?,1,?,?)`,
  ).run(
    runId,
    sid,
    taskId,
    1,
    state,
    JSON.stringify(binding),
    JSON.stringify(binding.budget ?? {}),
    startedAt,
    ended ? now() : null,
  )
  if (config.evaluation === false)
    return {
      runId,
      taskId,
      evaluationId: null,
      reviewSha: null,
      artifactIds: [] as string[],
      binding,
      spec: specObj,
      title,
    }
  const artifacts: { id: string; sha: string; kind: string }[] = []
  const count = config.artifactCount ?? 1
  for (let i = 0; i < count; i++) {
    const artifactSha = sha(`artifact:${runId}:${i}`),
      id = randomUUID(),
      kind = i === 0 ? (config.artifactKind ?? 'diagnosis') : `report-${i}.rpt`
    db.prepare(
      `INSERT OR IGNORE INTO blobs(sha,size,store_key,materialized,integrity,checked_at)
       VALUES(?,?,?,1,'ok',?)`,
    ).run(artifactSha, 1, 'test/' + artifactSha, startedAt)
    db.prepare(
      `INSERT INTO artifacts(id,run_id,job_id,origin,source_artifact_id,kind,sha,input_digest,meta_json,captured_at)
       VALUES(?,?,NULL,?,NULL,?,?,?,?,?)`,
    ).run(id, runId, 'test', kind, artifactSha, binding.input, '{}', startedAt)
    artifacts.push({ id, sha: artifactSha, kind })
  }
  const evaluatedAt = now(),
    evidenceSha = sha(JSON.stringify(artifacts)),
    rulesSha = sha(JSON.stringify(criteriaRules)),
    reviewSha = sha('review:' + runId)
  db.prepare(
    `INSERT INTO evaluations(id,run_id,evidence_sha,rules_sha,review_sha,created_at)
     VALUES(?,?,?,?,?,?)`,
  ).run(evaluationId, runId, evidenceSha, rulesSha, reviewSha, evaluatedAt)
  for (const finding of findings) {
    const verdict = finding.verdict ?? 'pass',
      reason = finding.reason ?? 'reason ' + verdict,
      rule = finding.rule ?? finding.key + '.v1',
      detail = finding.detail ?? {
        key: finding.key,
        verdict,
        reason,
        file: artifacts[0]?.kind ?? 'diagnosis',
        line: 1,
      }
    db.prepare(
      `INSERT INTO findings(evaluation_id,key,rule,verdict,reason_code,detail_json)
       VALUES(?,?,?,?,?,?)`,
    ).run(
      evaluationId!,
      finding.key,
      rule,
      verdict,
      reason,
      JSON.stringify(detail),
    )
    const mode = finding.refs ?? (config.refAll ? 'all' : 'first')
    if (mode !== 'none')
      for (const [index, artifact] of artifacts.entries()) {
        if (mode === 'first' && index > 0) break
        db.prepare(
          `INSERT INTO finding_refs(evaluation_id,key,artifact_id,locator)
           VALUES(?,?,?,?)`,
        ).run(
          evaluationId!,
          finding.key,
          artifact.id,
          finding.locator ?? 'L' + (index + 1),
        )
      }
    if (finding.decision)
      db.prepare(
        `INSERT INTO manual_decisions(id,evaluation_id,key,actor,decision,evidence_sha,note,created_at)
         VALUES(?,?,?,'local',?,?,?,?)`,
      ).run(
        randomUUID(),
        evaluationId!,
        finding.key,
        finding.decision,
        evidenceSha,
        '测试人工核查',
        evaluatedAt,
      )
  }
  if (config.accepted)
    db.prepare(
      `INSERT INTO acceptances(task_id,revision,run_id,evaluation_id,review_sha,actor,note,accepted_at)
       VALUES(?,?,?,?,?,'local',?,?)`,
    ).run(taskId, 1, runId, evaluationId, reviewSha, '测试签收', evaluatedAt)
  return {
    runId,
    taskId,
    evaluationId: evaluationId!,
    reviewSha,
    artifactIds: artifacts.map((artifact) => artifact.id),
    binding,
    spec: specObj,
    title,
  }
}

function failure(fn: () => unknown) {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(WorkspaceError)
  return caught as WorkspaceError
}

function startDiag(
  t: ReturnType<typeof tasks>,
  projectId: string,
  title: string,
) {
  const taskId = t.add({
    projectId,
    title,
    goal: '核对工程',
    recipe: 'diag',
  }).id
  const planned = t.plan(taskId)
  return { taskId, ...t.start(taskId, planned.digest) }
}

test('migrations: fresh and v1 databases upgrade sequentially to version 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-regress-migrate-'))
  try {
    const freshPath = join(dir, 'fresh.sqlite')
    const fresh = openDatabase(freshPath)
    expect(info(fresh)).toMatchObject({ version: 2, fts: 1 })
    expect(fresh.pragma('foreign_key_check')).toEqual([])
    const tables = (
      fresh
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('regressions','regression_candidates','regression_matrices','rag_evaluations') ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((row) => row.name)
    expect(tables).toEqual([
      'rag_evaluations',
      'regression_candidates',
      'regression_matrices',
      'regressions',
    ])
    fresh.close()
    const reopened = openDatabase(freshPath)
    expect(info(reopened).version).toBe(2)
    reopened.close()

    const oldPath = join(dir, 'old.sqlite')
    const old = new Database(oldPath)
    try {
      old.pragma('foreign_keys=ON')
      old.exec(
        readFileSync(
          new URL(
            '../../packages/db/migrations/0001_initial.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
      expect(old.pragma('user_version', { simple: true })).toBe(1)
      old
        .prepare("INSERT INTO workspaces VALUES('old','旧工程','{}','t')")
        .run()
    } finally {
      old.close()
    }
    const upgraded = openDatabase(oldPath)
    expect(info(upgraded).version).toBe(2)
    expect(
      upgraded.prepare("SELECT name FROM workspaces WHERE id='old'").get(),
    ).toEqual({
      name: '旧工程',
    })
    expect(upgraded.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(() =>
      upgraded
        .prepare(
          "INSERT INTO regressions(id,project_id,title,baseline_run_id,baseline_json,allowed_json,checks_json,created_at,updated_at) VALUES('r','missing','t','missing','{}','[]','[]','t','t')",
        )
        .run(),
    ).toThrow()
    upgraded.close()
    const upgradedAgain = openDatabase(oldPath)
    expect(info(upgradedAgain).version).toBe(2)
    upgradedAgain.close()
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('baseline creation validates inputs and freezes conditions, findings and evidence', () => {
  const f = synthetic()
  try {
    const baseline = makeRun(f.db, 'prj13', {
      title: '基线任务',
      accepted: true,
      artifactCount: 2,
      refAll: true,
      findings: [
        { key: 'identity', verdict: 'pass', reason: '顶层和器件已识别' },
        { key: 'constraints', verdict: 'pass', reason: '约束静态检查通过' },
      ],
    })
    const otherProject = makeRun(f.db, 'prj6', { title: '其他工程基线' })
    const running = makeRun(f.db, 'prj13', {
      title: '运行中的基线',
      evaluation: false,
      ended: false,
    })
    const noEvaluation = makeRun(f.db, 'prj13', {
      title: '未评估的基线',
      evaluation: false,
      ended: true,
      state: 'waiting',
    })
    const valid = {
      title: '基线回归',
      baselineRunId: baseline.runId,
      allowed: ['input'] as Allowed[],
    }
    expect(failure(() => f.r.create('missing', valid)).statusCode).toBe(404)
    expect(
      failure(() => f.r.create('prj13', { ...valid, title: '   ' })).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.create('prj13', { ...valid, baselineRunId: randomUUID() }),
      ).statusCode,
    ).toBe(404)
    expect(
      failure(() =>
        f.r.create('prj13', { ...valid, baselineRunId: otherProject.runId }),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.create('prj13', { ...valid, baselineRunId: running.runId }),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.create('prj13', { ...valid, baselineRunId: noEvaluation.runId }),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.create('prj13', { ...valid, allowed: ['bogus'] as any }),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() => f.r.create('prj13', { ...valid, checks: [] })).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.create('prj13', {
          ...valid,
          checks: ['identity', 'not_a_finding'],
        }),
      ).statusCode,
    ).toBe(400)
    expect(f.r.list('prj13')).toEqual([])

    const created = f.r.create('prj13', {
      title: '  基线回归  ',
      baselineRunId: baseline.runId,
      allowed: ['input', 'input', 'tool'],
      checks: ['identity', 'constraints', 'identity'],
    })
    const detail = f.r.detail(created.id)
    expect(detail).toMatchObject({
      id: created.id,
      projectId: 'prj13',
      title: '基线回归',
      baselineRunId: baseline.runId,
      allowed: ['input', 'tool'],
      checks: ['identity', 'constraints'],
      candidates: [],
      matrix: null,
    })
    expect(detail.baseline).toMatchObject({
      runId: baseline.runId,
      taskId: baseline.taskId,
      taskTitle: '基线任务',
      revision: 1,
      kind: 'diag',
      state: 'review',
      accepted: true,
      evaluationId: baseline.evaluationId,
      review: baseline.reviewSha,
    })
    expect(
      detail.baseline.conditions.map((condition) => condition.key),
    ).toEqual([
      'input',
      'tool',
      'recipe',
      'criteria',
      'rules',
      'skills',
      'board',
      'budget',
    ])
    const conditions = Object.fromEntries(
      detail.baseline.conditions.map((condition) => [condition.key, condition]),
    )
    expect(conditions.input).toMatchObject({
      label: '输入摘要',
      value: baseline.binding.input,
    })
    expect(conditions.tool).toMatchObject({
      label: '工具/配方哈希',
      value: baseline.binding.recipeHash,
    })
    expect(conditions.recipe.value).toBe('diag')
    expect(conditions.criteria.value).toBe('constraints,identity')
    expect(conditions.rules.value).toBe(
      'constraints:constraints.v1:1,identity:identity.v1:1',
    )
    expect(conditions.skills.value).toBe('skills-v1')
    expect(conditions.board).toMatchObject({
      label: '板卡条件',
      value: '不适用 · 器件 test',
    })
    expect(typeof conditions.budget.value).toBe('string')
    expect(JSON.parse(conditions.budget.value)).toEqual({
      jobs: 1,
      activeMinutes: 15,
    })
    for (const condition of detail.baseline.conditions) {
      expect(condition.label.length).toBeGreaterThan(0)
      expect(typeof condition.value).toBe('string')
      expect(typeof condition.display).toBe('string')
    }
    const identity = detail.baseline.findings.find(
      (finding) => finding.key === 'identity',
    )!
    expect(identity).toMatchObject({
      key: 'identity',
      rule: 'identity.v1',
      verdict: 'pass',
      effectiveVerdict: 'pass',
      decision: null,
      reason: '顶层和器件已识别',
    })
    expect(identity.detail).toMatchObject({ key: 'identity', verdict: 'pass' })
    expect(identity.artifacts).toHaveLength(2)
    expect(identity.artifacts.map((artifact) => artifact.kind)).toEqual([
      'diagnosis',
      'report-1.rpt',
    ])
    expect(identity.artifacts.map((artifact) => artifact.locator)).toEqual([
      'L1',
      'L2',
    ])
    expect(
      new Set(identity.artifacts.map((artifact) => artifact.id)).size,
    ).toBe(2)
    expect(detail.baseline.artifacts).toHaveLength(2)

    const defaulted = f.r.create('prj13', {
      title: '默认检查项',
      baselineRunId: baseline.runId,
      allowed: [],
    })
    expect(f.r.detail(defaulted.id).checks).toEqual(['constraints', 'identity'])
    expect(f.r.detail(defaulted.id).allowed).toEqual([])

    const summaries = f.r.list('prj13')
    expect(summaries).toHaveLength(2)
    const summary = summaries.find((item) => item.id === created.id)!
    expect(summary).toMatchObject({
      id: created.id,
      projectId: 'prj13',
      title: '基线回归',
      baselineRunId: baseline.runId,
      baselineKind: 'diag',
      baselineLabel: '基线任务',
      candidateCount: 0,
    })
    expect(typeof summary.createdAt).toBe('string')
    expect(typeof summary.updatedAt).toBe('string')
    expect(f.r.list('prj6')).toEqual([])
    expect(failure(() => f.r.list(undefined)).statusCode).toBe(400)
    expect(failure(() => f.r.detail(randomUUID())).statusCode).toBe(404)

    const frozen = JSON.stringify(f.r.detail(created.id))
    const originalBinding = JSON.parse(
      f.db
        .prepare('SELECT binding_json FROM runs WHERE id=?')
        .pluck()
        .get(baseline.runId) as string,
    )
    originalBinding.board = 'B · 仅仿真'
    originalBinding.input = 'changed-input'
    originalBinding.skills = 'skills-v2'
    originalBinding.kind = 'board'
    originalBinding.budget = { jobs: 99, activeMinutes: 99 }
    f.db
      .prepare(
        'UPDATE runs SET binding_json=?,state=?,ended_at=?,started_at=? WHERE id=?',
      )
      .run(
        JSON.stringify(originalBinding),
        'waiting',
        now(),
        now(),
        baseline.runId,
      )
    f.db
      .prepare(
        "UPDATE tasks SET title=?,status='waiting',revision=2,version=version+1,updated_at=? WHERE id=?",
      )
      .run('已改变任务', now(), baseline.taskId)
    const originalSpec = JSON.parse(
      f.db
        .prepare(
          'SELECT spec_json FROM task_revisions WHERE task_id=? AND revision=1',
        )
        .pluck()
        .get(baseline.taskId) as string,
    )
    originalSpec.criteria = ['changed']
    originalSpec.recipe = 'board'
    originalSpec.goal = '已改变目标'
    f.db
      .prepare(
        'UPDATE task_revisions SET goal=?,spec_json=?,sha=? WHERE task_id=? AND revision=1',
      )
      .run(
        '已改变目标',
        JSON.stringify(originalSpec),
        sha(JSON.stringify(originalSpec)),
        baseline.taskId,
      )
    f.db
      .prepare(
        "UPDATE criteria SET rule='changed.v9',required=0 WHERE task_id=? AND revision=1",
      )
      .run(baseline.taskId)
    f.db
      .prepare(
        "UPDATE findings SET verdict='pending_manual',reason_code='changed',rule='changed',detail_json=? WHERE evaluation_id=?",
      )
      .run('{"changed":true}', baseline.evaluationId)
    f.db
      .prepare(
        `INSERT INTO manual_decisions(id,evaluation_id,key,actor,decision,evidence_sha,note,created_at)
         VALUES(?,?,?,'local','fail',?,?,?)`,
      )
      .run(
        randomUUID(),
        baseline.evaluationId,
        'identity',
        'changed',
        'changed',
        now(),
      )
    f.db
      .prepare('DELETE FROM finding_refs WHERE evaluation_id=?')
      .run(baseline.evaluationId)
    f.db
      .prepare("UPDATE artifacts SET kind='changed' WHERE run_id=?")
      .run(baseline.runId)
    f.db
      .prepare(
        "UPDATE evaluations SET review_sha='changed',created_at=? WHERE id=?",
      )
      .run(now(), baseline.evaluationId)
    expect(JSON.stringify(f.r.detail(created.id))).toBe(frozen)
    expect(f.r.detail(defaulted.id).baseline.findings).toHaveLength(2)
  } finally {
    f.close()
  }
})

test('candidate comparison classifies five states, manual decisions, allowed variables and outcome priority', () => {
  const f = synthetic()
  try {
    const baseline = makeRun(f.db, 'prj13', {
      title: '五类基线',
      findings: [
        { key: 'unchanged', verdict: 'pass' },
        { key: 'existing', verdict: 'fail' },
        { key: 'recovered', verdict: 'fail' },
        { key: 'newfail', verdict: 'pass' },
        { key: 'missinginsufficient', verdict: 'pass' },
        { key: 'missingfinding', verdict: 'pass' },
        {
          key: 'manual_unchanged',
          verdict: 'pending_manual',
          decision: 'pass',
        },
        { key: 'manual_newfail', verdict: 'pass' },
        { key: 'manual_recovered', verdict: 'fail' },
      ],
    })
    const candidate = makeRun(f.db, 'prj13', {
      title: '候选版本',
      criteriaKeys: baseline.spec.criteria,
      binding: {
        input: 'candidate-input',
        budget: { jobs: 2, activeMinutes: 30 },
      },
      findings: [
        { key: 'unchanged', verdict: 'pass' },
        { key: 'existing', verdict: 'fail' },
        { key: 'recovered', verdict: 'pass' },
        { key: 'newfail', verdict: 'fail' },
        { key: 'missinginsufficient', verdict: 'insufficient' },
        { key: 'manual_unchanged', verdict: 'pass' },
        { key: 'manual_newfail', verdict: 'pending_manual', decision: 'fail' },
        {
          key: 'manual_recovered',
          verdict: 'pending_manual',
          decision: 'pass',
        },
      ],
    })
    const selected = [
      'unchanged',
      'existing',
      'recovered',
      'newfail',
      'missinginsufficient',
      'missingfinding',
      'manual_unchanged',
      'manual_newfail',
      'manual_recovered',
    ]
    const regression = f.r.create('prj13', {
      title: '五类回归',
      baselineRunId: baseline.runId,
      allowed: ['input', 'budget'],
      checks: selected,
    })
    const baselineDetail = f.r.detail(regression.id)
    const manualBaseline = baselineDetail.baseline.findings.find(
      (finding) => finding.key === 'manual_unchanged',
    )!
    expect(manualBaseline).toMatchObject({
      verdict: 'pending_manual',
      effectiveVerdict: 'pass',
      decision: 'pass',
    })
    const added = f.r.addCandidate(regression.id, {
      runId: candidate.runId,
      label: '  候选 v2  ',
    })
    expect(added).toEqual({ runId: candidate.runId, label: '候选 v2' })
    const compared = f.r.detail(regression.id).candidates[0]
    expect(compared).toMatchObject({
      runId: candidate.runId,
      label: '候选 v2',
      source: 'selected',
      taskId: candidate.taskId,
      taskTitle: '候选版本',
      revision: 1,
      kind: 'diag',
      state: 'review',
      accepted: false,
      evaluationId: candidate.evaluationId,
      inputDigest: 'candidate-input',
    })
    expect(typeof compared.addedAt).toBe('string')
    const comparison = compared.comparison
    expect(comparison.status).toBe('comparable')
    expect(comparison.outcome).toBe('new_failure')
    expect(comparison.reasons).toEqual([])
    expect(comparison.allowedChanges.map((change) => change.key)).toEqual([
      'input',
      'budget',
    ])
    expect(comparison.allowedChanges[0]).toEqual({
      key: 'input',
      label: '输入摘要',
      baseline: baseline.binding.input,
      candidate: 'candidate-input',
    })
    expect(comparison.allowedChanges[1]).toMatchObject({
      key: 'budget',
      label: '执行预算',
      baseline: expect.any(String),
      candidate: expect.any(String),
    })
    expect(comparison.counts).toEqual({
      newFailure: 2,
      existingFailure: 1,
      recovered: 2,
      unchanged: 2,
      missingEvidence: 2,
    })
    const checks = Object.fromEntries(
      comparison.checks.map((check: any) => [check.key, check]),
    )
    expect(comparison.checks.map((check: any) => check.key)).toEqual(selected)
    expect(checks.unchanged.status).toBe('unchanged')
    expect(checks.existing.status).toBe('existing_failure')
    expect(checks.recovered.status).toBe('recovered')
    expect(checks.newfail.status).toBe('new_failure')
    expect(checks.missinginsufficient.status).toBe('missing_evidence')
    expect(checks.missingfinding.status).toBe('missing_evidence')
    expect(checks.manual_unchanged.status).toBe('unchanged')
    expect(checks.manual_newfail.status).toBe('new_failure')
    expect(checks.manual_recovered.status).toBe('recovered')
    expect(checks.manual_newfail.candidate).toMatchObject({
      verdict: 'pending_manual',
      effectiveVerdict: 'fail',
      decision: 'fail',
    })
    expect(checks.manual_recovered.candidate).toMatchObject({
      verdict: 'pending_manual',
      effectiveVerdict: 'pass',
      decision: 'pass',
    })
    expect(checks.manual_unchanged.baseline.effectiveVerdict).toBe('pass')
    expect(checks.missingfinding.candidate).toEqual({
      verdict: null,
      effectiveVerdict: null,
      reason: null,
      rule: null,
      decision: null,
      detail: null,
      artifacts: [],
    })
    for (const check of comparison.checks) {
      for (const side of [check.baseline, check.candidate]) {
        expect(Object.keys(side).sort()).toEqual([
          'artifacts',
          'decision',
          'detail',
          'effectiveVerdict',
          'reason',
          'rule',
          'verdict',
        ])
      }
    }
    expect(checks.unchanged.candidate.artifacts).toEqual([
      {
        id: candidate.artifactIds[0],
        kind: 'diagnosis',
        sha: expect.stringMatching(/^[a-f0-9]{64}$/),
        locator: 'L1',
      },
    ])

    const addTo = (title: string, checks: string[]) => {
      const created = f.r.create('prj13', {
        title,
        baselineRunId: baseline.runId,
        allowed: ['input', 'budget'],
        checks,
      })
      const result = f.r.addCandidate(created.id, { runId: candidate.runId })
      expect(result.label).toBe(
        `候选版本 · r1 · ${candidate.runId.slice(0, 8)}`,
      )
      return f.r.detail(created.id).candidates[0].comparison
    }
    const missingPriority = addTo('缺证优先', [
      'missingfinding',
      'existing',
      'recovered',
    ])
    expect(missingPriority.status).toBe('comparable')
    expect(missingPriority.outcome).toBe('missing_evidence')
    expect(missingPriority.checks.map((check: any) => check.key)).toEqual([
      'missingfinding',
      'existing',
      'recovered',
    ])
    expect(missingPriority.counts).toEqual({
      newFailure: 0,
      existingFailure: 1,
      recovered: 1,
      unchanged: 0,
      missingEvidence: 1,
    })
    const existingPriority = addTo('已有失败优先', ['existing', 'recovered'])
    expect(existingPriority.outcome).toBe('existing_failure')
    expect(existingPriority.checks.map((check: any) => check.key)).toEqual([
      'existing',
      'recovered',
    ])
    const recovered = addTo('恢复', [
      'recovered',
      'unchanged',
      'manual_unchanged',
    ])
    expect(recovered.outcome).toBe('recovered')
    expect(recovered.counts).toEqual({
      newFailure: 0,
      existingFailure: 0,
      recovered: 1,
      unchanged: 2,
      missingEvidence: 0,
    })
    const unchanged = addTo('无变化', ['unchanged', 'manual_unchanged'])
    expect(unchanged.outcome).toBe('unchanged')
    expect(unchanged.checks).toHaveLength(2)
  } finally {
    f.close()
  }
})

test('fixed-condition differences are incomparable, running candidates are pending, and candidate validation is strict', () => {
  const f = synthetic()
  try {
    const baseline = makeRun(f.db, 'prj13', {
      title: '固定条件基线',
      findings: [
        { key: 'identity', verdict: 'pass' },
        { key: 'constraints', verdict: 'pass' },
      ],
    })
    const regression = f.r.create('prj13', {
      title: '不可比与待评估',
      baselineRunId: baseline.runId,
      allowed: ['input', 'tool', 'budget'],
    })
    const liveBaseline = JSON.parse(
      f.db
        .prepare('SELECT binding_json FROM runs WHERE id=?')
        .pluck()
        .get(baseline.runId) as string,
    )
    liveBaseline.board = 'B · 仅仿真'
    liveBaseline.skills = 'skills-v2'
    liveBaseline.input = 'changed-base-input'
    f.db
      .prepare('UPDATE runs SET binding_json=? WHERE id=?')
      .run(JSON.stringify(liveBaseline), baseline.runId)
    f.db
      .prepare(
        "UPDATE findings SET verdict='fail',reason_code='changed' WHERE evaluation_id=?",
      )
      .run(baseline.evaluationId)

    const candidate = makeRun(f.db, 'prj13', {
      title: '条件不一致候选',
      accepted: true,
      binding: {
        board: 'B · 仅仿真',
        skills: 'skills-v2',
        input: 'candidate-input',
        recipeHash: 'f'.repeat(64),
        budget: { jobs: 2, activeMinutes: 30 },
      },
      findings: [
        { key: 'identity', verdict: 'pass' },
        { key: 'constraints', verdict: 'pass' },
      ],
    })
    const otherProject = makeRun(f.db, 'prj6', { title: '其他工程候选' })
    const running = makeRun(f.db, 'prj13', {
      title: '运行中候选',
      evaluation: false,
      ended: false,
      binding: { board: 'B · 仅仿真' },
    })
    const endedNoEvaluation = makeRun(f.db, 'prj13', {
      title: '结束但未评估候选',
      evaluation: false,
      ended: true,
      state: 'waiting',
    })

    expect(
      failure(() => f.r.addCandidate(regression.id, { runId: baseline.runId }))
        .statusCode,
    ).toBe(409)
    expect(
      failure(() => f.r.addCandidate(regression.id, { runId: randomUUID() }))
        .statusCode,
    ).toBe(404)
    expect(
      failure(() =>
        f.r.addCandidate(regression.id, { runId: otherProject.runId }),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() => f.r.addCandidate(regression.id, { runId: running.runId }))
        .statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.addCandidate(regression.id, { runId: endedNoEvaluation.runId }),
      ).statusCode,
    ).toBe(409)
    expect(f.r.detail(regression.id).candidates).toEqual([])

    // Reruns of non-synchronous recipes may be inserted while still running or
    // before an evaluation exists; both must be shown as pending, not compared.
    for (const [run, label] of [
      [running, '等待中的复跑'],
      [endedNoEvaluation, '尚无证据的复跑'],
    ] as const)
      f.db
        .prepare(
          `INSERT INTO regression_candidates(regression_id,run_id,label,source,added_at)
           VALUES(?,?,?,'rerun',?)`,
        )
        .run(regression.id, run.runId, label, now())
    const added = f.r.addCandidate(regression.id, { runId: candidate.runId })
    expect(added.label).toBe(
      `条件不一致候选 · r1 · ${candidate.runId.slice(0, 8)}`,
    )
    expect(
      failure(() => f.r.addCandidate(regression.id, { runId: candidate.runId }))
        .statusCode,
    ).toBe(409)
    expect(f.r.list('prj13')[0].candidateCount).toBe(3)
    const detail = f.r.detail(regression.id)
    expect(detail.candidates).toHaveLength(3)
    for (const pendingId of [running.runId, endedNoEvaluation.runId]) {
      const pending = detail.candidates.find(
        (item: any) => item.runId === pendingId,
      )!
      expect(pending).toMatchObject({
        source: 'rerun',
        taskId:
          pendingId === running.runId
            ? running.taskId
            : endedNoEvaluation.taskId,
        taskTitle:
          pendingId === running.runId ? '运行中候选' : '结束但未评估候选',
        revision: 1,
        kind: 'diag',
        state: pendingId === running.runId ? 'running' : 'waiting',
        accepted: false,
        evaluationId: null,
      })
      expect(pending.comparison).toEqual({
        status: 'pending',
        outcome: 'pending',
        reasons: [],
        allowedChanges: [],
        counts: {
          newFailure: 0,
          existingFailure: 0,
          recovered: 0,
          unchanged: 0,
          missingEvidence: 0,
        },
        checks: [],
      })
    }
    const compared = detail.candidates.find(
      (item: any) => item.runId === candidate.runId,
    )!
    expect(compared).toMatchObject({
      source: 'selected',
      accepted: true,
      evaluationId: candidate.evaluationId,
    })
    expect(compared.comparison.status).toBe('incomparable')
    expect(compared.comparison.outcome).toBe('incomparable')
    expect(compared.comparison.reasons).toEqual([
      {
        key: 'skills',
        label: '技能锁摘要',
        baseline: 'skills-v1',
        candidate: 'skills-v2',
      },
      {
        key: 'board',
        label: '板卡条件',
        baseline: '不适用 · 器件 test',
        candidate: 'B · 仅仿真 · 器件 test',
      },
    ])
    expect(
      compared.comparison.allowedChanges.map((change: any) => change.key),
    ).toEqual(['input', 'tool', 'budget'])
    expect(compared.comparison.allowedChanges[0]).toMatchObject({
      baseline: baseline.binding.input,
      candidate: 'candidate-input',
    })
    // Snapshot baseline findings stay pass even though the live baseline rows
    // were changed to fail after the regression was created.
    expect(compared.comparison.counts).toEqual({
      newFailure: 0,
      existingFailure: 0,
      recovered: 0,
      unchanged: 2,
      missingEvidence: 0,
    })
    expect(compared.comparison.checks).toHaveLength(2)
    expect(
      compared.comparison.checks.every(
        (check: any) =>
          check.status === 'unchanged' &&
          check.baseline.effectiveVerdict === 'pass',
      ),
    ).toBe(true)
  } finally {
    f.close()
  }
})

test('control matrix saves and replaces one definition, validates cells, preserves inputs and only states missing-observation conclusions', () => {
  const f = synthetic()
  try {
    const baseline = makeRun(f.db, 'prj13', { title: '矩阵基线' })
    const regression = f.r.create('prj13', {
      title: '矩阵回归',
      baselineRunId: baseline.runId,
      allowed: [],
    })
    expect(f.r.detail(regression.id).matrix).toBeNull()
    const a1 = makeRun(f.db, 'prj13', {
      title: 'A1 任务',
      accepted: true,
      binding: { input: 'input-A1' },
      findings: [
        { key: 'identity', verdict: 'pass', reason: 'A1 identity' },
        { key: 'constraints', verdict: 'pass', reason: 'A1 constraints' },
      ],
    })
    const b1 = makeRun(f.db, 'prj13', {
      title: 'B1 任务',
      binding: { input: 'input-B1' },
      findings: [
        { key: 'identity', verdict: 'fail', reason: 'B1 identity' },
        { key: 'constraints', verdict: 'pass', reason: 'B1 constraints' },
      ],
    })
    const b2 = makeRun(f.db, 'prj13', {
      title: 'B2 任务',
      binding: { input: 'input-B2' },
      findings: [
        { key: 'identity', verdict: 'pass', reason: 'B2 identity' },
        {
          key: 'constraints',
          verdict: 'pending_manual',
          reason: 'B2 constraints',
          decision: 'pass',
        },
      ],
    })
    const otherProject = makeRun(f.db, 'prj6', { title: '其他工程任务' })
    const running = makeRun(f.db, 'prj13', {
      title: '运行中',
      evaluation: false,
      ended: false,
    })
    const noEvaluation = makeRun(f.db, 'prj13', {
      title: '无评估',
      evaluation: false,
      ended: true,
    })
    const definition = {
      rowLabel: '位流',
      colLabel: 'ELF',
      rows: [
        { key: 'row_a', label: '行A' },
        { key: 'row_b', label: '行B' },
      ],
      cols: [
        { key: 'col_1', label: '列1' },
        { key: 'col_2', label: '列2' },
      ],
      cells: [
        { row: 'row_a', col: 'col_1', runId: a1.runId, note: 'A1 观测' },
        { row: 'row_b', col: 'col_1', runId: b1.runId },
        { row: 'row_b', col: 'col_2', runId: b2.runId },
      ],
    }
    const matrix = f.r.saveMatrix(regression.id, definition)
    expect(matrix).toMatchObject({
      rowLabel: '位流',
      colLabel: 'ELF',
      rows: definition.rows,
      cols: definition.cols,
    })
    expect(matrix.cells.map((cell: any) => [cell.row, cell.col])).toEqual([
      ['row_a', 'col_1'],
      ['row_a', 'col_2'],
      ['row_b', 'col_1'],
      ['row_b', 'col_2'],
    ])
    const aCell = matrix.cells[0]
    expect(aCell).toMatchObject({
      row: 'row_a',
      col: 'col_1',
      rowLabel: '行A',
      colLabel: '列1',
      runId: a1.runId,
      label: 'A1 任务',
      inputDigest: 'input-A1',
      note: 'A1 观测',
      missing: false,
      observation: {
        evaluationId: a1.evaluationId,
        taskTitle: 'A1 任务',
      },
    })
    expect(aCell.observation.checks).toEqual([
      {
        key: 'constraints',
        verdict: 'pass',
        effectiveVerdict: 'pass',
        reason: 'A1 constraints',
      },
      {
        key: 'identity',
        verdict: 'pass',
        effectiveVerdict: 'pass',
        reason: 'A1 identity',
      },
    ])
    const bCell = matrix.cells[3]
    expect(bCell.inputDigest).toBe('input-B2')
    expect(bCell.observation.taskTitle).toBe('B2 任务')
    expect(bCell.observation.checks[0]).toEqual({
      key: 'constraints',
      verdict: 'pending_manual',
      effectiveVerdict: 'pass',
      reason: 'B2 constraints',
    })
    expect(bCell.missing).toBe(false)
    expect(matrix.cells[1]).toEqual({
      row: 'row_a',
      col: 'col_2',
      rowLabel: '行A',
      colLabel: '列2',
      missing: true,
    })
    expect(matrix.missing).toEqual([
      { row: 'row_a', col: 'col_2', rowLabel: '行A', colLabel: '列2' },
    ])
    expect(matrix.cannotConclude).toEqual([
      '不能比较「行A」下「列1」与「列2」的差异：缺少「行A × 列2」观测',
      '不能比较「列2」下「行B」与「行A」的差异：缺少「行A × 列2」观测',
    ])
    expect(f.r.detail(regression.id).matrix).toEqual(matrix)

    const unchangedMatrix = JSON.stringify(f.r.detail(regression.id).matrix)
    const badMatrix = (changes: Record<string, unknown>) =>
      ({ ...definition, ...changes }) as any
    expect(
      failure(() => f.r.saveMatrix(regression.id, badMatrix({ rows: [] })))
        .statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            rows: [
              { key: 'row_a', label: '行A' },
              { key: 'row_a', label: '另一行' },
            ],
            cells: [],
          }),
        ),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            rows: [{ key: 'bad key', label: '非法' }],
            cells: [],
          }),
        ),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            rows: Array.from({ length: 9 }, (_, i) => ({
              key: 'r' + i,
              label: 'R' + i,
            })),
            cells: [],
          }),
        ),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [{ row: 'missing_row', col: 'col_1', runId: a1.runId }],
          }),
        ),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [{ row: 'row_a', col: 'missing_col', runId: a1.runId }],
          }),
        ),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [
              { row: 'row_a', col: 'col_1', runId: a1.runId },
              { row: 'row_a', col: 'col_1', runId: b1.runId },
            ],
          }),
        ),
      ).statusCode,
    ).toBe(400)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [{ row: 'row_a', col: 'col_1', runId: otherProject.runId }],
          }),
        ),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [{ row: 'row_a', col: 'col_1', runId: running.runId }],
          }),
        ),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [{ row: 'row_a', col: 'col_1', runId: noEvaluation.runId }],
          }),
        ),
      ).statusCode,
    ).toBe(409)
    expect(
      failure(() =>
        f.r.saveMatrix(
          regression.id,
          badMatrix({
            cells: [{ row: 'row_a', col: 'col_1', runId: randomUUID() }],
          }),
        ),
      ).statusCode,
    ).toBe(404)
    expect(JSON.stringify(f.r.detail(regression.id).matrix)).toBe(
      unchangedMatrix,
    )

    const withExplicitMissing = {
      rowLabel: '组合',
      colLabel: '补测',
      rows: [{ key: 'r1', label: 'R1' }],
      cols: [
        { key: 'c1', label: 'C1' },
        { key: 'c2', label: 'C2' },
      ],
      cells: [
        { row: 'r1', col: 'c2', runId: b2.runId, note: '已补测' },
        { row: 'r1', col: 'c1', note: '待采集' },
      ],
    }
    const replaced = f.r.saveMatrix(regression.id, withExplicitMissing)
    expect(replaced.cells[0]).toEqual({
      row: 'r1',
      col: 'c1',
      rowLabel: 'R1',
      colLabel: 'C1',
      missing: true,
      note: '待采集',
    })
    expect(replaced.cells[1]).toMatchObject({
      row: 'r1',
      col: 'c2',
      runId: b2.runId,
      note: '已补测',
      inputDigest: 'input-B2',
      missing: false,
    })
    expect(replaced.missing).toEqual([
      { row: 'r1', col: 'c1', rowLabel: 'R1', colLabel: 'C1' },
    ])
    expect(replaced.cannotConclude).toEqual([
      '不能比较「R1」下「C2」与「C1」的差异：缺少「R1 × C1」观测',
    ])
    expect(f.r.detail(regression.id).matrix).toEqual(replaced)
    expect(
      f.db
        .prepare(
          'SELECT count(*) FROM regression_matrices WHERE regression_id=?',
        )
        .pluck()
        .get(regression.id),
    ).toBe(1)

    const complete = {
      rowLabel: '实现',
      colLabel: '候选',
      rows: [{ key: 'only', label: '唯一行' }],
      cols: [{ key: 'only', label: '唯一列' }],
      cells: [{ row: 'only', col: 'only', runId: a1.runId }],
    }
    const finalMatrix = f.r.saveMatrix(regression.id, complete)
    expect(finalMatrix.cells).toHaveLength(1)
    expect(finalMatrix.missing).toEqual([])
    expect(finalMatrix.cannotConclude).toEqual([])
    expect(f.r.detail(regression.id).matrix).toEqual(finalMatrix)
    expect(
      f.db
        .prepare(
          'SELECT count(*) FROM regression_matrices WHERE regression_id=?',
        )
        .pluck()
        .get(regression.id),
    ).toBe(1)
  } finally {
    f.close()
  }
})

test('rerun uses the frozen task snapshot, starts diag through tasks and records pending/unsupported recipes correctly', () => {
  const f = realFixture()
  try {
    const baseline = startDiag(f.t, f.pid, '诊断基线')
    const regression = f.r.create(f.pid, {
      title: '诊断复跑回归',
      baselineRunId: baseline.id,
      allowed: ['input'],
    })
    const rerun = f.r.rerun(regression.id, {})
    expect(rerun.runId).not.toBe(baseline.id)
    expect(rerun.taskId).not.toBe(baseline.taskId)
    expect(rerun.label).toContain('诊断基线 · 复跑')
    expect(rerun.label).toContain(rerun.runId.slice(0, 8))
    const newTask = f.t
      .list(f.pid)
      .find((task: any) => task.id === rerun.taskId)!
    expect(newTask.title).toBe('诊断基线 · 复跑')
    expect(newTask.spec).toMatchObject({ recipe: 'diag', goal: '核对工程' })
    expect(newTask.runs[0]).toMatchObject({ id: rerun.runId, revision: 1 })
    expect(typeof newTask.runs[0].evaluation).toBe('string')
    const afterRerun = f.r.detail(regression.id)
    expect(afterRerun.candidates).toHaveLength(1)
    expect(afterRerun.candidates[0]).toMatchObject({
      runId: rerun.runId,
      label: rerun.label,
      source: 'rerun',
      taskId: rerun.taskId,
      taskTitle: '诊断基线 · 复跑',
      revision: 1,
      kind: 'diag',
      state: 'review',
      accepted: false,
      evaluationId: newTask.runs[0].evaluation,
    })
    expect(afterRerun.candidates[0].comparison.status).toBe('comparable')
    expect(afterRerun.candidates[0].comparison.outcome).toBe('unchanged')
    expect(afterRerun.candidates[0].comparison.checks).toHaveLength(2)

    const labelled = f.r.rerun(regression.id, { label: '  复跑 B  ' })
    expect(labelled.label).toBe('复跑 B')
    expect(labelled.runId).not.toBe(rerun.runId)
    expect(labelled.taskId).not.toBe(rerun.taskId)
    const two = f.r.detail(regression.id)
    expect(two.candidates).toHaveLength(2)
    expect(two.candidates.map((candidate: any) => candidate.source)).toEqual([
      'rerun',
      'rerun',
    ])
    expect(two.candidates[1].label).toBe('复跑 B')

    const longTitle = 'L'.repeat(120)
    const longBaseline = startDiag(f.t, f.pid, longTitle)
    const longRegression = f.r.create(f.pid, {
      title: '长标题回归',
      baselineRunId: longBaseline.id,
      allowed: ['input'],
    })
    const longRerun = f.r.rerun(longRegression.id, {})
    const longTask = f.t
      .list(f.pid)
      .find((task: any) => task.id === longRerun.taskId)!
    expect(longTask.title.length).toBeLessThanOrEqual(120)
    expect(longTask.title.endsWith(' · 复跑')).toBe(true)
    expect(longTask.title.startsWith('L'.repeat(10))).toBe(true)
    expect(longRerun.label.length).toBeLessThanOrEqual(120)

    const previousDev07 = process.env.FPE_ENABLE_DEV07
    delete process.env.FPE_ENABLE_DEV07
    try {
      const dcpBaseline = makeRun(f.db, f.pid, {
        title: 'DCP 基线',
        recipe: 'dcp',
        findings: [{ key: 'timing', verdict: 'pass' }],
      })
      const dcpRegression = f.r.create(f.pid, {
        title: 'DCP 不可用',
        baselineRunId: dcpBaseline.runId,
        allowed: [],
      })
      const runsBeforeDcp = Number(
        f.db.prepare('SELECT count(*) FROM runs').pluck().get(),
      )
      const dcpError = failure(() => f.r.rerun(dcpRegression.id, {}))
      expect(dcpError.statusCode).toBe(409)
      expect(dcpError.message).toContain('DEV-07')
      expect(f.r.detail(dcpRegression.id).candidates).toEqual([])
      expect(
        Number(f.db.prepare('SELECT count(*) FROM runs').pluck().get()),
      ).toBe(runsBeforeDcp)

      const boardBaseline = makeRun(f.db, f.pid, {
        title: '板卡基线',
        recipe: 'board',
        findings: [{ key: 'data', verdict: 'pass' }],
      })
      const boardRegression = f.r.create(f.pid, {
        title: 'board 不可用',
        baselineRunId: boardBaseline.runId,
        allowed: [],
      })
      const runsBeforeBoard = Number(
        f.db.prepare('SELECT count(*) FROM runs').pluck().get(),
      )
      const boardError = failure(() => f.r.rerun(boardRegression.id, {}))
      expect(boardError.statusCode).toBe(409)
      expect(boardError.message).toBe('HW-02 未授权，硬件适配器已关闭')
      expect(f.r.detail(boardRegression.id).candidates).toEqual([])
      expect(
        Number(f.db.prepare('SELECT count(*) FROM runs').pluck().get()),
      ).toBe(runsBeforeBoard)
    } finally {
      if (previousDev07 === undefined) delete process.env.FPE_ENABLE_DEV07
      else process.env.FPE_ENABLE_DEV07 = previousDev07
    }
  } finally {
    f.close()
  }
})

test('rerun of an asynchronous recipe records its running run as a pending candidate', () => {
  const f = synthetic()
  try {
    const baseline = makeRun(f.db, 'prj13', {
      title: '异步基线',
      goal: '复跑目标',
      recipe: 'arb3',
      findings: [{ key: 'simulation', verdict: 'pass' }],
    })
    const running = makeRun(f.db, 'prj13', {
      title: '异步基线 · 复跑',
      recipe: 'arb3',
      state: 'running',
      ended: false,
      evaluation: false,
    })
    const taskId = randomUUID()
    let added: any
    let plannedId: string | undefined
    let startedArgs: any
    const fakeTasks = {
      add: (draft: any) => {
        added = draft
        return { id: taskId }
      },
      plan: (id: string) => {
        plannedId = id
        return { digest: 'plan-digest' }
      },
      start: (id: string, digest: string) => {
        startedArgs = { id, digest }
        return { id: running.runId, project: 'prj13', kind: 'arb3' }
      },
    }
    const r = regress(f.db, f.dir, { tasks: fakeTasks as any })
    const regression = r.create('prj13', {
      title: '异步复跑回归',
      baselineRunId: baseline.runId,
      allowed: [],
    })
    const result = r.rerun(regression.id, {})
    expect(added).toEqual({
      projectId: 'prj13',
      title: '异步基线 · 复跑',
      goal: '复跑目标',
      recipe: 'arb3',
    })
    expect(plannedId).toBe(taskId)
    expect(startedArgs).toEqual({ id: taskId, digest: 'plan-digest' })
    expect(result).toEqual({
      runId: running.runId,
      taskId,
      label: `异步基线 · 复跑 · r1 · ${running.runId.slice(0, 8)}`,
    })
    const detail = r.detail(regression.id)
    expect(detail.candidates).toHaveLength(1)
    expect(detail.candidates[0]).toMatchObject({
      runId: running.runId,
      label: result.label,
      source: 'rerun',
      taskId: running.taskId,
      state: 'running',
      accepted: false,
      evaluationId: null,
      comparison: {
        status: 'pending',
        outcome: 'pending',
        reasons: [],
        allowedChanges: [],
        counts: {
          newFailure: 0,
          existingFailure: 0,
          recovered: 0,
          unchanged: 0,
          missingEvidence: 0,
        },
        checks: [],
      },
    })
    expect(failure(() => f.r.rerun(regression.id, {})).statusCode).toBe(503)
    expect(r.detail(regression.id).candidates).toHaveLength(1)
  } finally {
    f.close()
  }
})

test('local AMD RAG evaluation measures latency, recall excluding unavailable cases, workbench resources and persistence', async () => {
  const f = synthetic()
  try {
    const latencies: Record<string, number> = Object.fromEntries(
      amdTerms.map((term, index) => [term, (index + 1) * 10]),
    )
    let elapsed = 0
    let memoryCalls = 0
    const lookup = (async (_url: string, term: string) => {
      elapsed += latencies[term]
      switch (term) {
        case 'report_timing_summary':
          return [
            {
              exact: true,
              text: 'Report Timing Summary dialog: launch from Reports > Timing',
            },
          ]
        case 'report_cdc':
          throw Error(
            'DOC_LOCAL_UNAVAILABLE: local RAG endpoint is not running',
          )
        case 'report_drc':
          return [
            {
              exact: true,
              text: 'This exact card only mentions another tool.',
            },
          ]
        case 'create_clock':
          return [
            { exact: true, text: 'create_clock -period 8 [get_ports clk]' },
          ]
        case 'set_input_delay':
          return [
            {
              exact: true,
              text: 'SET_INPUT_DELAY -clock clk 2 [get_ports din]',
            },
          ]
        case 'UG903':
          return [{ exact: true, text: 'AMD UG903 user guide' }]
        case 'UG906':
          throw Error('ECONNREFUSED 127.0.0.1:8080')
        case 'UG949':
          return [{ exact: true, text: 'UG-949 design methodology' }]
        case 'report_clocks':
          return [{ exact: false, text: 'report_clocks' }]
        case 'check_timing':
          return []
        default:
          return []
      }
    }) as any
    const rag = ragEvaluations(f.db, {
      lookup,
      clock: () => elapsed,
      memory: () => {
        memoryCalls++
        return memoryCalls === 1
          ? { rss: 1000, heapUsed: 100 }
          : { rss: 1250, heapUsed: 180 }
      },
    })
    const result = await rag.evaluate()
    expect(result.dataset).toBe('amd-local-rag-v1')
    expect(typeof result.id).toBe('string')
    expect(typeof result.createdAt).toBe('string')
    expect(result.cases.map((item: any) => item.term)).toEqual([...amdTerms])
    expect(result.summary).toMatchObject({
      total: 10,
      hits: 5,
      unavailable: 2,
      recall: 5 / 8,
      avgLatencyMs: 55,
      maxLatencyMs: 100,
      p95LatencyMs: 100,
      warnings: ['DOC_LOCAL_UNAVAILABLE'],
    })
    expect(result.summary.recallDefinition).toContain('total - unavailable')
    const byTerm = Object.fromEntries(
      result.cases.map((item: any) => [item.term, item]),
    )
    expect(byTerm.report_timing_summary).toMatchObject({
      latencyMs: 10,
      cards: 1,
      exactCards: 1,
      hit: true,
      expected: 'report_timing_summary',
      warnings: [],
    })
    expect(byTerm.create_clock).toMatchObject({ hit: true, latencyMs: 40 })
    expect(byTerm.set_input_delay).toMatchObject({ hit: true, latencyMs: 50 })
    expect(byTerm.UG903).toMatchObject({ hit: true, latencyMs: 60 })
    expect(byTerm.UG949).toMatchObject({ hit: true, latencyMs: 80 })
    expect(byTerm.report_drc).toMatchObject({
      latencyMs: 30,
      cards: 1,
      exactCards: 1,
      hit: false,
      warnings: [],
    })
    expect(byTerm.report_clocks).toMatchObject({
      cards: 1,
      exactCards: 0,
      hit: false,
    })
    expect(byTerm.check_timing).toMatchObject({
      latencyMs: 100,
      cards: 0,
      exactCards: 0,
      hit: false,
    })
    expect(byTerm.report_cdc).toMatchObject({
      latencyMs: 20,
      cards: 0,
      exactCards: 0,
      hit: false,
      warnings: ['DOC_LOCAL_UNAVAILABLE'],
      error: 'DOC_LOCAL_UNAVAILABLE: local RAG endpoint is not running',
    })
    expect(byTerm.UG906).toMatchObject({
      latencyMs: 70,
      cards: 0,
      exactCards: 0,
      hit: false,
      warnings: ['DOC_LOCAL_UNAVAILABLE'],
      error: 'ECONNREFUSED 127.0.0.1:8080',
    })
    expect(memoryCalls).toBe(2)
    expect(result.resources).toEqual({
      rssBefore: 1000,
      rssAfter: 1250,
      rssDelta: 250,
      heapUsed: 180,
      note: expect.stringContaining('Node'),
    })
    expect(result.resources.note).toContain('不代表 AMD 本地部署进程')
    const stored = JSON.parse(
      f.db
        .prepare('SELECT result_json FROM rag_evaluations WHERE id=?')
        .pluck()
        .get(result.id) as string,
    )
    expect(stored).toEqual(result)
    expect(rag.list()).toEqual([result])

    // Default memory/clock path: all cases unavailable => recall is null, not 0.
    const offline = ragEvaluations(f.db, {
      lookup: (async () => {
        throw Error('down')
      }) as any,
    })
    const second = await offline.evaluate({ terms: ['UG903', 'UG906'] })
    expect(second.cases).toHaveLength(2)
    expect(second.summary).toMatchObject({
      total: 2,
      hits: 0,
      unavailable: 2,
      recall: null,
      warnings: ['DOC_LOCAL_UNAVAILABLE'],
    })
    expect(
      second.cases.every((item: any) => item.error === 'down' && !item.hit),
    ).toBe(true)
    expect(second.summary.avgLatencyMs).toBeGreaterThanOrEqual(0)
    expect(second.summary.p95LatencyMs).toBeGreaterThanOrEqual(
      second.summary.avgLatencyMs,
    )
    expect(second.summary.maxLatencyMs).toBeGreaterThanOrEqual(
      second.summary.p95LatencyMs,
    )
    expect(second.resources.rssBefore).toBeGreaterThan(0)
    expect(second.resources.rssAfter).toBeGreaterThan(0)
    expect(second.resources.rssDelta).toBe(
      second.resources.rssAfter - second.resources.rssBefore,
    )
    expect(second.resources.heapUsed).toBeGreaterThan(0)
    expect(typeof second.resources.note).toBe('string')
    expect(rag.list().map((item: any) => item.id)).toEqual([
      second.id,
      result.id,
    ])
    expect(
      Number(
        f.db.prepare('SELECT count(*) FROM rag_evaluations').pluck().get(),
      ),
    ).toBe(2)
    await expect(
      offline.evaluate({ terms: ['not-a-term' as any] }),
    ).rejects.toMatchObject({
      statusCode: 400,
    })
  } finally {
    f.close()
  }
})

test('HTTP regression, matrix and RAG routes use live source checks, strict contracts and idempotency', async () => {
  const files = filesFixture()
  const api = app(':memory:', {
    dir: files.data,
    projects: { prj13: files.xpr },
    route: { key: 'fake', model: 'm', endpoint: 'http://127.0.0.1:1' },
  })
  const baseHeaders = { 'x-fpe': 'local', 'x-fpe-action': 'user' }
  const post = (
    url: string,
    payload: object,
    key = randomUUID(),
    headers: Record<string, string> = baseHeaders,
  ) =>
    api.inject({
      method: 'POST',
      url: '/api/v1/' + url,
      headers: { ...headers, 'idempotency-key': key },
      payload,
    })
  const get = (url: string) =>
    api.inject({ url: '/api/v1/' + url, headers: baseHeaders })
  const runDiag = async (title: string) => {
    const created = await post('tasks', {
      projectId: 'prj13',
      title,
      goal: '核对工程',
      recipe: 'diag',
    })
    expect(created.statusCode).toBe(200)
    const taskId = created.json().data.id
    const planned = await get('tasks/' + taskId + '/plan')
    expect(planned.statusCode).toBe(200)
    const started = await post('tasks/' + taskId + '/start', {
      digest: planned.json().data.digest,
    })
    expect(started.statusCode).toBe(200)
    return { taskId, runId: started.json().data.id as string }
  }
  try {
    expect(
      (await api.inject({ url: '/api/v1/health', headers: baseHeaders })).json()
        .data.version,
    ).toBe(2)
    const emptyList = await get('regressions?project=prj13')
    expect(emptyList.statusCode).toBe(200)
    expect(emptyList.json().data).toEqual([])
    expect((await get('regressions')).statusCode).toBe(400)
    expect((await get('regressions?project=bad%20id')).statusCode).toBe(400)

    const baseline = await runDiag('HTTP 基线')
    const payload = {
      projectId: 'prj13',
      title: 'HTTP 回归',
      baselineRunId: baseline.runId,
      allowed: ['input'],
    }
    const key = randomUUID()
    expect(
      (
        await post('regressions', payload, randomUUID(), {
          'x-fpe': 'local',
        })
      ).statusCode,
    ).toBe(403)
    const created = await post('regressions', payload, key)
    expect(created.statusCode).toBe(200)
    const regressionId = created.json().data.id
    expect(typeof regressionId).toBe('string')
    const retried = await post('regressions', payload, key)
    expect(retried.statusCode).toBe(200)
    expect(retried.json()).toEqual(created.json())
    expect(
      (await post('regressions', { ...payload, title: '改过的标题' }, key))
        .statusCode,
    ).toBe(409)
    expect(
      (await post('regressions', { ...payload, checks: [] })).statusCode,
    ).toBe(400)
    expect(
      (await post('regressions', { ...payload, checks: ['not_a_finding'] }))
        .statusCode,
    ).toBe(400)
    expect(
      (await post('regressions', { ...payload, allowed: ['bogus'] }))
        .statusCode,
    ).toBe(400)
    expect(
      (await post('regressions', { ...payload, extra: true })).statusCode,
    ).toBe(400)
    const listed = await get('regressions?project=prj13')
    expect(listed.statusCode).toBe(200)
    expect(listed.json().data).toHaveLength(1)
    expect(listed.json().data[0]).toMatchObject({
      id: regressionId,
      projectId: 'prj13',
      title: 'HTTP 回归',
      baselineRunId: baseline.runId,
      baselineKind: 'diag',
      baselineLabel: 'HTTP 基线',
      candidateCount: 0,
    })
    expect((await get('regressions?project=prj6')).json().data).toEqual([])
    const detail = await get('regressions/' + regressionId)
    expect(detail.statusCode).toBe(200)
    expect(detail.json().data).toMatchObject({
      id: regressionId,
      projectId: 'prj13',
      baselineRunId: baseline.runId,
      allowed: ['input'],
      checks: ['constraints', 'identity'],
      candidates: [],
      matrix: null,
    })
    expect(detail.json().data.baseline.runId).toBe(baseline.runId)
    expect((await get('regressions/' + randomUUID())).statusCode).toBe(404)

    const candidateRun = await runDiag('HTTP 候选')
    const candidateKey = randomUUID()
    const added = await post(
      'regressions/' + regressionId + '/candidates',
      { runId: candidateRun.runId },
      candidateKey,
    )
    expect(added.statusCode).toBe(200)
    expect(added.json().data).toEqual({
      runId: candidateRun.runId,
      label: `HTTP 候选 · r1 · ${candidateRun.runId.slice(0, 8)}`,
    })
    expect(
      (
        await post('regressions/' + regressionId + '/candidates', {
          runId: baseline.runId,
        })
      ).statusCode,
    ).toBe(409)
    expect(
      (
        await post('regressions/' + regressionId + '/candidates', {
          runId: candidateRun.runId,
        })
      ).statusCode,
    ).toBe(409)
    expect(
      (
        await post('regressions/' + regressionId + '/candidates', {
          runId: candidateRun.runId,
          extra: true,
        })
      ).statusCode,
    ).toBe(400)
    const withCandidate = (await get('regressions/' + regressionId)).json().data
    expect(withCandidate.candidates).toHaveLength(1)
    expect(withCandidate.candidates[0].comparison.status).toBe('comparable')
    expect(withCandidate.candidates[0].comparison.outcome).toBe('unchanged')

    const rerun = await post('regressions/' + regressionId + '/rerun', {})
    expect(rerun.statusCode).toBe(200)
    expect(rerun.json().data).toMatchObject({
      runId: expect.any(String),
      taskId: expect.any(String),
      label: expect.stringContaining('HTTP 基线 · 复跑'),
    })
    const rerunId = rerun.json().data.runId
    const afterRerun = (await get('regressions/' + regressionId)).json().data
    expect(afterRerun.candidates).toHaveLength(2)
    const rerunCandidate = afterRerun.candidates.find(
      (candidate: any) => candidate.runId === rerunId,
    )
    expect(rerunCandidate).toMatchObject({ source: 'rerun', kind: 'diag' })
    expect(rerunCandidate.comparison.status).toBe('comparable')

    const matrixPayload = {
      rowLabel: '版本',
      colLabel: '观测',
      rows: [{ key: 'v1', label: 'V1' }],
      cols: [{ key: 'c1', label: 'C1' }],
      cells: [
        {
          row: 'v1',
          col: 'c1',
          runId: candidateRun.runId,
          note: 'HTTP 矩阵',
        },
      ],
    }
    const savedMatrix = await post(
      'regressions/' + regressionId + '/matrix',
      matrixPayload,
    )
    expect(savedMatrix.statusCode).toBe(200)
    expect(savedMatrix.json().data.cells[0]).toMatchObject({
      row: 'v1',
      col: 'c1',
      runId: candidateRun.runId,
      missing: false,
      note: 'HTTP 矩阵',
    })
    expect(savedMatrix.json().data.cells[0].observation.evaluationId).toBe(
      withCandidate.candidates[0].evaluationId,
    )
    expect(savedMatrix.json().data.missing).toEqual([])
    expect(savedMatrix.json().data.cannotConclude).toEqual([])
    expect(
      (
        await post('regressions/' + regressionId + '/matrix', {
          ...matrixPayload,
          cells: [{ row: 'unknown', col: 'c1', runId: candidateRun.runId }],
        })
      ).statusCode,
    ).toBe(400)
    expect(
      (await get('regressions/' + regressionId)).json().data.matrix,
    ).toEqual(savedMatrix.json().data)

    const largeRows = Array.from({ length: 8 }, (_, index) => ({
      key: 'row_' + (index + 1),
      label: '行' + (index + 1),
    }))
    const largeCols = Array.from({ length: 8 }, (_, index) => ({
      key: 'col_' + (index + 1),
      label: '列' + (index + 1),
    }))
    const largeMatrix = {
      rowLabel: '大矩阵',
      colLabel: '备注',
      rows: largeRows,
      cols: largeCols,
      cells: largeRows.flatMap((row) =>
        largeCols.map((col) => ({
          row: row.key,
          col: col.key,
          note: 'n'.repeat(2000),
        })),
      ),
    }
    const largeSaved = await post(
      'regressions/' + regressionId + '/matrix',
      largeMatrix,
      randomUUID(),
    )
    expect(largeSaved.statusCode).toBe(200)
    expect(largeSaved.json().data.cells).toHaveLength(64)

    const emptyRag = await get('rag-evals')
    expect(emptyRag.statusCode).toBe(200)
    expect(emptyRag.json().data).toEqual([])
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline test')
    })
    try {
      const ragKey = randomUUID()
      const first = await post('rag-evals', {}, ragKey)
      expect(first.statusCode).toBe(200)
      const result = first.json().data
      expect(result.cases).toHaveLength(10)
      expect(result.summary).toMatchObject({
        total: 10,
        hits: 0,
        unavailable: 10,
        recall: null,
      })
      expect(result.summary.warnings).toContain('DOC_LOCAL_UNAVAILABLE')
      expect(result.resources.rssDelta).toBe(
        result.resources.rssAfter - result.resources.rssBefore,
      )
      const retryRag = await post('rag-evals', {}, ragKey)
      expect(retryRag.statusCode).toBe(200)
      expect(retryRag.json()).toEqual(first.json())
      const ragList = await get('rag-evals')
      expect(ragList.statusCode).toBe(200)
      expect(ragList.json().data).toHaveLength(1)
      expect(ragList.json().data[0].id).toBe(result.id)
      expect(
        (await post('rag-evals', { terms: ['not-a-term'] }, randomUUID()))
          .statusCode,
      ).toBe(400)
      expect(
        (
          await post('rag-evals', {}, randomUUID(), {
            'x-fpe': 'local',
          })
        ).statusCode,
      ).toBe(403)
    } finally {
      vi.unstubAllGlobals()
    }
  } finally {
    vi.unstubAllGlobals()
    await api.close()
    files.close()
  }
})

test('part-only condition changes are incomparable unless board is allowed; empty-finding baselines are rejected', () => {
  const f = synthetic()
  try {
    const baseline = makeRun(f.db, 'prj13', {
      title: '器件基线',
      binding: { part: 'xcku060-a' },
    })
    const candidate = makeRun(f.db, 'prj13', {
      title: '器件候选',
      binding: { part: 'xcku060-b' },
    })
    const reason = {
      key: 'board',
      label: '板卡条件',
      baseline: '不适用 · 器件 xcku060-a',
      candidate: '不适用 · 器件 xcku060-b',
    }

    const fixed = f.r.create('prj13', {
      title: '器件固定',
      baselineRunId: baseline.runId,
      allowed: [],
      checks: ['identity'],
    })
    f.r.addCandidate(fixed.id, { runId: candidate.runId })
    const fixedComparison = f.r.detail(fixed.id).candidates[0].comparison
    expect(fixedComparison.status).toBe('incomparable')
    expect(fixedComparison.reasons).toEqual([reason])
    expect(fixedComparison.allowedChanges).toEqual([])

    const allowed = f.r.create('prj13', {
      title: '器件允许变化',
      baselineRunId: baseline.runId,
      allowed: ['board'],
      checks: ['identity'],
    })
    f.r.addCandidate(allowed.id, { runId: candidate.runId })
    const allowedComparison = f.r.detail(allowed.id).candidates[0].comparison
    expect(allowedComparison.status).toBe('comparable')
    expect(allowedComparison.reasons).toEqual([])
    expect(allowedComparison.allowedChanges).toEqual([reason])

    const empty = makeRun(f.db, 'prj13', {
      title: '空基线',
      findings: [],
    })
    const rejected = failure(() =>
      f.r.create('prj13', {
        title: '空检查项回归',
        baselineRunId: empty.runId,
        allowed: [],
      }),
    )
    expect(rejected.statusCode).toBe(400)
    expect(rejected.message).toContain('没有可比较的检查项')
  } finally {
    f.close()
  }
})
