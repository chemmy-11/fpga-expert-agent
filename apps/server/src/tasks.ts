import { join, basename, resolve } from 'node:path'
import {
  openSync,
  readSync,
  closeSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  existsSync,
  readFileSync,
  copyFileSync,
  statSync,
  writeFileSync,
  readdirSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { recipe, draft } from '../../../packages/contracts/src/index.ts'
import {
  inspect,
  scrub,
  type Finding,
} from '../../../packages/runner/src/verify.ts'
import {
  sha,
  digest,
  inputs,
  recipeHash,
  snapshotInputs,
} from '../../../packages/runner/src/recipe.ts'
import { ledger, now } from '../../../packages/runner/src/ledger.ts'
import { WorkspaceError, type Workspace } from './workspace.ts'
import { bundles } from './skills.ts'
import { create } from './mock.ts'

const rules = {
  diag: ['identity', 'constraints'],
  arb3: ['simulation', 'negative_control'],
  dcp: [
    'synthesis',
    'timing',
    'route',
    'check',
    'drc',
    'cdc',
    'rpt_impl_clocks',
    'rpt_impl_util',
    'artifacts',
  ],
  board: ['identity', 'grant', 'data'],
}
const conflict = (m = '任务已变化，请刷新后重试'): never => {
  throw new WorkspaceError(m, 409)
}
const hash = (v: unknown) => sha(JSON.stringify(v))
const readJson = (s: string) => JSON.parse(s)
export function tasks(
  db: Database.Database,
  ws: Workspace,
  dir: string,
  session = (p: string, m: 'build') => create(db, p, m),
) {
  const skills = bundles(db, dir),
    queue = ledger(dir),
    store = join(dir, 'store', 'sha256')
  mkdirSync(store, { recursive: true })
  const one = (sql: string, ...args: any[]) =>
    db.prepare(sql).get(...args) as any
  const all = (sql: string, ...args: any[]) =>
    db.prepare(sql).all(...args) as any[]
  const sql = (s: string, ...args: any[]) => db.prepare(s).run(...args)
  const jobDir = (id: string) => join(dir, 'jobs', id)
  const task = (tid: string) =>
    one(
      'select t.*,r.spec_json,r.sha from tasks t join task_revisions r on r.task_id=t.id and t.revision=r.revision where t.id=?',
      tid,
    ) ?? conflict()
  const audit = (what: string, id: string, detail: any) => {
    const at = now(),
      body = JSON.stringify(detail)
    sql(
      "insert into audit_events values(?,'local',?,?,'recorded',?,?)",
      randomUUID(),
      what,
      id,
      body,
      at,
    )
    sql(
      "insert into events(workspace_id,topic,entity_id,payload_json,created_at) values('demo',?,?,?,?)",
      what,
      id,
      JSON.stringify({ id }),
      at,
    )
  }
  function add(data: z.infer<typeof draft>, taskId?: string) {
    return db
      .transaction(() => {
        const tid = taskId ?? randomUUID(),
          t = taskId ? task(taskId) : null
        if (
          t &&
          (t.project_id !== data.projectId ||
            !['draft', 'review', 'waiting'].includes(t.status))
        )
          conflict()
        const revision = (t?.revision ?? 0) + 1
        const spec = {
          ...data,
          budget: { jobs: 1, activeMinutes: data.recipe === 'dcp' ? 180 : 15 },
          criteria: rules[data.recipe],
        }
        if (!t)
          sql(
            "insert into tasks values(?,?,NULL,?,'draft',1,1,NULL,?)",
            tid,
            data.projectId,
            data.title,
            now(),
          )
        else
          sql(
            "update tasks set revision=?,version=version+1,title=?,status='draft',updated_at=? where id=?",
            revision,
            data.title,
            now(),
            tid,
          )
        sql(
          'insert into task_revisions values(?,?,?,?,?,?,?)',
          tid,
          revision,
          data.recipe === 'arb3' || data.recipe === 'dcp'
            ? 'build'
            : data.recipe,
          data.goal,
          JSON.stringify(spec),
          hash(spec),
          now(),
        )
        for (const key of spec.criteria)
          sql(
            "insert into criteria values(?,?,?,?,'{}',1)",
            tid,
            revision,
            key,
            key + '.v1',
          )
        audit('task.draft', tid, { revision })
        return { id: tid }
      })
      .immediate()
  }
  function plan(tid: string) {
    const t = task(tid),
      spec = readJson(t.spec_json),
      kind = spec.recipe as z.infer<typeof recipe>
    if (
      !['draft', 'review', 'waiting'].includes(t.status) ||
      hash(spec) !== t.sha
    )
      conflict()
    if (kind === 'dcp' && process.env.FPE_ENABLE_DEV07 !== '1')
      return conflict(
        'DEV-07 留待实测。仅当工作台和 runner 同时启用 FPE_ENABLE_DEV07=1 时可运行',
      )
    if (kind === 'board') return conflict('HW-02 未授权，硬件适配器已关闭')
    const cat = ws.catalog(t.project_id)
    if (
      kind !== 'diag' &&
      (t.project_id !== 'prj13' ||
        cat.parsed.top !== 'aurora_mem_bridge' ||
        cat.parsed.part !== 'xcku060-ffva1156-2-i')
    )
      return conflict('当前工程没有已审核的执行配方')
    const binding = {
      recipeHash,
      skills: skills.active(),
      tid,
      version: t.version,
      revision: t.revision,
      spec: t.sha,
      kind,
      input:
        kind === 'diag' ? hash(ws.describe(t.project_id)) : hash(inputs(kind)),
      project: t.project_id,
      budget: spec.budget,
      part: cat.parsed.part,
      board: kind === 'dcp' ? 'A · 仅构建' : undefined,
    }
    return { binding, digest: hash(binding) }
  }
  function start(tid: string, approved: string) {
    const result = db
      .transaction(() => {
        const { binding: b, digest } = plan(tid)
        if (approved !== digest) conflict()
        if (
          b.kind !== 'diag' &&
          one(
            "select 1 from jobs j join runs r on r.id=j.run_id where r.task_id=? and j.state='unknown'",
            tid,
          )
        )
          conflict('上轮作业身份未知，禁止自动重试')
        if (b.kind !== 'diag')
          snapshotInputs(b.kind, join(dir, 'runner', 'frozen'))
        const sid = session(b.project, 'build'),
          rid = randomUUID(),
          pid = randomUUID(),
          time = now(),
          snap = randomUUID()
        sql(
          "insert into runs values(?,?,?,?,'running',NULL,NULL,?,?,1,?,NULL)",
          rid,
          sid,
          tid,
          b.revision,
          JSON.stringify(b),
          JSON.stringify(b.budget),
          time,
        )
        sql(
          "insert into plans values(?,?,?,?,'approved',?)",
          pid,
          rid,
          digest,
          JSON.stringify(b),
          time,
        )
        sql(
          "insert into snapshots values(?,?,'queue',?,?,?)",
          snap,
          rid,
          b.input,
          digest,
          time,
        )
        sql(
          "update tasks set status='running',version=version+1,updated_at=? where id=?",
          time,
          tid,
        )
        audit('run.approved', rid, b)
        const jid = randomUUID().replaceAll('-', '').slice(0, 16)
        sql(
          "insert into jobs values(?,?,?,?,NULL,?,1,?,?,?,'queued',0,NULL,NULL,?,NULL)",
          jid,
          rid,
          pid,
          snap,
          b.kind,
          b.kind,
          JSON.stringify(b),
          digest,
          time,
        )
        return { id: rid, jid, kind: b.kind, project: b.project }
      })
      .immediate()
    dispatch()
    return result
  }
  function retain(
    run: string,
    jid: string,
    input: string,
    name: string,
    data: string | Buffer,
    isFile = false,
  ) {
    const h = isFile ? digest(String(data)) : sha(data)
    const path = join(store, h)
    if (!existsSync(path)) {
      if (isFile) copyFileSync(String(data), path)
      else writeFileSync(path, data, { flag: 'wx', flush: true })
    }
    if (digest(path) !== h) return conflict('证据摘要不匹配')
    sql(
      "insert or ignore into blobs values(?,?,?,1,'ok',?)",
      h,
      statSync(path).size,
      h,
      now(),
    )
    const id = randomUUID()
    sql(
      "insert into artifacts values(?,?,?,'job',NULL,?,?,?,'{}',?)",
      id,
      run,
      jid,
      name,
      h,
      input,
      now(),
    )
    return id
  }
  function evaluate(job: any) {
    const rid = job.run_id,
      jid = job.id,
      b = readJson(job.spec_json)
    const refs = new Map<string, string>()
    let findings: Finding[] = []
    const runner = queue.get(jid)
    if (job.kind === 'diag') {
      const cat = ws.describe(b.project)
      if (hash(cat) !== b.input) conflict('XPR 已改变')
      const data = { preview: cat.preview, inputs: cat.entries, xdc: cat.xdc }
      refs.set(
        'diagnosis',
        retain(rid, jid, b.input, 'diagnosis', JSON.stringify(data, null, 2)),
      )
      const xdc = cat.xdc.filter((f) => f.set === cat.parsed.constraints)
      findings = [
        {
          key: 'identity',
          verdict: cat.parsed.part && cat.parsed.top ? 'pass' : 'insufficient',
          reason: cat.preview.text,
          file: 'diagnosis',
          line: 1,
        },
        {
          key: 'constraints',
          verdict:
            xdc.length &&
            xdc.length ===
              cat.entries.filter(
                (e) =>
                  e.set === cat.parsed.constraints && /\.xdc$/i.test(e.rel),
              ).length &&
            xdc.every((f) => f.commands.length && !f.issues.length)
              ? 'pass'
              : 'insufficient',
          reason:
            '仅静态解析，未证明时序覆盖。' +
            xdc.map((f) => f.rel + ' ' + f.commands.length + ' 条').join(', '),
          file: 'diagnosis',
          line: 1,
        },
      ]
    } else {
      const record = inspect(jobDir(jid), runner)
      findings = record.findings
      for (const [name, h] of Object.entries(record.evidence)) {
        const p = join(jobDir(jid), name)
        if (digest(p) !== h) conflict('作业采集时发生变化')
        refs.set(basename(name), retain(rid, jid, b.input, name, p, true))
      }
    }
    const ev = randomUUID(),
      at = now()
    const artifacts = all(
      'select id,sha,kind from artifacts where run_id=? order by id',
      rid,
    )
    const evidence = hash(artifacts),
      rulesSha = hash(rules[b.kind as keyof typeof rules]),
      review = hash({ ev, rid, evidence, rulesSha, findings, b })
    sql(
      'insert into evaluations values(?,?,?,?,?,?)',
      ev,
      rid,
      evidence,
      rulesSha,
      review,
      at,
    )
    for (const f of findings) {
      sql(
        'insert into findings values(?,?,?,?,?,?)',
        ev,
        f.key,
        f.key + '.v1',
        f.verdict,
        f.reason,
        JSON.stringify(f),
      )
      const aid = refs.get(basename(f.file))
      if (aid)
        sql(
          'insert into finding_refs values(?,?,?,?)',
          ev,
          f.key,
          aid,
          'L' + f.line,
        )
    }
    finish(
      job,
      'succeeded',
      findings.some((f) => ['fail', 'insufficient'].includes(f.verdict))
        ? 'waiting'
        : 'review',
    )
    audit('run.evaluated', rid, { ev, review })
  }
  function finish(job: any, state: string, status: string, reason = '') {
    const time = now()
    sql(
      'update jobs set state=?,reason=?,ended_at=? where id=?',
      state,
      reason,
      time,
      job.id,
    )
    sql(
      'update runs set state=?,reason=?,ended_at=? where id=?',
      status,
      reason,
      time,
      job.run_id,
    )
    sql(
      'update tasks set status=?,version=version+1,reason=?,updated_at=? where id=(select task_id from runs where id=?)',
      status,
      reason,
      time,
      job.run_id,
    )
  }
  function dispatch() {
    for (const j of all('select * from jobs where ended_at is null')) {
      try {
        if (
          hash(readJson(j.spec_json)) !== j.spec_sha ||
          readJson(j.spec_json).kind !== j.kind
        )
          conflict('Job 规格变化')
        if (j.kind === 'diag') {
          db.transaction(() => evaluate(j)).immediate()
          continue
        }
        if (!queue.get(j.id) && readJson(j.spec_json).recipeHash !== recipeHash)
          conflict('配方已更新，请重新审批')
        const r = queue.get(j.id) ?? queue.submit(j.id, j.kind)
        if (r.state === 'succeeded')
          db.transaction(() => evaluate(j)).immediate()
        else if (['cancelled', 'failed', 'unknown'].includes(r.state))
          db.transaction(() => finish(j, r.state, 'waiting', scrub(r.reason)))()
        else
          sql(
            'update jobs set state=?,receipt_json=? where id=?',
            r.state,
            JSON.stringify(r),
            j.id,
          )
      } catch (e: any) {
        db.transaction(() => finish(j, 'failed', 'waiting', scrub(e.message)))()
      }
    }
  }
  const artifacts = (rid: string) =>
    all('select id,sha,kind from artifacts where run_id=? order by id', rid)
  function reviewHash(ev: any) {
    const rid = ev.run_id,
      b = readJson(
        one('select binding_json from runs where id=?', rid).binding_json,
      )
    const rows = all(
      'select * from findings where evaluation_id=? order by rowid',
      ev.id,
    )
    const findings = rows.map((f) => {
      const detail = readJson(f.detail_json)
      if (
        detail.verdict !== f.verdict ||
        detail.key !== f.key ||
        detail.reason !== f.reason_code ||
        f.rule !== f.key + '.v1'
      )
        conflict('判据记录发生变化')
      const links = all(
        'select a.run_id,a.kind,x.locator,a.input_digest from finding_refs x join artifacts a on x.artifact_id=a.id where x.evaluation_id=? and x.key=?',
        ev.id,
        f.key,
      )
      if (
        f.verdict !== 'fail' &&
        (links.length !== 1 ||
          links[0].run_id !== rid ||
          basename(links[0].kind) !== basename(detail.file) ||
          links[0].locator !== 'L' + detail.line ||
          links[0].input_digest !== b.input)
      )
        conflict('证据引用已变化')
      return detail
    })
    const decisions = all(
      'select * from manual_decisions where evaluation_id=? order by rowid',
      ev.id,
    )
    return hash({
      ev: ev.id,
      rid,
      evidence: ev.evidence_sha,
      rulesSha: ev.rules_sha,
      findings,
      b,
      ...(decisions.length ? { decisions } : {}),
    })
  }
  function check(ev: any) {
    if (reviewHash(ev) !== ev.review_sha) conflict('评估已变化')

    const a = artifacts(ev.run_id)
    if (
      !a.length ||
      hash(a) !== ev.evidence_sha ||
      a.some(
        (f) =>
          !existsSync(join(store, f.sha)) ||
          digest(join(store, f.sha)) !== f.sha,
      )
    ) {
      audit('evidence.damaged', ev.run_id, { evaluation: ev.id })
      conflict('证据缺失或已改变')
    }
    return a
  }
  function manual(
    tid: string,
    p: {
      run: string
      eval: string
      key: string
      review: string
      version: number
      note: string
      pass: boolean
    },
  ) {
    const ev = one(
      'select * from evaluations where id=? and run_id=?',
      p.eval,
      p.run,
    )
    if (!ev || ev.review_sha !== p.review) return conflict()
    check(ev)
    return db
      .transaction(() => {
        const t = task(tid)
        if (
          t.version !== p.version ||
          t.status !== 'review' ||
          one(
            'select id from runs where task_id=? and revision=? order by rowid desc limit 1',
            tid,
            t.revision,
          )?.id !== p.run ||
          one(
            'select id from evaluations where run_id=? order by rowid desc limit 1',
            p.run,
          )?.id !== p.eval ||
          one('select review_sha from evaluations where id=?', p.eval)
            ?.review_sha !== p.review
        )
          conflict()
        if (
          !one(
            "select 1 from findings where evaluation_id=? and key=? and verdict='pending_manual'",
            p.eval,
            p.key,
          ) ||
          one(
            'select 1 from manual_decisions where evaluation_id=? and key=?',
            p.eval,
            p.key,
          )
        )
          conflict('该项不允许人工处理')
        sql(
          "insert into manual_decisions values(?,?,?,'local',?,?,?,?)",
          randomUUID(),
          p.eval,
          p.key,
          p.pass ? 'pass' : 'fail',
          ev.evidence_sha,
          p.note,
          now(),
        )
        sql(
          'update evaluations set review_sha=? where id=?',
          reviewHash(ev),
          p.eval,
        )
        sql(
          'update tasks set version=version+1,status=?,updated_at=? where id=?',
          p.pass ? 'review' : 'waiting',
          now(),
          tid,
        )
        audit('finding.reviewed', p.eval, { key: p.key, pass: p.pass })
        return { id: p.eval }
      })
      .immediate()
  }
  function accept(
    tid: string,
    p: {
      run: string
      eval: string
      review: string
      version: number
      note: string
    },
  ) {
    const ev = one(
      'select * from evaluations where id=? and run_id=?',
      p.eval,
      p.run,
    )
    if (!ev || ev.review_sha !== p.review) return conflict()
    check(ev)
    return db
      .transaction(() => {
        const t = task(tid),
          r = one(
            "select * from runs where id=? and task_id=? and revision=? and state='review' and ended_at is not null",
            p.run,
            tid,
            t.revision,
          )
        if (
          t.status !== 'review' ||
          t.version !== p.version ||
          !r ||
          one(
            'select id from runs where task_id=? order by rowid desc limit 1',
            tid,
          )?.id !== r.id ||
          one(
            'select id from evaluations where run_id=? order by rowid desc limit 1',
            r.id,
          )?.id !== p.eval
        )
          conflict()
        if (
          hash(readJson(t.spec_json)) !== t.sha ||
          ev.rules_sha !== hash(readJson(t.spec_json).criteria) ||
          reviewHash(ev) !== p.review
        )
          conflict()
        const wanted = all(
          'select key from criteria where task_id=? and revision=? and required=1',
          tid,
          t.revision,
        )
        const got = all(
          'select f.*,a.run_id from findings f left join finding_refs x on x.evaluation_id=f.evaluation_id and x.key=f.key left join artifacts a on a.id=x.artifact_id where f.evaluation_id=?',
          ev.id,
        )
        if (
          !wanted.length ||
          wanted.length !== got.length ||
          hash(wanted.map((x) => x.key).sort()) !==
            hash([...readJson(t.spec_json).criteria].sort()) ||
          wanted.some(
            (w) =>
              got.filter(
                (f) =>
                  f.key === w.key &&
                  (f.verdict === 'pass' ||
                    (f.verdict === 'pending_manual' &&
                      one(
                        "select 1 from manual_decisions where evaluation_id=? and key=? and decision='pass' and evidence_sha=?",
                        ev.id,
                        f.key,
                        ev.evidence_sha,
                      ))) &&
                  f.run_id === r.id,
              ).length !== 1,
          )
        )
          conflict('存在未通过、待人工核查或跨轮证据')
        sql(
          "insert into acceptances values(?,?,?,?,?,'local',?,?)",
          tid,
          t.revision,
          p.run,
          p.eval,
          p.review,
          p.note,
          now(),
        )
        sql(
          "update tasks set status='done',version=version+1,updated_at=? where id=?",
          now(),
          tid,
        )
        audit('task.accepted', tid, { run: p.run, eval: p.eval })
        return { id: tid }
      })
      .immediate()
  }
  function list(project: string) {
    return all(
      'select * from tasks where project_id=? order by updated_at desc',
      project,
    ).map((t) => ({
      ...t,
      spec: readJson(task(t.id).spec_json),
      runs: all(
        'select r.id,r.revision,r.state,r.started_at,j.id job,j.kind,j.state jobState,j.reason,e.id evaluation,e.review_sha review from runs r join jobs j on j.run_id=r.id left join evaluations e on e.run_id=r.id where r.task_id=? order by r.rowid desc',
        t.id,
      ).map((r) => ({
        ...r,
        findings: all(
          'select f.detail_json,d.decision from findings f left join manual_decisions d on d.evaluation_id=f.evaluation_id and d.key=f.key where f.evaluation_id=?',
          r.evaluation,
        ).map((f) => ({ ...readJson(f.detail_json), decision: f.decision })),
        artifacts: artifacts(r.id),
      })),
    }))
  }
  function log(jid: string, name?: string) {
    const row = queue.get(jid)
    if (!row) throw new WorkspaceError('作业不存在', 404)
    const dir = jobDir(jid)
    const files = existsSync(dir)
      ? readdirSync(dir).filter((n) => /^[a-z_]+\.log$/.test(n))
      : []
    const selected =
      name ??
      (files.includes(row.stage + '.log') ? row.stage + '.log' : files.at(-1))
    if (selected && !files.includes(selected)) conflict()
    let text = '',
      size = 0
    if (selected) {
      const path = join(dir, selected)
      const stat = lstatSync(path)
      if (
        !stat.isFile() ||
        realpathSync.native(path).toLowerCase() !== resolve(path).toLowerCase()
      )
        conflict('日志路径已变化')
      size = stat.size
      const fd = openSync(path, 'r')
      try {
        const data = Buffer.alloc(Math.min(size, 65536))
        const n = readSync(fd, data, 0, data.length, size - data.length)
        text = scrub(
          data
            .subarray(0, n)
            .toString('utf8')
            .replace(size > data.length ? /^[^\n]*\n/ : /^$/, ''),
        )
      } finally {
        closeSync(fd)
      }
    }
    const { nonce, digest, ...summary } = row
    return { row: summary, files, selected, text, size }
  }
  function exportJob(jid: string, review: string) {
    const row = queue.get(jid)
    if (row?.state !== 'succeeded') return conflict('作业未完成')
    const record = inspect(jobDir(jid), row)
    if (
      review !== record.review ||
      record.findings.some((f) => f.key === 'integrity')
    )
      return conflict('收据或产物已变化')
    const manifest = JSON.stringify(
      {
        job: jid,
        kind: row.kind,
        accepted: false,
        review,
        findings: record.findings,
        evidence: Object.entries(record.evidence).map(([file, sha]) => ({
          file,
          sha,
        })),
      },
      null,
      2,
    )
    const out = join(dir, 'exports', jid)
    mkdirSync(out, { recursive: true })
    const key = sha(manifest),
      file = join(out, key + '.json')
    if (!existsSync(file))
      writeFileSync(file, manifest, { flag: 'wx', flush: true })
    if (digest(file) !== key) conflict('导出清单变化')
    audit('job.exported', jid, { review, key })
    return { path: file, sha: key }
  }
  function exportRun(rid: string) {
    const ev = one(
      'select * from evaluations where run_id=? order by rowid desc limit 1',
      rid,
    )
    if (!ev) return conflict()
    const files = check(ev)
    const report = {
      run: rid,
      review: ev.review_sha,
      evidence: files.map(({ sha, kind }) => ({ sha, kind })),
      rules: ev.rules_sha,
      findings: all(
        'select f.key,f.verdict,f.rule,x.locator,a.sha,d.decision from findings f left join finding_refs x on x.evaluation_id=f.evaluation_id and x.key=f.key left join artifacts a on a.id=x.artifact_id left join manual_decisions d on d.evaluation_id=f.evaluation_id and d.key=f.key where f.evaluation_id=? order by f.key',
        ev.id,
      ),
      accepted: !!one('select 1 from acceptances where run_id=?', rid),
    }
    const manifest = JSON.stringify(report, null, 2),
      key = sha(manifest)
    const path = join(dir, 'exports', rid)
    mkdirSync(path, { recursive: true })
    const output = join(path, key + '.json')
    if (!existsSync(output)) writeFileSync(output, manifest, { flag: 'wx' })
    if (digest(output) !== key) return conflict('导出包已变化')
    return { path: output, sha: key, report }
  }
  return {
    skills,
    exportJob,
    manual,
    add,
    plan,
    start,
    list,
    accept,
    exportRun,
    log,
    dispatch,
    queue,
    close: () => queue.db.close(),
  }
}
