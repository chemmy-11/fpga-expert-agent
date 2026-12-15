import type { FastifyInstance } from 'fastify'
import { randomBytes, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
const nonce = () => randomBytes(32).toString('hex')
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const ticket = (dir: string) => join(dir, 'app', 'launch.json')
export function issue(dir: string) {
  const code = nonce()
  mkdirSync(join(dir, 'app'), { recursive: true })
  writeFileSync(
    ticket(dir),
    JSON.stringify({ digest: hash(code), expires: Date.now() + 120000 }),
    { mode: 0o600 },
  )
  return code
}
export function access(server: FastifyInstance, dir: string, port: number) {
  const sessions = new Map<string, { expires: number; csrf: string }>()
  const name = 'fpe_' + port
  server.addHook('onRequest', async (req, reply) => {
    const host = '127.0.0.1:' + (port || req.socket.localPort)
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      (req.method === 'POST' && req.headers.origin !== 'http://' + host)
    )
      return reply.code(403).send({ error: { message: '仅接受本机同源请求' } })
    const path = req.routeOptions.url
    if (!path?.startsWith('/api/')) return
    reply.header('Cache-Control', 'no-store')
    if (path === '/api/v1/access' && req.method === 'POST') return
    const token = req.headers.cookie
      ?.split(/;\s*/)
      .find((c) => c.startsWith(name + '='))
      ?.slice(name.length + 1)
    const entry = token ? sessions.get(hash(token)) : undefined
    if (!entry || Date.now() >= entry.expires)
      return reply
        .code(401)
        .send({ error: { message: '请用 Open-Workbench.ps1 重新打开工作台' } })
    if (path === '/api/v1/access') reply.header('X-FPE-CSRF', entry.csrf)
    if (req.method === 'POST' && req.headers['x-fpe-csrf'] !== entry.csrf)
      return reply
        .code(403)
        .send({ error: { message: '本机会话校验失败，请刷新' } })
  })
  server.get('/api/v1/access', async () => ({ ok: true }))
  server.post('/api/v1/access', async (req, reply) => {
    const code = (req.body as any)?.code
    if (typeof code === 'string' && /^[a-f0-9]{64}$/.test(code)) {
      try {
        const grant = JSON.parse(readFileSync(ticket(dir), 'utf8'))
        if (hash(code) === grant.digest && grant.expires > Date.now()) {
          unlinkSync(ticket(dir))
          const token = nonce(),
            csrf = nonce()
          for (const [k, v] of sessions)
            if (v.expires <= Date.now()) sessions.delete(k)
          sessions.set(hash(token), {
            csrf,
            expires: Date.now() + 12 * 3600000,
          })
          reply.header(
            'Set-Cookie',
            name + '=' + token + '; HttpOnly; SameSite=Strict; Path=/api/v1',
          )
          reply.header('X-FPE-CSRF', csrf)
          return { ok: true }
        }
      } catch {}
    }
    return reply.code(401).send({ error: { message: '启动码已用过或已过期' } })
  })
}
