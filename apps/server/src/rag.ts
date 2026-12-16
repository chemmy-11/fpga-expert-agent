import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { amd, search } from './amd.ts'
import { amdTerms } from '../../../packages/contracts/src/index.ts'
import { WorkspaceError } from './workspace.ts'
import { now } from './mock.ts'

type AmdTerm = (typeof amdTerms)[number]
export type RagDependencies = {
  lookup?: typeof search
  clock?: () => number
  memory?: () => { rss: number; heapUsed?: number }
}
export type RagCase = {
  term: AmdTerm
  latencyMs: number
  cards: number
  exactCards: number
  hit: boolean
  expected: AmdTerm
  warnings: string[]
  error?: string
}

const dataset = 'amd-local-rag-v1'
const recallDefinition =
  'recall = hits / (total - unavailable); null when (total - unavailable) = 0'
const resourceNote =
  '当前 Node 工作台进程的 process.memoryUsage() 前后差值：rssDelta = rssAfter - rssBefore，heapUsed 为评测结束时点；仅代表工作台侧开销，不代表 AMD 本地部署进程的内存占用。'

// Local cards must match the intent of the doc-search term, not merely exist.
const expectedPatterns: Record<AmdTerm, RegExp> = {
  report_timing_summary: /report[\s_-]*timing[\s_-]*summary/i,
  report_cdc: /report[\s_-]*cdc/i,
  report_drc: /report[\s_-]*drc/i,
  create_clock: /create[\s_-]*clock/i,
  set_input_delay: /set[\s_-]*input[\s_-]*delay/i,
  UG903: /\bug[\s_-]*903\b/i,
  UG906: /\bug[\s_-]*906\b/i,
  UG949: /\bug[\s_-]*949\b/i,
  report_clocks: /report[\s_-]*clocks/i,
  check_timing: /check[\s_-]*timing/i,
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string'
  )
    return (error as { message: string }).message
  return error === undefined ? '' : String(error)
}

export function ragEvaluations(
  db: Database.Database,
  deps: RagDependencies = {},
) {
  const lookup = deps.lookup ?? search
  const clock = deps.clock ?? (() => performance.now())
  const memory = deps.memory ?? (() => process.memoryUsage())

  async function evaluateCase(term: AmdTerm): Promise<RagCase> {
    let failure: unknown,
      failed = false
    const observed: typeof search = async (url, query) => {
      try {
        return await lookup(url, query)
      } catch (error) {
        failed = true
        failure = error
        throw error
      }
    }
    const started = clock()
    const result = await amd(
      { term, mode: 'local', onlineAllowed: false },
      observed,
    )
    const latencyMs = Math.max(0, clock() - started)
    const cards = Array.isArray(result.cards) ? result.cards : []
    const warnings = [...result.warnings]
    const exactCards = cards.filter((card: any) => card?.exact === true).length
    const hit = cards.some(
      (card: any) =>
        card?.exact === true &&
        typeof card?.text === 'string' &&
        expectedPatterns[term].test(card.text),
    )
    const unavailable = warnings.includes('DOC_LOCAL_UNAVAILABLE')
    const item: RagCase = {
      term,
      latencyMs,
      cards: cards.length,
      exactCards,
      hit,
      expected: term,
      warnings,
    }
    if (unavailable)
      item.error =
        (failed ? errorMessage(failure) : '') || 'DOC_LOCAL_UNAVAILABLE'
    return item
  }

  function normalizeTerms(input: { terms?: AmdTerm[] } = {}) {
    if (input.terms === undefined) return [...amdTerms]
    if (!Array.isArray(input.terms) || !input.terms.length)
      throw new WorkspaceError('terms 至少包含一个检查词', 400)
    const terms: AmdTerm[] = []
    for (const term of input.terms) {
      if (!amdTerms.includes(term))
        throw new WorkspaceError('未知的 AMD RAG 检查词: ' + String(term), 400)
      if (!terms.includes(term)) terms.push(term)
    }
    return terms
  }

  async function evaluate(input: { terms?: AmdTerm[] } = {}) {
    const terms = normalizeTerms(input)
    const before = memory()
    const cases: RagCase[] = []
    for (const term of terms) cases.push(await evaluateCase(term))
    const after = memory()
    const total = cases.length
    const hits = cases.filter((item) => item.hit).length
    const unavailable = cases.filter((item) =>
      item.warnings.includes('DOC_LOCAL_UNAVAILABLE'),
    ).length
    const available = total - unavailable
    const latencies = cases.map((item) => item.latencyMs)
    const sorted = [...latencies].sort((a, b) => a - b)
    // Unavailable cases are excluded from the recall denominator; if none
    // remain, recall is null rather than a misleading zero. p95 uses the
    // nearest-rank definition (a measured case, not an interpolated value).
    const summary = {
      total,
      hits,
      unavailable,
      recall: available > 0 ? hits / available : null,
      recallDefinition,
      avgLatencyMs: total
        ? latencies.reduce((sum, value) => sum + value, 0) / total
        : 0,
      maxLatencyMs: total ? sorted[total - 1] : 0,
      p95LatencyMs: total
        ? sorted[Math.max(0, Math.ceil(total * 0.95) - 1)]
        : 0,
      warnings: Array.from(new Set(cases.flatMap((item) => item.warnings))),
    }
    const createdAt = now(),
      id = randomUUID(),
      rssBefore = before.rss,
      rssAfter = after.rss
    const result = {
      id,
      createdAt,
      dataset,
      cases,
      summary,
      resources: {
        rssBefore,
        rssAfter,
        rssDelta: rssAfter - rssBefore,
        heapUsed: after.heapUsed ?? 0,
        note: resourceNote,
      },
    }
    db.prepare(
      'INSERT INTO rag_evaluations(id,result_json,created_at) VALUES(?,?,?)',
    ).run(id, JSON.stringify(result), createdAt)
    return result
  }

  function list() {
    const rows = db
      .prepare(
        'SELECT result_json FROM rag_evaluations ORDER BY created_at DESC,rowid DESC LIMIT 10',
      )
      .all() as { result_json: string }[]
    return rows.map((row) => JSON.parse(row.result_json))
  }

  return { evaluate, list }
}
