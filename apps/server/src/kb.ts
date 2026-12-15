import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { sha, digest } from '../../../packages/runner/src/recipe.ts'
import { scrub } from '../../../packages/runner/src/verify.ts'
import { WorkspaceError } from './workspace.ts'
import { id } from '../../../packages/contracts/src/index.ts'
import { upload } from '../../../packages/contracts/src/index.ts'
function terms(text: string) {
  const c = text.match(/[\u3400-\u9fff]+/g) ?? []
  return Array.from(
    new Set(c.flatMap((s) => Array.from(s, (v, i) => (i ? s[i - 1] + v : v)))),
  ).join(' ')
}
async function chunks(b: Buffer, name: string) {
  const out: { locator: string; text: string }[] = []
  if (/\.pdf$/i.test(name)) {
    const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const job = pdf.getDocument({
      data: Uint8Array.from(b),
      useSystemFonts: false,
      stopAtErrors: true,
      isEvalSupported: false,
    } as any)
    try {
      const doc = await job.promise
      if (doc.numPages > 1000) throw Error()
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n)
        const text = (await page.getTextContent()).items
          .map((i: any) => i.str ?? '')
          .join(' ')
          .trim()
        for (let j = 0; j < text.length; j += 1600)
          out.push({
            locator: 'p.' + n + ' #' + (j / 1600 + 1),
            text: text.slice(j, j + 1600),
          })
        if (out.length > 5000) throw Error()
        page.cleanup()
      }
    } finally {
      await job.destroy()
    }
  } else {
    const lines = new TextDecoder('utf8', { fatal: true })
      .decode(b)
      .split(/\r\n?|\n/)
    for (let i = 0; i < lines.length;) {
      const start = i
      let body = lines[i++]
      while (
        i < lines.length &&
        body.length + lines[i].length < 1400 &&
        i - start < 40 &&
        !/^#{1,6} /.test(lines[i])
      )
        body += '\n' + lines[i++]
      for (let offset = 0; offset < body.length; offset += 1600)
        out.push({
          locator: 'L' + (start + 1) + '–' + i + ' #' + (offset / 1600 + 1),
          text: body.slice(offset, offset + 1600),
        })
      if (out.length > 5000) throw Error()
    }
  }
  if (!out.some((c) => c.text.trim())) throw Error()
  return out
}
export function knowledge(db: Database.Database, dir: string) {
  const store = join(dir, 'store', 'sha256')
  mkdirSync(store, { recursive: true })
  const one = (s: string, ...a: any[]) => db.prepare(s).get(...a) as any
  const run = (s: string, ...a: any[]) => db.prepare(s).run(...a)
  const all = (s: string, ...a: any[]) => db.prepare(s).all(...a) as any[]
  const visible = "(s.scope='personal' OR s.project_id=?)"
  async function ingest(input: z.infer<typeof upload>, force = false) {
    const b = Buffer.from(input.content, 'base64'),
      h = sha(b)
    const pid = input.scope === 'personal' ? null : input.projectId
    const prior = one(
      'select * from kb_sources where scope=? and project_id is ? and rel=?',
      input.scope,
      pid,
      input.name,
    )
    if (
      prior &&
      prior.sha === h &&
      prior.state === 'active' &&
      JSON.parse(prior.meta_json).localOnly === input.localOnly &&
      !force &&
      existsSync(join(store, h)) &&
      digest(join(store, h)) === h
    )
      return { id: prior.id, unchanged: true }
    let pieces
    try {
      pieces = await chunks(b, input.name)
    } catch {
      throw new WorkspaceError('文件损坏、超限或没有可提取文字，原索引未替换')
    }
    if (!existsSync(join(store, h)))
      writeFileSync(join(store, h), b, { flag: 'wx' })
    if (digest(join(store, h)) !== h)
      throw new WorkspaceError('资料副本校验失败')
    const sid = prior?.id ?? randomUUID()
    return db
      .transaction(() => {
        const current = one(
          'select * from kb_sources where scope=? and project_id is ? and rel=?',
          input.scope,
          pid,
          input.name,
        )
        if (JSON.stringify(current) !== JSON.stringify(prior))
          throw new WorkspaceError('来源已改变', 409)
        const meta = JSON.stringify({
          localOnly: input.localOnly,
          at: new Date().toISOString(),
          parser: 1,
        })
        if (prior)
          run(
            "update kb_sources set sha=?,state='active',meta_json=? where id=?",
            h,
            meta,
            sid,
          )
        else
          run(
            "insert into kb_sources values(?,?,?,NULL,?,'read',?,'active',?)",
            sid,
            input.scope,
            pid,
            input.name,
            h,
            meta,
          )
        run('update kb_chunks set active=0 where source_id=?', sid)
        for (const piece of pieces) {
          const text = scrub(piece.text),
            term = terms(text)
          const row = run(
            'insert into kb_chunks(source_id,ref_id,source_sha,locator,title,body,terms,active) values(?,?,?,?,?,?,?,1)',
            sid,
            randomUUID(),
            h,
            piece.locator,
            input.name,
            text,
            term,
          )
          run(
            'insert into kb_fts(rowid,title,body,terms) values(?,?,?,?)',
            row.lastInsertRowid,
            input.name,
            text,
            term,
          )
        }
        return { id: sid, count: pieces.length, sha: h }
      })
      .immediate()
  }
  function list(pid: string) {
    return all(
      'select s.id,s.rel,s.scope,s.sha,s.state,s.meta_json,count(c.rowid) total from kb_sources s left join kb_chunks c on c.source_id=s.id and c.active=1 where ' +
        visible +
        " and s.state='active' group by s.id",
      pid,
    ).map((s) => ({
      ...s,
      ...JSON.parse(s.meta_json),
      intact:
        existsSync(join(store, s.sha)) && digest(join(store, s.sha)) === s.sha,
    }))
  }
  function search(pid: string, q: string) {
    const tokens = q.match(/[\p{L}\p{N}_]+/gu)?.slice(0, 10) ?? []
    if (!tokens.length) return []
    const cond = tokens
      .map((t) =>
        /[\u3400-\u9fff]/.test(t)
          ? 'instr(c.body || c.title,?)>0'
          : 'c.rowid in (select rowid from kb_fts where kb_fts match ?)',
      )
      .join(' AND ')
    return all(
      'select c.*,s.meta_json from kb_chunks c join kb_sources s on s.id=c.source_id where ' +
        visible +
        " and s.state='active' and c.active=1 and " +
        cond +
        ' order by c.rowid desc limit 40',
      pid,
      ...tokens.map((t) => (/[\u3400-\u9fff]/.test(t) ? t : '"' + t + '"*')),
    ).map((c) => ({ ...c, localOnly: JSON.parse(c.meta_json).localOnly }))
  }
  function source(pid: string, id: string) {
    const s = one(
      'select * from kb_sources s where ' + visible + ' and s.id=?',
      pid,
      id,
    )
    if (!s) throw new WorkspaceError('无权访问该来源', 403)
    return s
  }
  function remove(pid: string, id: string) {
    source(pid, id)
    db.transaction(() => {
      run("update kb_sources set state='removed' where id=?", id)
      run('update kb_chunks set active=0 where source_id=?', id)
    })()
    return { id }
  }
  function rebuild(pid: string, id: string) {
    const s = source(pid, id)
    const file = join(store, s.sha)
    if (s.state !== 'active' || !existsSync(file) || digest(file) !== s.sha)
      throw new WorkspaceError('资料缺失或损坏')
    return ingest(
      {
        name: s.rel,
        scope: s.scope,
        projectId: pid,
        content: readFileSync(file).toString('base64'),
        localOnly: JSON.parse(s.meta_json).localOnly,
      },
      true,
    )
  }
  function cite(pid: string, ref: string) {
    const c = one(
      'select c.*,s.meta_json from kb_chunks c join kb_sources s on s.id=c.source_id where ' +
        visible +
        " and s.state='active' and c.active=1 and c.ref_id=? and c.source_sha=s.sha",
      pid,
      ref,
    )
    if (
      !c ||
      JSON.parse(c.meta_json).localOnly ||
      !existsSync(join(store, c.source_sha)) ||
      digest(join(store, c.source_sha)) !== c.source_sha
    )
      throw new WorkspaceError('材料过期、仅限本地或不属于当前工程')
    return {
      id: randomUUID(),
      title: c.title,
      text: c.body,
      sha: sha(c.body),
      locator: c.title + ' · ' + c.locator,
      fileSha: c.source_sha,
    }
  }
  return { ingest, list, search, remove, rebuild, cite }
}
