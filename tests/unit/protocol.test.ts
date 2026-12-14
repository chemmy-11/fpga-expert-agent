import { test, expect } from 'vitest'
import {
  frames,
  eventGate,
  canApprove,
} from '../../packages/runtime/src/protocol.ts'
test('half frames, duplicate, reordered, late and foreign events', () => {
  const accept = eventGate('one'),
    seen: number[] = []
  const read = frames((m) => {
    if (accept(m.params)) seen.push(m.params.event.seq)
  })
  function emit(seq: number, type: string, turn = 1, sessionId = 'one') {
    const s =
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session.event',
        params: { sessionId, event: { seq, type, data: { turn } } },
      }) + '\n'
    read(s.slice(0, 15))
    read(s.slice(15))
  }
  emit(0, 'turn/end')
  emit(1, 'turn/start', 1, 'other')
  emit(2, 'turn/start')
  emit(5, 'assistant/message')
  emit(5, 'assistant/message')
  emit(3, 'assistant/message')
  emit(6, 'turn/end', 0)
  emit(7, 'turn/end')
  emit(8, 'turn/start', 2)
  expect(seen).toEqual([2, 5, 7])
  expect(() => read('{bad}\n')).toThrow()
  expect(() => frames(() => {}, 4)('中文')).toThrow()
})
test('approval binds to a parameterless allowed tool with call ID', () => {
  const name = 'mcp__expert_project__project_get'
  expect(canApprove('id', name, {})).toBe(true)
  expect(canApprove(undefined, name, {})).toBe(false)
  expect(canApprove('id', name, { path: '../' })).toBe(false)
  expect(canApprove('id', 'run_tcl', {})).toBe(false)
})
