import { test, expect } from 'vitest'
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import iconv from 'iconv-lite'
import { openDatabase } from '../../packages/db/src/index.ts'
import { app } from '../../apps/server/src/app.ts'
import { seed, create } from '../../apps/server/src/mock.ts'
import { workspace } from '../../apps/server/src/workspace.ts'
import { edits } from '../../apps/server/src/changes.ts'
import { knowledge } from '../../apps/server/src/kb.ts'
import { amd } from '../../apps/server/src/amd.ts'
import { tasks } from '../../apps/server/src/tasks.ts'
import { ledger } from '../../packages/runner/src/ledger.ts'
import { sha } from '../../packages/runner/src/recipe.ts'
import {
  sim,
  timing,
  scrub,
  checkBoard,
} from '../../packages/runner/src/verify.ts'
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-test-')),
    root = join(dir, 'proj'),
    data = join(dir, 'data')
  mkdirSync(root)
  const xpr = join(root, 'test.xpr')
  writeFileSync(
    xpr,
    '<Project><Option Name="Part" Val="test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="top"/><File Path="$PPRDIR/top.v"/></FileSet><FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet></Project>',
  )
  writeFileSync(
    join(root, 'clock.xdc'),
    'create_clock -period 8 [get_ports clk]',
  )
  const rtl = join(root, 'top.v'),
    before = iconv.encode(
      '// 用户未提交内容\r\nmodule top; endmodule\r\n',
      'gbk',
    )
  writeFileSync(rtl, before)
  const db = openDatabase(':memory:')
  seed(db)
  const ws = workspace(db, { dir: data, projects: {} })
  const pid = ws.create({
    name: 'test',
    root,
    xpr: 'test.xpr',
    encoding: 'gbk',
    localOnly: true,
    editable: true,
  })
  const file = { mountId: ws.catalog(pid).entries[1].mountId, rel: 'top.v' }
  const close = () => {
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
  return { db, ws, pid, rtl, xpr, file, before, data, close }
}
test('approved GBK edit, byte exact undo and stale external edit', () => {
  const f = fixture()
  try {
    const { pid, db, ws, data, file, before, rtl } = f
    const editor = edits(db, ws, data)
    const input = {
      projectId: pid,
      sessionId: create(db, pid, 'build'),
      file,
      text: '// 修改\nmodule top; endmodule\n',
      expected: sha(before),
    }
    expect(() =>
      editor.propose({ ...input, sessionId: create(db, pid, 'chat') }),
    ).toThrow()
    const patch = editor.propose(input)
    expect(patch.patch).toContain('修改')
    expect(() => editor.apply(patch.change, 'old', true)).toThrow()
    editor.apply(patch.change, patch.digest, true)
    const undo = editor.propose({
      ...input,
      text: undefined,
      undoOf: patch.change,
      expected: sha(readFileSync(rtl)),
    })
    editor.apply(undo.change, undo.digest, true)
    expect(readFileSync(rtl)).toEqual(before)
    const again = editor.propose(input)
    writeFileSync(rtl, 'external')
    expect(() => editor.apply(again.change, again.digest, true)).toThrow()
    expect(readFileSync(rtl, 'utf8')).toBe('external')
  } finally {
    f.close()
  }
})
test('revision-bound diagnostic acceptance, duplicate, missing evidence and export tamper', () => {
  const f = fixture(),
    t = tasks(f.db, f.ws, f.data)
  try {
    const input = {
      title: 'Review',
      projectId: f.pid,
      recipe: 'diag' as const,
      goal: 'verify',
    }
    const tid = t.add(input).id
    const stale = t.plan(tid)
    t.add(input, tid)
    expect(() => t.start(tid, stale.digest)).toThrow()
    t.start(tid, t.plan(tid).digest)
    const task = t.list(f.pid)[0],
      r = task.runs[0]
    expect(task.status).toBe('review')
    const a = {
      run: r.id,
      eval: r.evaluation,
      review: r.review,
      version: task.version,
      note: '核对完成',
    }
    expect(() => t.accept(tid, { ...a, eval: randomUUID() })).toThrow()
    expect(() => t.accept(tid, { ...a, version: 0 })).toThrow()
    t.accept(tid, a)
    expect(() => t.accept(tid, a)).toThrow()
    const result = t.exportRun(r.id)
    expect(result.report.accepted).toBe(true)
    writeFileSync(result.path, 'altered')
    expect(() => t.exportRun(r.id)).toThrow()
    const other = t.add(input).id
    t.start(other, t.plan(other).digest)
    const x = t.list(f.pid).find((v: any) => v.id === other),
      attempt = x.runs[0]
    writeFileSync(
      join(f.data, 'store', 'sha256', attempt.artifacts[0].sha),
      'tampered',
    )
    expect(() =>
      t.accept(other, {
        ...a,
        run: attempt.id,
        eval: attempt.evaluation,
        version: x.version,
        review: attempt.review,
      }),
    ).toThrow()
  } finally {
    t.close()
    f.close()
  }
})
test('two independent ledgers submit, claim and cancel exactly once', () => {
  const f = fixture(),
    a = ledger(f.data),
    b = ledger(f.data)
  try {
    const id = randomUUID()
    a.submit(id, 'arb3')
    b.submit(id, 'arb3')
    expect(() => b.submit(id, 'dcp')).toThrow()
    expect(a.claim().id).toBe(id)
    expect(b.claim()).toBeUndefined()
    b.cancel(id)
    expect(a.get(id).state).toBe('cancelling')
    const next = randomUUID()
    a.submit(next, 'dcp')
    b.cancel(next)
    expect(a.claim()).toBeUndefined()
  } finally {
    a.db.close()
    b.db.close()
    f.close()
  }
})
test('negative control requires the designated error, timing requires post-route coverage', () => {
  const finish = '\n$finish called\nINFO: [Common] Exiting xsim'
  expect(sim('ARB3_TB: FAIL (timeout)' + finish, true).verdict).toBe('fail')
  expect(
    sim('[FPE_ROUTE] B lane=0 AW=1 B=1\nARB3_TB: FAIL' + finish, true).verdict,
  ).toBe('pass')
  expect(
    sim(
      '[ERROR] Bad\n[FPE_ROUTE] B lane=0 AW=1 B=1\nARB3_TB: FAIL' + finish,
      true,
    ).verdict,
  ).toBe('fail')
  const hdr =
    'Vivado v.2023.1\nDesign State : Physopt postRoute\nDesign : aurora_mem_bridge\nDevice : xcku060-ffva1156\nDesign Timing Summary\nWNS(ns) TNS(ns) WHS(ns) THS(ns) WPWS(ns) TPWS(ns)\n----\n'
  const good = hdr + '0.08 0 0 12 0.02 0 0 11 0.2 0 0 11'
  expect(timing(good).verdict).toBe('pass')
  expect(timing(good.replace('postRoute', 'synthesis')).verdict).toBe(
    'insufficient',
  )
  expect(timing(good.replace('0.02', '-0.02')).verdict).toBe('fail')
  expect(timing(good.replace('12 ', '0 ')).verdict).toBe('insufficient')
  expect(scrub('api_key=private-test')).not.toContain('private-test')
})
test('scope binding rejects replacement, revoked and expired grants without accessing hardware', () => {
  const scope = {
    owner: 'a',
    target: 'a',
    device: 'serial',
    machine: 'pc',
    bit: 'b',
    ltx: 'l',
    action: 'program',
    limits: 1,
    expires: 10,
  }
  expect(checkBoard(undefined, scope, 0)).toBe(false)
  expect(checkBoard(scope, scope, 11)).toBe(false)
  expect(checkBoard({ ...scope, revoked: true }, scope, 0)).toBe(false)
  for (const key of [
    'target',
    'device',
    'bit',
    'ltx',
    'action',
    'limits',
    'owner',
    'machine',
  ])
    expect(checkBoard(scope, { ...scope, [key]: 'other' }, 0)).toBe(false)
})
test('project KB active revisions, search, damaged files, local-only and deletion', async () => {
  const f = fixture()
  try {
    const kb = knowledge(f.db, f.data)
    const b = {
      name: 'timing.md',
      scope: 'project' as const,
      projectId: f.pid,
      localOnly: false,
      content: Buffer.from('时序分析 timing closure').toString('base64'),
    }
    const x = await kb.ingest(b)
    expect(await kb.ingest(b)).toMatchObject({ unchanged: true })
    const ref = kb.search(f.pid, '时序')[0].ref_id
    expect(kb.search(f.pid, 'timing')).toHaveLength(1)
    expect(kb.search('prj6', 'timing')).toHaveLength(0)
    const previous = kb.cite(f.pid, ref)
    await kb.ingest({
      ...b,
      content: Buffer.from('updated').toString('base64'),
      localOnly: true,
    })
    expect(previous.text).toContain('时序')
    expect(() => kb.cite(f.pid, ref)).toThrow()
    expect(() =>
      kb.cite(f.pid, kb.search(f.pid, 'updated')[0].ref_id),
    ).toThrow()
    await expect(
      kb.ingest({ ...b, name: 'invalid.pdf', content: 'YWJj' }),
    ).rejects.toThrow()
    kb.remove(f.pid, x.id)
    expect(kb.search(f.pid, 'updated')).toHaveLength(0)
  } finally {
    f.close()
  }
})
test('offline docs never send externally and hybrid sorts exact version first', async () => {
  const urls: string[] = []
  const call = async (url: string) => {
    urls.push(url)
    if (url.includes('127.0.0.1')) throw Error()
    return [{ exact: false }, { exact: true }]
  }
  const p = {
    mode: 'local' as const,
    term: 'report_cdc' as const,
    onlineAllowed: true,
  }
  await amd(p, call)
  await amd({ ...p, mode: 'hybrid', onlineAllowed: false }, call)
  expect(urls.every((u) => u.includes('127.0.0.1'))).toBe(true)
  expect((await amd({ ...p, mode: 'hybrid' }, call)).cards[0].exact).toBe(true)
})
test('HTTP operations require user header, no raw commands or hardware', async () => {
  const f = fixture(),
    api = app(':memory:', {
      dir: f.data,
      projects: { prj13: f.xpr },
      route: { key: 'fake', model: 'm', endpoint: 'http://127.0.0.1:1' },
    })
  try {
    const headers = { 'x-fpe': 'local', 'idempotency-key': randomUUID() }
    const payload = {
      title: 'test',
      goal: 'test',
      projectId: 'prj13',
      recipe: 'board',
    }
    const req = {
      url: '/api/v1/tasks',
      method: 'POST' as const,
      payload,
      headers,
    }
    expect((await api.inject(req)).statusCode).toBe(403)
    Object.assign(headers, { 'x-fpe-action': 'user' })
    expect(
      (await api.inject({ ...req, payload: { ...payload, cmd: 'arbitrary' } }))
        .statusCode,
    ).toBe(400)
    const r = await api.inject(req)
    expect(r.statusCode).toBe(200)
    expect(
      (await api.inject('/api/v1/tasks/' + r.json().data.id + '/plan'))
        .statusCode,
    ).toBe(409)
  } finally {
    await api.close()
    f.close()
  }
})
import { simulator, checkEcho } from '../../packages/runner/src/board.ts'
test('offline only, grants are scoped, durable and consumed once', () => {
  const f = fixture()
  try {
    const p = {
      nonce: randomUUID(),
      owner: 'test',
      machine: 'lab',
      server: 'mock',
      cable: 'usb0',
      target: '0',
      device: 'fake',
      part: 'test',
      job: 'job',
      bit: sha('bit'),
      ltx: sha('ltx'),
      elf: null,
      limits: sha('rules'),
      session: 'sim',
      action: 'ila_capture' as const,
      expires: 100,
    }
    const sim = simulator(f.db)
    expect(sim.consume(p, 1)).toBe(false)
    sim.register(p)
    for (const k of Object.keys(p))
      expect(
        sim.consume({ ...p, [k]: k === 'expires' ? 200 : sha('other') }, 1),
      ).toBe(false)
    expect(sim.consume(p, 100)).toBe(false)
    sim.revoke(p.nonce)
    expect(sim.consume(p, 1)).toBe(false)
    const fresh = { ...p, nonce: randomUUID() }
    sim.register(fresh)
    expect(sim.consume(fresh, 1)).toBe(true)
    expect(simulator(f.db).consume(fresh, 1)).toBe(false)
  } finally {
    f.close()
  }
})
test('offline comparison rejects empty, duplicate, timeout, loss and byte mismatch', () => {
  const vectors = Array.from({ length: 12 }, (_, seq) => ({
    seq,
    bytes: Buffer.from([seq, 42]),
  }))
  const p = { nic: 'test', peer: 'loopback', vectors }
  const c = {
    ...p,
    sent: vectors,
    received: [...vectors].reverse(),
    ready: true,
    timedOut: false,
  }
  expect(checkEcho(p, c).pass).toBe(true)
  for (const patch of [
    { received: [] },
    { sent: vectors.slice(1) },
    { received: [...vectors, vectors[0]] },
    { timedOut: true },
    { ready: false },
    { peer: 'other' },
  ])
    expect(checkEcho(p, { ...c, ...patch }).pass).toBe(false)
  expect(
    checkEcho(p, { ...c, received: [{ seq: 0, bytes: Buffer.from([0, 43]) }] }),
  ).toMatchObject({ reason: 'mismatch', seq: 0, offset: 1 })
})
test('valid PDF is indexed and rebuilt with stable page locator', async () => {
  const f = fixture()
  try {
    const text = 'BT /F1 14 Tf 30 150 Td (TimingAnalyzer) Tj ET'
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    let s = '%PDF-1.4\n',
      xref = 'xref\n0 6\n0000000000 65535 f \n'
    objects.forEach((v, i) => {
      xref += String(s.length).padStart(10, '0') + ' 00000 n \n'
      s += i + 1 + ' 0 obj\n' + v + '\nendobj\n'
    })
    s +=
      xref +
      'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
      s.length +
      '\n%%EOF\n'
    const kb = knowledge(f.db, f.data)
    const x = await kb.ingest({
      name: 'timing.pdf',
      projectId: f.pid,
      scope: 'personal',
      localOnly: true,
      content: Buffer.from(s).toString('base64'),
    })
    await kb.rebuild(f.pid, x.id)
    expect(kb.search(f.pid, 'TimingAnalyzer').map((x) => x.locator)).toEqual([
      'p.1 #1',
    ])
  } finally {
    f.close()
  }
})
import { bundles } from '../../apps/server/src/skills.ts'
test('skill metadata switch validates patch base, revision binding and rollback', () => {
  const f = fixture()
  try {
    const lock = JSON.parse(readFileSync('skills/lock.json', 'utf8'))
    mkdirSync(f.data, { recursive: true })
    writeFileSync(join(f.data, 'lock.json'), JSON.stringify(lock))
    const b = bundles(f.db, f.data, f.data),
      before = b.active()
    const task = tasks(f.db, f.ws, f.data)
    try {
      const tid = task.add({
        projectId: f.pid,
        title: '检查',
        goal: 'clock',
        recipe: 'diag',
      }).id
      const old = task.plan(tid)
      task.start(tid, old.digest)
      const candidate = join(f.data, 'candidate.json')
      const e = lock.entries.find((e: any) => e.after && !e.before)
      if (e) {
        e.after.files['SKILL.md'] = sha('updated')
      } else lock.commit = sha('updated').slice(0, 40)
      writeFileSync(candidate, JSON.stringify(lock))
      const next = b.describe().candidate.digest
      expect(b.change(before, next, false).digest).toBe(next)
      expect(
        JSON.parse(
          f.db.prepare('select binding_json from runs').pluck().get() as string,
        ).skills,
      ).toBe(before)
      expect(task.plan(tid).binding.skills).toBe(next)
      expect(() => b.change(before, next, false)).toThrow()
      expect(b.change(next, before, true).digest).toBe(before)
      lock.entries[0].mode = 'shell'
      writeFileSync(candidate, JSON.stringify(lock))
      expect(b.describe().warning).toBeTruthy()
      expect(() => b.change(before, next, false)).toThrow()
      expect(b.active()).toBe(before)
    } finally {
      task.close()
    }
  } finally {
    f.close()
  }
})
import { issue } from '../../apps/server/src/access.ts'
test('one-use local bootstrap, authenticated reads, origin and CSRF bound commands', async () => {
  const f = fixture(),
    api = app(':memory:', {
      port: 4181,
      dir: f.data,
      projects: {},
      route: { key: 'fake', model: 'test', endpoint: 'http://127.0.0.1:1' },
    })
  try {
    const headers = {
      host: '127.0.0.1:4181',
      origin: 'http://127.0.0.1:4181',
      'x-fpe': 'local',
    }
    const read = { url: '/api/v1/bootstrap', headers }
    expect((await api.inject(read)).statusCode).toBe(401)
    const req = {
      url: '/api/v1/access',
      method: 'POST' as const,
      headers,
      payload: { code: issue(f.data) },
    }
    expect(
      (
        await api.inject({
          ...req,
          headers: { ...headers, origin: 'http://other' },
        })
      ).statusCode,
    ).toBe(403)
    const r = await api.inject(req)
    expect(r.statusCode).toBe(200)
    expect((await api.inject(req)).statusCode).toBe(401)
    const cookie = String(r.headers['set-cookie']).split(';')[0]
    expect(r.headers['set-cookie']).toContain('HttpOnly; SameSite=Strict')
    expect(
      (await api.inject({ ...read, headers: { ...headers, cookie } }))
        .statusCode,
    ).toBe(200)
    const write = {
      url: '/api/v1/tasks',
      method: 'POST' as const,
      payload: {
        title: 'test',
        goal: 'check',
        projectId: 'prj13',
        recipe: 'diag',
      },
      headers: {
        ...headers,
        cookie,
        'x-fpe-action': 'user',
        'idempotency-key': randomUUID(),
      },
    }
    expect((await api.inject(write)).statusCode).toBe(403)
    expect(
      (
        await api.inject({
          ...write,
          headers: {
            ...write.headers,
            'x-fpe-csrf': String(r.headers['x-fpe-csrf']),
          },
        })
      ).statusCode,
    ).toBe(200)
  } finally {
    await api.close()
    f.close()
  }
})
import { report } from '../../packages/runner/src/reports.ts'
test('reports reject incomplete route, coverage mismatches, wrong tool and critical CDC', () => {
  const route =
    'Design Route Status\n# of routable nets........... : 25\n# of fully routed nets........... : 25\n# of nets with routing errors........... : 0'
  expect(report('route', route).verdict).toBe('pass')
  expect(report('route', route.replace('25', '27')).verdict).toBe('fail')
  expect(report('route', route.slice(0, 60)).verdict).toBe('insufficient')
  const checks =
    'no_clock constant_clock pulse_width_clock unconstrained_internal_endpoints no_input_delay no_output_delay multiple_clock generated_clocks loops partial_input_delay partial_output_delay latch_loops'
      .split(' ')
      .map((item, i) => i + '. checking ' + item + ' (0)')
      .join('\n')
  expect(report('check', checks).verdict).toBe('pass')
  expect(
    report(
      'check',
      checks.replace('no_output_delay (0)', 'no_output_delay (3)'),
    ).verdict,
  ).toBe('pending_manual')
  expect(
    report('check', checks.replace('no_clock (0)', 'no_clock (1)')).verdict,
  ).toBe('fail')
  expect(report('check', 'Tool Version : Vivado 2022\n' + checks).verdict).toBe(
    'insufficient',
  )
  expect(
    report(
      'cdc',
      'report_cdc -details\n| CDC-1 | Critical | test |\n' +
        'details '.repeat(12),
    ).verdict,
  ).toBe('fail')
})
test('reject changed XDC after approval, mutation of findings and dangling references', () => {
  const f = fixture(),
    t = tasks(f.db, f.ws, f.data)
  try {
    const tid = t.add({
      title: 'Review',
      projectId: f.pid,
      recipe: 'diag',
      goal: 'verify',
    }).id
    const old = t.plan(tid)
    writeFileSync(
      join(f.rtl, '..', 'clock.xdc'),
      'create_clock -period 6.4 [get_ports clk]',
    )
    expect(() => t.start(tid, old.digest)).toThrow()
    t.start(tid, t.plan(tid).digest)
    const item = t.list(f.pid)[0],
      r = item.runs[0]
    const p = {
      run: r.id,
      eval: r.evaluation,
      review: r.review,
      version: item.version,
      note: '已检查',
    }
    expect(() => t.manual(tid, { ...p, key: 'identity', pass: true })).toThrow()
    f.db
      .prepare("update findings set verdict='fail' where key='identity'")
      .run()
    expect(() => t.accept(tid, p)).toThrow()
    f.db
      .prepare("update findings set verdict='pass' where key='identity'")
      .run()
    f.db.prepare("delete from finding_refs where key='identity'").run()
    expect(() => t.accept(tid, p)).toThrow()
  } finally {
    t.close()
    f.close()
  }
})
test('manual decisions only apply to reviewable items, update the digest and require a new signature', () => {
  const f = fixture(),
    t = tasks(f.db, f.ws, f.data)
  try {
    const tid = t.add({
      title: 'Review',
      projectId: f.pid,
      recipe: 'diag',
      goal: 'verify',
    }).id
    t.start(tid, t.plan(tid).digest)
    const task = t.list(f.pid)[0],
      r = task.runs[0]
    // Simulate an evaluator requiring manual confirmation on complete material.
    const ev = f.db.prepare('select * from evaluations').get() as any
    const rows = f.db
      .prepare('select * from findings order by rowid')
      .all() as any[]
    const findings = rows.map((f) => JSON.parse(f.detail_json))
    findings[1].verdict = 'pending_manual'
    f.db
      .prepare(
        "update findings set verdict='pending_manual',detail_json=? where key=?",
      )
      .run(JSON.stringify(findings[1]), findings[1].key)
    const b = JSON.parse(
      String(f.db.prepare('select binding_json from runs').pluck().get()),
    )
    const review = sha(
      JSON.stringify({
        ev: ev.id,
        rid: r.id,
        evidence: ev.evidence_sha,
        rulesSha: ev.rules_sha,
        findings,
        b,
      }),
    )
    f.db.prepare('update evaluations set review_sha=?').run(review)
    const p = {
      run: r.id,
      eval: r.evaluation,
      review,
      version: task.version,
      note: '核对来源',
    }
    expect(() => t.accept(tid, p)).toThrow()
    t.manual(tid, { ...p, key: findings[1].key, pass: true })
    expect(() => t.accept(tid, p)).toThrow()
    const after = t.list(f.pid)[0]
    expect(after.runs[0].review).not.toBe(review)
    t.accept(tid, {
      ...p,
      review: after.runs[0].review,
      version: after.version,
    })
    expect(t.list(f.pid)[0].status).toBe('done')
  } finally {
    t.close()
    f.close()
  }
})
test('pending edit recovery does not write again and preserves external bytes', () => {
  const f = fixture()
  try {
    const sid = create(f.db, f.pid, 'build')
    const input = {
      sessionId: sid,
      projectId: f.pid,
      file: f.file,
      expected: sha(f.before),
      text: 'module top; endmodule',
    }
    const c = edits(f.db, f.ws, f.data).propose(input)
    f.db.prepare("update changes set state='prepared' where id=?").run(c.change)
    writeFileSync(f.rtl, 'external')
    expect(edits(f.db, f.ws, f.data).list(sid)[0].state).toBe('conflict')
    expect(readFileSync(f.rtl, 'utf8')).toBe('external')
  } finally {
    f.close()
  }
})
test('offline session denies model requests before dispatch and rejects raw secrets in live prompts', async () => {
  const f = fixture()
  try {
    for (const offline of [true, false]) {
      const api = app(':memory:', {
        dir: f.data,
        projects: { prj13: f.xpr },
        route: { key: 'fake', model: 'test', endpoint: 'http://127.0.0.1:1' },
        offline,
      })
      try {
        const post = (path: string, payload: object) =>
          api.inject({
            method: 'POST',
            url: '/api/v1/' + path,
            headers: { 'x-fpe': 'local', 'idempotency-key': randomUUID() },
            payload,
          })
        expect((await api.inject('/api/v1/bootstrap')).json().data.model).toBe(
          offline ? 'offline' : 'test',
        )
        const sid = (
          await post('sessions', { projectId: 'prj13', mode: 'chat' })
        ).json().data.id
        expect(
          (
            await post('sessions/' + sid + '/turns', {
              text: offline
                ? 'do not send'
                : 'authorization: Bearer sample_for_regression',
            })
          ).statusCode,
        ).toBe(offline ? 403 : 400)
        expect(
          (await api.inject('/api/v1/sessions/' + sid + '/turns')).json().data,
        ).toHaveLength(0)
      } finally {
        await api.close()
      }
    }
  } finally {
    f.close()
  }
})
test('DEV-07 requires explicit opt-in before a plan can be issued', () => {
  const f = fixture(),
    t = tasks(f.db, f.ws, f.data)
  const setting = process.env.FPE_ENABLE_DEV07
  try {
    delete process.env.FPE_ENABLE_DEV07
    const task = t.add({
      projectId: f.pid,
      title: 'Deferred build',
      goal: 'disabled',
      recipe: 'dcp',
    })
    expect(() => t.plan(task.id)).toThrow(/DEV-07/)
    expect(t.queue.db.prepare('SELECT count(*) FROM queue').pluck().get()).toBe(
      0,
    )
  } finally {
    if (setting === undefined) delete process.env.FPE_ENABLE_DEV07
    else process.env.FPE_ENABLE_DEV07 = setting
    t.close()
    f.close()
  }
})
