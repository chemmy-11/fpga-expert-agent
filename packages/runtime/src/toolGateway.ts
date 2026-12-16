import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

export type ToolCallResult = {
  isError?: boolean
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
}
export type ExpertToolHandler = (
  name: string,
  args: Record<string, unknown>,
) => Promise<ToolCallResult>

const unavailable = (): ToolCallResult => ({
  isError: true,
  content: [
    {
      type: 'text',
      text: '工具在本轮不可用，请改为基于已附加材料回答并说明缺口。',
    },
  ],
})

// A per-turn loopback endpoint for the stdio MCP bridges. The bridge receives
// only this ephemeral URL/token, never a database handle or provider key.
export async function toolGateway(handler?: ExpertToolHandler) {
  const token = randomUUID()
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/call' ||
        req.headers.authorization !== 'Bearer ' + token ||
        req.headers.origin
      ) {
        res.writeHead(403).end()
        return
      }
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 100_000) throw Error('oversize')
      }
      const input = JSON.parse(raw)
      if (
        !input ||
        typeof input.name !== 'string' ||
        !input.args ||
        typeof input.args !== 'object' ||
        Array.isArray(input.args)
      )
        throw Error('invalid')
      const result = await (handler
        ? handler(input.name, input.args)
        : Promise.resolve(unavailable()))
      const text = JSON.stringify(result)
      if (text.length > 256_000) throw Error('oversize')
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(text)
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  return {
    token,
    url: 'http://127.0.0.1:' + port + '/call',
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
