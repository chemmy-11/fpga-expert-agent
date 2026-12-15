import { randomUUID } from 'node:crypto'
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  existsSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import iconv from 'iconv-lite'
import { createPatch } from 'diff'
import { z } from 'zod'

import { WorkspaceError, type Workspace } from './workspace.ts'
import { sha } from '../../../packages/runner/src/recipe.ts'
import { now } from './mock.ts'

import { editInput } from '../../../packages/contracts/src/index.ts'
const stale = (): never => {
  throw new WorkspaceError('文件、差异或授权已变化，请重新核对', 409)
}
export function edits(db: Database.Database, ws: Workspace, dir: string) {
  const store = join(dir, 'store', 'sha256')
  const put = (b: Buffer) => {
    const h = sha(b),
      p = join(store, h)
    mkdirSync(store, { recursive: true })
    if (!existsSync(p)) writeFileSync(p, b, { flag: 'wx', flush: true })
    if (sha(readFileSync(p)) !== h) stale()
    return h
  }
  const old = (h: string) => {
    if (!/^[0-9a-f]{64}$/.test(h)) return stale()
    const b = readFileSync(join(store, h))
    if (sha(b) !== h) stale()
    return b
  }
  function finish(row: any, state: string) {
    db.transaction(() => {
      db.prepare('update changes set state=? where id=?').run(state, row.id)
      db.prepare('update plans set state=? where id=?').run(state, row.plan_id)
      db.prepare('update runs set state=?,ended_at=? where id=?').run(
        state,
        now(),
        row.run_id,
      )
      db.prepare('delete from project_writers where run_id=?').run(row.run_id)
      db.prepare(
        "insert into audit_events values(?,'local','edit.result',?,?,?,?)",
      ).run(
        randomUUID(),
        row.id,
        state,
        JSON.stringify({
          run: row.run_id,
          before: row.before_sha,
          after: row.after_sha,
        }),
        now(),
      )
    })()
  }
  // A crash during replacement must never cause a second write.
  for (const row of db
    .prepare(
      "select c.*,p.digest,p.scope_json from changes c join plans p on p.id=c.plan_id where c.state='prepared'",
    )
    .all() as any[]) {
    let state = 'unknown'
    try {
      const b = JSON.parse(row.scope_json)
      if (
        sha(row.scope_json) === row.digest &&
        b.before === row.before_sha &&
        b.after === row.after_sha &&
        b.change === row.id
      ) {
        const current = ws.writable(b.projectId, b.file).source.sha
        state =
          current === b.after
            ? 'applied'
            : current === b.before
              ? 'interrupted'
              : 'conflict'
      }
    } catch {}
    finish(row, state)
  }
  function propose(input: z.infer<typeof editInput>) {
    const { projectId, sessionId, file, text, expected, undoOf } = input
    if (
      (undoOf !== undefined) === (text !== undefined) ||
      !db
        .prepare(
          "select 1 from sessions where id=? and mode='build' and project_id=?",
        )
        .get(sessionId, projectId)
    )
      return stale()
    if (
      db
        .prepare('select id from runs where session_id=? and ended_at is null')
        .get(sessionId)
    )
      throw new WorkspaceError('请先处理待批准的变更', 409)
    const { source, path, encoding } = ws.writable(projectId, file)
    const original = readFileSync(path)
    if (
      sha(original) !== expected ||
      expected !== source.sha ||
      original.length > 500000
    )
      stale()
    const bom = original.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
      ? 3
      : 0
    const raw = original.subarray(bom)
    const before = iconv.decode(raw, encoding)
    if (!iconv.encode(before, encoding).equals(raw)) return stale()
    let after: Buffer
    if (undoOf) {
      const row = db
        .prepare(
          "SELECT c.* FROM changes c join runs r on r.id=c.run_id join sessions s on r.session_id=s.id WHERE c.id=? AND c.state='applied' AND s.project_id=?",
        )
        .get(undoOf, projectId) as any
      if (
        !row ||
        row.after_sha !== expected ||
        row.file_ref !== JSON.stringify(file)
      )
        return stale()
      after = old(row.before_sha)
    } else {
      const normalized = text!.replace(
        /\r\n?|\n/g,
        before.includes('\r\n') ? '\r\n' : '\n',
      )
      const encoded = iconv.encode(normalized, encoding)
      if (
        iconv.decode(encoded, encoding) !== normalized ||
        normalized.includes('\0')
      )
        return stale()
      after = Buffer.concat([original.subarray(0, bom), encoded])
    }
    if (original.equals(after)) throw new WorkspaceError('没有变更')
    const patch = createPatch(
      file.rel,
      before,
      iconv.decode(after, encoding),
      'before',
      'after',
    )
    const run = randomUUID(),
      plan = randomUUID(),
      change = randomUUID(),
      time = now()
    const body = {
      change,
      projectId,
      sessionId,
      file,
      before: put(original),
      after: put(after),
      patch: put(Buffer.from(patch)),
      undoOf,
    }
    const json = JSON.stringify(body),
      digest = sha(json)
    db.transaction(() => {
      db.prepare(
        "insert into runs values(?,?,NULL,NULL,'waiting',NULL,NULL,?,'{\"writes\":1}',1,?,NULL)",
      ).run(run, sessionId, json, time)
      db.prepare("insert into plans values(?,?,?,?,'pending',?)").run(
        plan,
        run,
        digest,
        json,
        time,
      )
      db.prepare(
        "insert into changes values(?,?,?,?,?,?,?,'proposed',?,?)",
      ).run(
        change,
        run,
        plan,
        JSON.stringify(file),
        expected,
        body.after,
        body.patch,
        undoOf ?? null,
        time,
      )
    })()
    return { change, digest, patch }
  }
  function apply(change: string, digest: string, allow: boolean) {
    const row = db
      .prepare(
        "SELECT c.*,p.digest,p.scope_json FROM changes c join plans p on p.id=c.plan_id WHERE c.id=? AND c.state='proposed' AND p.state='pending'",
      )
      .get(change) as any
    if (!row || row.digest !== digest || sha(row.scope_json) !== digest)
      return stale()
    const b = JSON.parse(row.scope_json)
    if (
      b.change !== row.id ||
      b.patch !== row.diff_sha ||
      b.before !== row.before_sha ||
      b.after !== row.after_sha ||
      JSON.stringify(b.file) !== row.file_ref
    )
      stale()
    const end = (state: string) => finish(row, state)
    if (!allow) {
      end('rejected')
      return { state: 'rejected' }
    }
    db.transaction(() => {
      db.prepare('insert into project_writers values(?,?,1,?)').run(
        b.projectId,
        row.run_id,
        now(),
      )
      if (
        !db
          .prepare(
            "update changes set state='prepared' where id=? and state='proposed'",
          )
          .run(change).changes
      )
        stale()
      db.prepare("update plans set state='approved' where id=?").run(
        row.plan_id,
      )
    })()
    let wrote = false
    try {
      const check = () => {
        const v = ws.writable(b.projectId, b.file)
        if (v.source.sha !== b.before) stale()
        return v.path
      }
      const p = check(),
        tmp = p + '.fpe-' + randomUUID()
      writeFileSync(tmp, old(b.after), { flag: 'wx', flush: true })
      try {
        if (check() !== p) stale()
        renameSync(tmp, p)
        wrote = true
      } finally {
        if (!wrote && existsSync(tmp)) unlinkSync(tmp)
      }
      if (sha(readFileSync(p)) !== b.after) stale()
      end('applied')
      return { state: 'applied', sha: b.after }
    } catch (e) {
      end(wrote ? 'unknown' : 'conflict')
      throw e
    }
  }
  return {
    propose,
    apply,
    list: (sid: string) =>
      db
        .prepare(
          'select c.id,c.file_ref,c.after_sha,c.state,c.created_at,p.digest,c.diff_sha from changes c join plans p on c.plan_id=p.id join runs r on r.id=c.run_id where r.session_id=? order by c.rowid desc',
        )
        .all(sid)
        .map((c: any) => ({
          ...c,
          file: JSON.parse(c.file_ref),
          patch: old(c.diff_sha).toString(),
        })),
  }
}
