import { z } from 'zod'
import { amdQuery } from '../../../packages/contracts/src/index.ts'
const online = 'https://ross.amd.com/mcp/doc-search'
export async function search(url: string, term: string) {
  let id = 0,
    session = '',
    protocol = '2025-06-18'
  const signal = AbortSignal.timeout(15000)
  async function send(method: string, params?: any) {
    const notify = method.startsWith('notifications/')
    const r = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'MCP-Protocol-Version': protocol,
        ...(session ? { 'Mcp-Session-Id': session } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: notify ? undefined : ++id,
        method,
        params,
      }),
    })
    if (!r.ok) throw Error('AMD HTTP ' + r.status)
    session = r.headers.get('mcp-session-id') ?? session
    if (notify) {
      await r.body?.cancel()
      return
    }
    const s = await r.text()
    const messages = r.headers
      .get('content-type')
      ?.includes('text/event-stream')
      ? s
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => JSON.parse(l.slice(5)))
      : [JSON.parse(s)].flat()
    const result = messages.find((m) => m.id === id)?.result
    if (!result || result.isError)
      throw Error('bad response ' + method + ' ' + messages[0]?.error?.code)
    return result
  }
  const hello = await send('initialize', {
    protocolVersion: protocol,
    capabilities: {},
    clientInfo: { name: 'fpe', version: '1.1.1' },
  })
  protocol = hello.protocolVersion
  await send('notifications/initialized')
  const tool = (await send('tools/list')).tools.find(
    (t: any) => t.name === 'vivado_doc_search',
  )
  if (!tool?.inputSchema?.properties?.query) throw Error('schema')
  const args: any = { query: term }
  for (const [k, v] of Object.entries({
    limit: 5,
    alpha: 0.8,
    version: '2023.1',
  }))
    if (tool.inputSchema.properties[k])
      args[k] = tool.inputSchema.properties[k].type === 'array' ? [v] : v
  const data = await send('tools/call', { name: tool.name, arguments: args })
  return data.content
    .filter((c: any) => c.type === 'text')
    .flatMap((c: any) => c.text.split(/(?=DOC #)/))
    .filter((t: string) => t.trim().length > 10)
    .map((text: string) => {
      const versions = text.match(/^version:\s*(.+)$/im)?.[1] ?? 'unknown'
      const link = text.match(
        /^url:\s*(https:\/\/(?:docs|adaptivesupport)\.amd\.com\/\S+)/im,
      )?.[1]
      return {
        endpoint: url,
        versions,
        exact: /\b2023\.1\b/.test(versions),
        link,
        text: text.slice(0, 6000),
        at: new Date().toISOString(),
      }
    })
}
export async function amd(p: z.infer<typeof amdQuery>, lookup = search) {
  const cards: any[] = [],
    warnings: string[] = []
  if (p.mode !== 'online') {
    try {
      cards.push(
        ...(await lookup('http://127.0.0.1:8080/mcp/doc-search', p.term)),
      )
    } catch {
      warnings.push('DOC_LOCAL_UNAVAILABLE')
    }
  }
  if (p.mode !== 'local' && !cards.some((c) => c.exact)) {
    if (!p.onlineAllowed) warnings.push('未允许联网')
    else
      try {
        cards.push(...(await lookup(online, p.term)))
      } catch {
        warnings.push('DOC_ONLINE_UNAVAILABLE')
      }
  }
  return {
    cards: cards.sort((a, b) => Number(b.exact) - Number(a.exact)),
    warnings,
  }
}
