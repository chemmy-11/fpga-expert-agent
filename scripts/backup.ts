import Database from 'better-sqlite3'
import { join, resolve } from 'node:path'
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  constants,
} from 'node:fs'
import { digest } from '../packages/runner/src/recipe.ts'
import { openDatabase } from '../packages/db/src/index.ts'
const data = resolve(process.env.FPE_DATA ?? 'D:/fpe-data')
const stamp = new Date().toISOString().replace(/[^0-9]/g, '')
const tables = [
  'projects',
  'sessions',
  'turns',
  'messages',
  'tasks',
  'runs',
  'artifacts',
  'acceptances',
  'kb_sources',
  'changes',
  'skill_bundles',
  'regressions',
  'regression_candidates',
  'regression_matrices',
  'rag_evaluations',
]
function verify(file: string) {
  const copy = new Database(file, { readonly: true, fileMustExist: true })
  try {
    if (
      copy.pragma('integrity_check', { simple: true }) !== 'ok' ||
      (copy.pragma('foreign_key_check') as unknown[]).length ||
      copy.pragma('user_version', { simple: true }) !== 2
    )
      throw Error('database integrity failed')
    return Object.fromEntries(
      tables.map((t) => [
        t,
        copy
          .prepare('select count(*) from ' + t)
          .pluck()
          .get(),
      ]),
    )
  } finally {
    copy.close()
  }
}
async function backup() {
  const root = join(data, 'backups', stamp)
  mkdirSync(root, { recursive: true })
  const output = join(root, 'workbench.sqlite')
  const db = new Database(join(data, 'app', 'workbench.sqlite'), {
    readonly: true,
    fileMustExist: true,
  })
  try {
    await db.backup(output)
  } finally {
    db.close()
  }
  const result = { sha: digest(output), counts: verify(output) }
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(result, null, 2), {
    flag: 'wx',
  })
  console.log(JSON.stringify({ root, ...result }))
  return root
}
const root = process.argv[2] ? resolve(process.argv[2]) : await backup()
const file = join(root, 'workbench.sqlite')
const m = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
if (
  digest(file) !== m.sha ||
  JSON.stringify(m.counts) !== JSON.stringify(verify(file))
)
  throw Error('backup changed')
const dest = join(data, 'restore-check', stamp)
mkdirSync(dest, { recursive: true })
const out = join(dest, 'workbench.sqlite')
copyFileSync(file, out, constants.COPYFILE_EXCL)
if (digest(out) !== m.sha) throw Error('copy failed')
for (let i = 0; i < 2; i++) openDatabase(out).close()
const counts = verify(out)
if (JSON.stringify(counts) !== JSON.stringify(m.counts))
  throw Error('object counts changed')
console.log(JSON.stringify({ restored: out, counts }))
