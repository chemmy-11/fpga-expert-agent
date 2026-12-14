import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { sql } from 'drizzle-orm'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const mockPath = fileURLToPath(
  new URL('../../../.data/mock/workbench.sqlite', import.meta.url),
)
const initial = readFileSync(
  new URL('../migrations/0001_initial.sql', import.meta.url),
  'utf8',
)

export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  try {
    db.pragma('foreign_keys=ON')
    db.pragma('busy_timeout=5000')
    db.pragma('journal_mode=WAL')
    db.pragma('synchronous=FULL')
    db.transaction(() => {
      const version = db.pragma('user_version', { simple: true })
      if (version === 0) {
        if (
          db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            )
            .get()
        )
          throw Error('已有未识别的数据库，拒绝覆盖')
        const migration = /BEGIN IMMEDIATE;([\s\S]+)COMMIT;\s*$/.exec(initial)
        if (!migration) throw Error('迁移缺少事务边界')
        db.exec(migration[1])
      } else if (version !== 1) throw Error('未知数据库版本 ' + version)
      if (
        db.pragma('user_version', { simple: true }) !== 1 ||
        (db.pragma('foreign_key_check') as unknown[]).length
      )
        throw Error('迁移校验失败')
      db.prepare('SELECT count(*) FROM kb_fts').get()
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
