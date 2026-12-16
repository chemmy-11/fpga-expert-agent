import type Database from 'better-sqlite3'
import { readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { sha, atomic } from '../../../packages/runner/src/recipe.ts'
import { WorkspaceError } from './workspace.ts'
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const fileSet = z
  .strictObject({
    version: z.string(),
    files: z.record(z.string().regex(/^(?!.*\.\.)(?!\/)[^:\\]+$/), digest),
  })
  .nullable()
const schema = z.strictObject({
  tag: z.string().regex(/^\d+\.\d+\.\d+$/),
  source: z.literal('https://github.com/Xilinx/ross-ai-assistant'),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  local: z.string(),
  entries: z.array(
    z.strictObject({
      name: z.string(),
      mode: z.string(),
      before: fileSet,
      after: fileSet,
      changed: z.array(z.string()),
    }),
  ),
})
const base = fileURLToPath(new URL('../../../skills', import.meta.url))
export type CustomSkill = {
  name: string
  version: string
  description: string
  mode: string
  content: string
}
export function customSkills(root = base): CustomSkill[] {
  const dir = join(root, 'custom')
  if (!existsSync(dir)) return []
  const skills: CustomSkill[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9-]{1,79}$/.test(entry.name))
      continue
    const file = join(dir, entry.name, 'SKILL.md')
    if (!existsSync(file)) continue
    const raw = readFileSync(file, 'utf8')
    if (raw.length > 65536) continue
    const front = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)?.[1] ?? ''
    const pick = (key: string) =>
      front.match(new RegExp('^' + key + ':\\s*(.+?)\\s*$', 'm'))?.[1] ?? ''
    const name = pick('name') || entry.name
    const version = pick('version') || '1.0.0'
    if (!/^\d+\.\d+\.\d+$/.test(version)) continue
    if (name !== entry.name) continue
    const description = pick('description') || '本机专属只读行动手册'
    skills.push({
      name,
      version,
      description,
      mode: '本机专属 · 只读行动手册',
      content: raw,
    })
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}
const conflict = (m: string): never => {
  throw new WorkspaceError(m, 409)
}
export function bundles(db: Database.Database, dir: string, root = base) {
  const read = (name: string) =>
    schema.parse(JSON.parse(readFileSync(join(root, name + '.json'), 'utf8')))
  const initial = read('lock')
  const current = () =>
    db.prepare("select * from skill_bundles where status='active'").get() as any
  function validate(m: typeof initial) {
    if (m.entries.length !== initial.entries.length)
      conflict('技能数量改变，需要兼容性复核')
    for (const [i, entry] of m.entries.entries()) {
      const prev = initial.entries[i]
      if (
        entry.name !== prev.name ||
        entry.mode !== prev.mode ||
        JSON.stringify(entry.before) !== JSON.stringify(prev.before)
      )
        conflict('本地适配基线冲突')
      const a = entry.before?.files ?? {},
        b = entry.after?.files ?? {}
      const diff = Array.from(
        new Set([...Object.keys(a), ...Object.keys(b)]),
      ).filter((k) => a[k] !== b[k])
      if (
        JSON.stringify(diff) !== JSON.stringify(entry.changed) ||
        !!prev.after !== !!entry.after ||
        (entry.after && !b['SKILL.md'])
      )
        conflict('技能差异或入口不匹配')
      if (
        prev.before &&
        prev.after &&
        JSON.stringify(entry.after) !== JSON.stringify(prev.after)
      )
        conflict('上游适配项发生变化，需单独复核补丁')
    }
    return JSON.stringify(m)
  }
  const initialText = validate(initial)
  if (!current())
    db.prepare("insert into skill_bundles values(?,?,'active',NULL,?)").run(
      sha(initialText),
      initialText,
      new Date().toISOString(),
    )
  const target = join(dir, 'skills')
  mkdirSync(target, { recursive: true })
  function sync() {
    const c = current()
    if (!c || sha(c.manifest_json) !== c.digest) conflict('技能快照损坏')
    atomic(join(target, 'manifest.json'), { digest: c.digest })
  }
  sync()
  function describe() {
    const c = current()
    if (sha(c.manifest_json) !== c.digest) conflict('技能快照损坏')
    const m = schema.parse(JSON.parse(c.manifest_json))
    let candidate: any,
      warning = ''
    if (existsSync(join(root, 'candidate.json'))) {
      try {
        const v = read('candidate'),
          hash = sha(validate(v))
        if (hash !== c.digest)
          candidate = {
            digest: hash,
            tag: v.tag,
            commit: v.commit,
            changed: v.entries
              .filter(
                (e, i) => JSON.stringify(e) !== JSON.stringify(m.entries[i]),
              )
              .map((e) => e.name),
          }
      } catch {
        warning = '候选清单校验失败或适配补丁冲突，现用版本不变'
      }
    }
    return {
      digest: c.digest,
      prior: c.prior_digest,
      tag: m.tag,
      commit: m.commit,
      candidate,
      warning,
      entries: m.entries
        .map((e) => ({
          name: e.name,
          mode: e.mode,
          from: e.before?.version,
          to: e.after?.version,
          changed: e.changed.length,
          files: e.changed,
        }))
        .concat(
          customSkills().map((skill) => ({
            name: skill.name,
            mode: skill.mode,
            from: undefined as string | undefined,
            to: skill.version,
            changed: 0,
            files: [] as string[],
            custom: true,
            description: skill.description,
            content: skill.content,
          })),
        ),
    }
  }
  function change(expected: string, next: string, rollback: boolean) {
    db.transaction(() => {
      const c = current()
      if (c.digest !== expected || next === expected)
        conflict('当前技能版本已改变')
      const old = db
        .prepare('select * from skill_bundles where digest=?')
        .get(next) as any
      if (rollback && (!old || c.prior_digest !== next))
        conflict('回退版本不匹配')
      const text = rollback ? old.manifest_json : validate(read('candidate'))
      if (sha(text) !== next) conflict('候选摘要已变化')
      db.prepare(
        "update skill_bundles set status='retired' where digest=?",
      ).run(expected)
      if (old) {
        if (old.manifest_json !== text) conflict('历史版本校验失败')
        db.prepare(
          "update skill_bundles set status='active',prior_digest=? where digest=?",
        ).run(rollback ? null : expected, next)
      } else
        db.prepare("insert into skill_bundles values(?,?,'active',?,?)").run(
          next,
          text,
          expected,
          new Date().toISOString(),
        )
      db.prepare(
        "insert into audit_events values(lower(hex(randomblob(16))),'local','skill.switch',?,'recorded',?,?)",
      ).run(
        next,
        JSON.stringify({ expected, rollback }),
        new Date().toISOString(),
      )
    }).immediate()
    sync()
    return describe()
  }
  return {
    describe,
    change,
    active: () => {
      const c = current()
      if (sha(c.manifest_json) !== c.digest) conflict('技能绑定校验失败')
      return c.digest as string
    },
  }
}
