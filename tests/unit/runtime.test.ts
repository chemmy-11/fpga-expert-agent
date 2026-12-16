import { test, expect } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTurn } from '../../packages/runtime/src/index.ts'
test('DSH sessions, tool boundary, fragments and route change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-sdk-'))
  const seen: any[] = []
  const ids: string[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const data of req) raw += data
    const body = JSON.parse(raw)
    seen.push(body)
    ids.push(String(req.headers['x-opencode-session']))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    send({ role: 'assistant' })
    if (seen.length === 1) {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_123',
            type: 'function',
            function: {
              name: 'mcp__expert_project__project_get',
              arguments: '{}',
            },
          },
        ],
      })
      send({}, 'tool_calls')
    } else {
      send({ content: '工程' })
      await new Promise((r) => setTimeout(r, 60))
      send({ content: '回答' })
      send({}, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + (server.address() as any).port + '/v1'
  try {
    for (const mode of ['chat', 'build'] as const) {
      let profile: string | undefined
      for (const model of mode === 'chat' ? ['test-a', 'test-b'] : ['test-a']) {
        const parts: string[] = []
        const run = () =>
          runTurn({
            home: join(dir, mode),
            mode,
            sessionId: 'test-' + mode,
            route: { endpoint, model, key: 'test' },
            text: '测试' + model,
            snapshot: mode + '-data',
            signal: AbortSignal.timeout(25000),
            profile,
            onProfile: (h) => (profile = h),
            onQueued: () => {},
            onDelta: (t) => parts.push(t),
            cancel: () => {},
            request: async (_id, _method, _params, ok) => ({
              outcome: ok ? 'allowed-once' : 'rejected',
            }),
          })
        expect(await run()).toBe('工程回答')
        expect(parts).toEqual(['工程', '回答'])
        expect(seen.at(-1).model).toBe(model)
        expect(ids.at(-1)).toBe('test-' + mode)
        expect(
          seen
            .at(-1)
            .tools.map((t: any) => t.function.name)
            .sort(),
        ).toEqual([
          'ask_user_question',
          'mcp__expert_kb__amd_doc_search',
          'mcp__expert_kb__kb_search',
          'mcp__expert_kb__skill_list',
          'mcp__expert_kb__skill_read',
          'mcp__expert_project__project_get',
          'mcp__expert_vivado__parse_xpr',
          'mcp__expert_vivado__xdc_lint',
        ])
        if (model === 'test-b')
          expect(JSON.stringify(seen.at(-1).messages)).toContain('测试test-a')
        if (mode === 'build')
          expect(JSON.stringify(seen.at(-1).messages)).not.toContain(
            'chat-data',
          )
        if (mode === 'chat' && model === 'test-a')
          expect(JSON.stringify(seen.at(-1).messages)).toContain('chat-data')
        const valid = profile
        profile = 'invalid'
        await expect(run()).rejects.toThrow('profile')
        profile = valid
      }
    }
  } finally {
    server.close()
    server.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}, 90000)

test('expert MCP tool calls reach the gateway with validated arguments and return results to the model', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-tools-'))
  const seen: any[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    seen.push(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-tools',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    send({ role: 'assistant' })
    if (seen.length === 1) {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_skill_1',
            type: 'function',
            function: {
              name: 'mcp__expert_kb__skill_read',
              arguments: JSON.stringify({ name: 'fpga-review-playbook' }),
            },
          },
        ],
      })
      send({}, 'tool_calls')
    } else {
      send({ content: '已按专属技能完成检查' })
      send({}, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + (server.address() as any).port + '/v1'
  try {
    const calls: any[] = []
    const results: any[] = []
    const answer = await runTurn({
      home: join(dir, 'home'),
      mode: 'build',
      sessionId: 'tools-build',
      route: { endpoint, model: 'tool-test', key: 'fake' },
      text: '按行动手册复核工程',
      signal: AbortSignal.timeout(30000),
      onProfile: () => {},
      onQueued: () => {},
      onDelta: () => {},
      request: async (_id, method, params, permitted) => {
        const allowed = permitted && method === 'approval/request'
        return method === 'approval/request'
          ? { outcome: allowed ? 'allowed-once' : 'rejected' }
          : { cancelled: true }
      },
      callTool: async (name, args) => {
        calls.push({ name, args })
        return {
          content: [{ type: 'text', text: '行动手册：先读证据再给结论' }],
          structuredContent: {
            kind: 'skill',
            summary: '本机专属行动手册 v1.0.0 · 已加载',
          },
        }
      },
      onToolResult: (event) => results.push(event),
      cancel: () => {},
    })
    expect(answer).toBe('已按专属技能完成检查')
    expect(seen[0].messages[0]).toMatchObject({ role: 'system' })
    expect(String(seen[0].messages[0].content)).toContain(
      'FPGA Expert Agent 作业章程',
    )
    expect(calls).toEqual([
      {
        name: 'mcp__expert_kb__skill_read',
        args: { name: 'fpga-review-playbook' },
      },
    ])
    expect(results.at(-1)).toMatchObject({
      callId: 'call_skill_1',
      isError: false,
    })
    expect(JSON.stringify(seen.at(-1).messages)).toContain(
      '行动手册：先读证据再给结论',
    )
  } finally {
    server.close()
    server.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}, 90000)

test('DeepSeek thinking effort reaches the upstream as thinking + reasoning_effort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-reasoning-'))
  const seen: any[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const data of req) raw += data
    const body = JSON.parse(raw)
    seen.push(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-reasoning',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    send({ role: 'assistant' })
    send({ content: '思考完成' })
    send({}, 'stop')
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + (server.address() as any).port + '/v1'
  try {
    for (const [effort, wire] of [
      ['max', 'max'],
      ['low', 'low'],
      ['off', undefined],
    ] as const) {
      const parts: string[] = []
      const result = await runTurn({
        home: join(dir, effort),
        mode: 'chat',
        sessionId: 'reasoning-' + effort,
        route: { model: 'deepseek-flash', endpoint, key: 'fake' },
        reasoningEffort: effort,
        text: '测试思考深度',
        signal: AbortSignal.timeout(25000),
        onProfile: () => {},
        onQueued: () => {},
        onDelta: (text) => parts.push(text),
        cancel: () => {},
        request: async () => ({ outcome: 'rejected' }),
      })
      expect(result).toBe('思考完成')
      expect(parts.join('')).toBe('思考完成')
      const body = seen.at(-1)
      expect(body.model).toBe('deepseek-flash')
      if (wire) {
        expect(body.thinking).toEqual({ type: 'enabled' })
        expect(body.reasoning_effort).toBe(wire)
      } else {
        expect(body.thinking).toEqual({ type: 'disabled' })
        expect(body.reasoning_effort).toBeUndefined()
      }
    }
  } finally {
    server.close()
    server.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}, 90000)
