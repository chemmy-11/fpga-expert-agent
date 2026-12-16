import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { sql } from 'drizzle-orm'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const mockPath = fileURLToPath(
  new URL('../../../.data/mock/workbench.sqlite', import.meta.url),
)
function migration(name: string) {
  const source = readFileSync(
    new URL('../migrations/' + name, import.meta.url),
    'utf8',
  )
  const body = /BEGIN IMMEDIATE;([\s\S]+)COMMIT;\s*$/.exec(source)
  if (!body) throw Error('迁移缺少事务边界')
  return body[1]
}
const migrations = [
  { version: 1, sql: migration('0001_initial.sql') },
  { version: 2, sql: migration('0002_regressions.sql') },
] as const
const targetVersion = migrations[migrations.length - 1].version

export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  try {
    db.pragma('foreign_keys=ON')
    db.pragma('busy_timeout=5000')
    db.pragma('journal_mode=WAL')
    db.pragma('synchronous=FULL')
    db.transaction(() => {
      let version = Number(db.pragma('user_version', { simple: true }))
      if (version === 0) {
        if (
          db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            )
            .get()
        )
          throw Error('已有未识别的数据库，拒绝覆盖')
      } else if (
        !Number.isInteger(version) ||
        version < 1 ||
        version > targetVersion
      )
        throw Error('未知数据库版本 ' + version)
      for (const step of migrations) {
        if (step.version <= version) continue
        db.exec(step.sql)
        version = Number(db.pragma('user_version', { simple: true }))
        if (version !== step.version) throw Error('迁移校验失败')
      }
      if (
        version !== targetVersion ||
        (db.pragma('foreign_key_check') as unknown[]).length
      )
        throw Error('迁移校验失败')
      db.prepare('SELECT count(*) FROM kb_fts').get()
      db.prepare('SELECT count(*) FROM regressions').get()
      db.prepare('SELECT count(*) FROM regression_candidates').get()
      db.prepare('SELECT count(*) FROM regression_matrices').get()
      db.prepare('SELECT count(*) FROM rag_evaluations').get()
    }).immediate()
    return db
  } catch (e) {
    db.close()
    throw e
  }
}
export function info(db: Database.Database) {
  const orm = drizzle(db)
  return orm.get<{ version: number; sqlite: string; fts: number }>(
    sql`SELECT user_version AS version,sqlite_version() AS sqlite, (SELECT count(*) FROM sqlite_master WHERE name='kb_fts') AS fts FROM pragma_user_version`,
  )
}
