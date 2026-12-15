// Offline policy and evidence checks only. This module intentionally has no device or network dependency.
import { z } from 'zod'
import type Database from 'better-sqlite3'
import { sha } from './recipe.ts'
const word = z.string().trim().min(1).max(256)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const scope = z.strictObject({
  nonce: z.uuid(),
  owner: word,
  machine: word,
  server: word,
  cable: word,
  target: word,
  device: word,
  part: word,
  job: word,
  bit: hash,
  ltx: hash.nullable(),
  elf: hash.nullable(),
  limits: hash,
  session: word,
  action: z.enum([
    'program',
    'ila_capture',
    'stimulus',
    'vio_read',
    'vio_write',
  ]),
  expires: z.number().int().positive(),
})
type Scope = z.infer<typeof scope>
export function simulator(db: Database.Database) {
  const key = (p: Scope) => sha(JSON.stringify(scope.parse(p)))
  db.exec(
    'CREATE TABLE IF NOT EXISTS simulated_grants(nonce TEXT PRIMARY KEY, digest TEXT NOT NULL,state TEXT NOT NULL)',
  )
  return {
    register(p: Scope) {
      db.prepare("INSERT INTO simulated_grants VALUES(?,?,'pending')").run(
        p.nonce,
        key(p),
      )
    },
    revoke(nonce: string) {
      db.prepare(
        "UPDATE simulated_grants SET state='revoked' WHERE nonce=? AND state='pending'",
      ).run(nonce)
    },
    consume(actual: unknown, at = Date.now()) {
      const result = scope.safeParse(actual)
      if (!result.success || !Number.isFinite(at)) return false
      const p = result.data
      if (p.expires <= at || (p.action === 'ila_capture' && !p.ltx))
        return false
      return (
        db
          .prepare(
            "UPDATE simulated_grants SET state='used' WHERE nonce=? AND digest=? AND state='pending'",
          )
          .run(p.nonce, key(p)).changes === 1
      )
    },
  }
}
type Sample = { seq: number; bytes: Buffer }
type Capture = {
  nic: string
  peer: string
  ready: boolean
  timedOut: boolean
  sent: Sample[]
  received: Sample[]
}
export function checkEcho(
  plan: { nic: string; peer: string; vectors: Sample[] },
  c: Capture,
) {
  const result = (reason: string, seq?: number, offset?: number) => ({
    pass: reason === 'matched',
    reason,
    seq,
    offset,
    sent: c.sent.length,
    received: c.received.length,
  })
  const expected = new Map(plan.vectors.map((s) => [s.seq, s.bytes]))
  if (
    !plan.nic ||
    !plan.peer ||
    !expected.size ||
    expected.size !== plan.vectors.length ||
    plan.vectors.some(
      (v) => !Number.isSafeInteger(v.seq) || v.seq < 0 || !v.bytes.length,
    )
  )
    return result('invalid_plan')
  if (!c.ready || c.nic !== plan.nic || c.peer !== plan.peer || c.timedOut)
    return result('invalid_capture')
  for (const list of [c.sent, c.received]) {
    const seen = new Set<number>()
    for (const { seq, bytes } of list) {
      const raw = expected.get(seq)
      if (!raw || seen.has(seq)) return result('duplicate_or_unknown', seq)
      seen.add(seq)
      if (bytes.length !== raw.length) return result('length', seq)
      const offset = raw.findIndex((b, i) => bytes[i] !== b)
      if (offset >= 0) return result('mismatch', seq, offset)
    }
    if (seen.size !== expected.size) return result('missing')
  }
  return result('matched')
}
