import { test, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { ledger } from '../../packages/runner/src/ledger.ts'
import { inspect } from '../../packages/runner/src/verify.ts'
import { inputs, sha } from '../../packages/runner/src/recipe.ts'
test('two Node clients race the same submission and only one claim wins', async () => {
  const path = mkdtempSync(join(tmpdir(), 'queue-'))
  const id = randomUUID(),
    q = ledger(path)
  try {
    const client = async () =>
      promisify(execFile)(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
 import {ledger} from './packages/runner/src/ledger.ts'
 const q=ledger(process.argv[1])
 q.submit(process.argv[2],'arb3')
 console.log(q.claim()?.id??'other')
 q.db.close()
 `,
          path,
          id,
        ],
        { windowsHide: true },
      )
    const both = await Promise.all([client(), client()])
    expect(both.filter((r) => r.stdout.trim() === id)).toHaveLength(1)
    expect(q.get(id).state).toBe('starting')
    q.cancel(id)
    expect(q.claim()).toBeUndefined()
    const altered = randomUUID()
    q.submit(altered, 'dcp')
    q.db.prepare("update queue set kind='arb3' where id=?").run(altered)
    expect(q.claim()).toBeUndefined()
    expect(q.get(altered).state).toBe('failed')
  } finally {
    q.db.close()
    rmSync(path, { recursive: true, force: true, maxRetries: 5 })
  }
}, 20000)
test('bad owner nonce, old process receipt and mismatched hash never pass', () => {
  const path = mkdtempSync(join(tmpdir(), 'receipt-'))
  try {
    const row = {
      id: '1'.repeat(16),
      kind: 'arb3' as const,
      nonce: randomUUID(),
      state: 'succeeded',
    }
    const started = new Date().toISOString()
    const write = (n: string, v: object) =>
      writeFileSync(join(path, n), JSON.stringify(v))
    const steps = [
      'pos_compile',
      'pos_elab',
      'pos_sim',
      'neg_compile',
      'neg_elab',
      'neg_sim',
    ].map((name) => ({
      name,
      code: 0,
      command: 'test',
      time: started,
      hash: sha('correct'),
    }))
    const owner = { ...row, birth: Date.now() - 1, started }
    write('owner.json', { ...owner, nonce: randomUUID() })
    write('inputs.json', { recipe: 'arb3', files: inputs('arb3') })
    write('result.json', { ...row, steps, completed: started })
    const reason = () => inspect(path, row).findings[0].reason
    expect(reason()).toContain('owner')
    write('owner.json', owner)
    write('result.json', { ...row, steps, completed: '2000-01-01T00:00:00Z' })
    expect(reason()).toContain('owner')
    write('result.json', { ...row, steps, completed: started })
    writeFileSync(join(path, 'pos_compile.log'), 'altered')
    expect(reason()).toContain('hash mismatch')
  } finally {
    rmSync(path, { recursive: true, force: true })
  }
})
