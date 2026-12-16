import { expertTools, projectTool } from './gateway.ts'
// A new gate belongs to exactly one process and one prompt.
export function eventGate(sessionId: string) {
  let turn: number | undefined,
    last = -1,
    closed = false
  return (p: any) => {
    if (closed || p?.sessionId !== sessionId) return false
    const { seq, type, data } = p.event ?? {}
    if (
      !Number.isSafeInteger(seq) ||
      seq <= last ||
      !Number.isSafeInteger(data?.turn)
    )
      return false
    if (type === 'turn/start') {
      if (turn !== undefined) return false
      turn = data.turn
    }
    if (turn === undefined || turn !== data.turn) return false
    last = seq
    if (type === 'turn/end') closed = true
    return true
  }
}
export function frames(receive: (message: any) => void, limit = 2097152) {
  let tail = ''
  return (chunk: string) => {
    const lines = (tail + chunk).split('\n')
    tail = lines.pop()!
    if (Buffer.byteLength(tail) > limit) throw Error('oversize')
    for (const line of lines) {
      if (Buffer.byteLength(line) > limit) throw Error('oversize')
      if (!line.trim()) continue
      const m = JSON.parse(line)
      if (m?.jsonrpc !== '2.0' || (!m.method && m.id === undefined))
        throw Error('invalid frame')
      receive(m)
    }
  }
}
const amdTerms = new Set([
  'report_timing_summary',
  'report_cdc',
  'report_drc',
  'create_clock',
  'set_input_delay',
  'UG903',
  'UG906',
  'UG949',
  'report_clocks',
  'check_timing',
])
export function toolArguments(
  raw: unknown,
): Record<string, unknown> | undefined {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (
    value == null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return undefined
  return value as Record<string, unknown>
}
function exact(args: Record<string, unknown>, keys: string[]) {
  const own = Object.keys(args)
  return own.length === keys.length && keys.every((key) => own.includes(key))
}
export function canApprove(call: unknown, name: unknown, params: unknown) {
  if (typeof call !== 'string' || !call) return false
  const args = toolArguments(params)
  if (!args) return false
  if (name === projectTool || name === expertTools.skillList)
    return exact(args, [])
  if (name === expertTools.parseXpr || name === expertTools.xdcLint)
    return exact(args, [])
  if (name === expertTools.amdDocSearch)
    return (
      exact(args, ['term']) &&
      typeof args.term === 'string' &&
      amdTerms.has(args.term)
    )
  if (name === expertTools.kbSearch)
    return (
      exact(args, ['query']) &&
      typeof args.query === 'string' &&
      args.query.trim().length > 0 &&
      args.query.length <= 100
    )
  if (name === expertTools.skillRead)
    return (
      exact(args, ['name']) &&
      typeof args.name === 'string' &&
      /^[a-z0-9][a-z0-9-]{1,79}$/.test(args.name)
    )
  return false
}
