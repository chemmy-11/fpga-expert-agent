import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
export type Route = { model: string; endpoint: string; key: string }
export const projectTool = 'mcp__expert_project__project_get'
export const expertTools = {
  amdDocSearch: 'mcp__expert_kb__amd_doc_search',
  kbSearch: 'mcp__expert_kb__kb_search',
  skillList: 'mcp__expert_kb__skill_list',
  skillRead: 'mcp__expert_kb__skill_read',
  parseXpr: 'mcp__expert_vivado__parse_xpr',
  xdcLint: 'mcp__expert_vivado__xdc_lint',
} as const
export const allowed = new Set<string>([
  projectTool,
  ...Object.values(expertTools),
  'ask_user_question',
])
// DSH emits complete messages. Tap public content only, never reasoning or tool arguments.
export async function gateway(
  route: Route,
  sessionId: string,
  signal: AbortSignal,
  delta: (text: string) => void,
) {
  let failure = ''
  const token = randomUUID()
  const server = createServer(async (req, res) => {
    const idle = new AbortController()
    let watchdog: NodeJS.Timeout | undefined
    const reset = () => {
      clearTimeout(watchdog)
      watchdog = setTimeout(() => idle.abort(), 60000)
    }
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/v1/chat/completions' ||
        req.headers.authorization !== 'Bearer ' + token ||
        req.headers.origin
      ) {
        res.writeHead(403).end()
        return
      }
      if (failure) {
        res.writeHead(400).end()
        return
      }
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 4_000_000) throw Error()
      }
      const input = JSON.parse(body)
      const discovery = new Set([
        'list_mcp_resources',
        'list_mcp_resource_templates',
        'read_mcp_resource',
      ])
      input.tools = (input.tools ?? []).filter(
        (t: any) => !discovery.has(t.function?.name),
      )
      body = JSON.stringify(input)
      const names: string[] = (input.tools ?? []).map(
        (t: any) => t.function?.name,
      )
      if (
        input.model !== route.model ||
        !input.stream ||
        !names.includes(projectTool) ||
        names.some((n) => !allowed.has(n))
      ) {
        failure = '模型或工具清单不匹配'
        res.writeHead(400).end()
        return
      }
      reset()
      const upstream = await fetch(route.endpoint + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, idle.signal]),
        headers: {
          'x-opencode-session': sessionId,
          ...(route.key ? { Authorization: 'Bearer ' + route.key } : {}),
          'Content-Type': 'application/json',
        },
        body,
      })
      if (!upstream.ok || !upstream.body) {
        failure = 'HTTP ' + upstream.status
        const reason = await upstream.text()
        const fields = [
          'max_tokens',
          'max_completion_tokens',
          'stream_options',
          'unsupported',
          'invalid',
          'tool_choice',
          'tools',
          'schema',
          'reasoning',
          'temperature',
          'model',
          'quota',
          'key',
          'provider',
          'balance',
          'billing',
          'subscription',
          'payment',
          'limit',
          'request',
          'expired',
          'access',
          'thinking',
          'messages',
          'credit',
          'insufficient',
          'permission',
          'budget',
          'disabled',
          'not found',
          'user agent',
          'allowed',
        ].filter((x) => reason.toLowerCase().includes(x))
        if (fields.length) failure += ' (' + fields.join(', ') + ')'
        res.writeHead(400).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const decoder = new TextDecoder()
      let pending = '',
        hasOutput = false,
        complete = false
      for await (const bytes of upstream.body) {
        if (signal.aborted) break
        reset()
        pending += decoder.decode(bytes, { stream: true })
        const lines = pending.split('\n')
        pending = lines.pop()!
        if (pending.length > 1048576) throw Error()
        for (const line of lines) {
          if (line.startsWith('data:') && line.slice(5).trim() === '[DONE]')
            complete = true
          if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]')
            continue
          const fragment = JSON.parse(line.slice(5)).choices?.[0]?.delta
          const text = fragment?.content
          if (fragment?.tool_calls?.length || text?.trim()) hasOutput = true
          if (typeof text === 'string' && text) delta(text)
        }
        res.write(bytes)
      }
      if (!complete) failure = '流式响应提前断开'
      else if (!hasOutput) failure = '模型返回空消息'
      res.end()
    } catch (e: any) {
      failure = idle.signal.aborted
        ? '模型响应超时'
        : '网络或协议异常 ' +
          String(e.cause?.code ?? '').replace(/[^A-Z_]/g, '')
      if (!res.headersSent) res.writeHead(400)
      res.end()
    } finally {
      clearTimeout(watchdog)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  return {
    status: () => failure,
    token,
    url: 'http://127.0.0.1:' + port + '/v1',
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
