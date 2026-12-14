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
export function canApprove(call: unknown, name: unknown, params: any) {
  return (
    typeof call === 'string' &&
    name === 'mcp__expert_project__project_get' &&
    params != null &&
    typeof params === 'object' &&
    !Array.isArray(params) &&
    Object.keys(params).length === 0
  )
}
