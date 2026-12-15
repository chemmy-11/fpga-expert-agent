import Database from 'better-sqlite3'
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { sha, inputs, recipeHash, type Recipe } from './recipe.ts'
export const home = resolve(process.env.FPE_DATA ?? 'D:/fpe-data')
const spec = (kind: Recipe) =>
  sha(JSON.stringify({ kind, inputs: inputs(kind), recipeHash }))
export const valid = (row: any) =>
  /^[a-f0-9-]{16,36}$/.test(row.id) &&
  ['arb3', 'dcp'].includes(row.kind) &&
  row.digest === spec(row.kind)
export const now = () => new Date().toISOString()
export function ledger(dir: string) {
  mkdirSync(join(dir, 'runner'), { recursive: true })
  const db = new Database(join(dir, 'runner', 'ledger.sqlite'))
  db.pragma('journal_mode=WAL')
  db.pragma('synchronous=FULL')
  db.exec(
    'CREATE TABLE IF NOT EXISTS queue(id TEXT PRIMARY KEY,kind TEXT,digest TEXT,created TEXT,state TEXT,stage TEXT,cancel INTEGER,nonce TEXT,pid INTEGER,beat TEXT,reason TEXT); CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY,id TEXT,at TEXT,state TEXT,stage TEXT)',
  )
  const get = (id: string) =>
    db.prepare('select * from queue where id=?').get(id) as any
  function submit(id: string, kind: Recipe) {
    if (!/^[a-f0-9-]{16,36}$/.test(id) || !['arb3', 'dcp'].includes(kind))
      throw Error('recipe denied')
    const digest = spec(kind)
    db.prepare(
      "insert or ignore into queue values(?,?,?,?,'queued','',0,null,null,null,'')",
    ).run(id, kind, digest, now())
    if (get(id).digest !== digest) throw Error('spec conflict')
    return get(id)
  }
  const claim = db.transaction(() => {
    const row = db
      .prepare(
        "select * from queue where state in ('queued','blocked') and cancel=0 order by rowid limit 1",
      )
      .get() as any
    if (!row) return
    if (!valid(row)) {
      db.prepare(
        "update queue set state='failed',reason='recipe identity changed' where id=?",
      ).run(row.id)
      return
    }
    db.prepare(
      "update queue set state='starting',nonce=?,pid=?,beat=? where id=?",
    ).run(randomUUID(), process.pid, now(), row.id)
    return get(row.id)
  })
  function cancel(id: string) {
    db.prepare(
      "update queue set cancel=1,state=case when state in ('queued','blocked') then 'cancelled' else 'cancelling' end where id=? and state in ('starting','queued','running','blocked')",
    ).run(id)
  }
  return { db, get, submit, claim: () => claim.immediate(), cancel }
}
