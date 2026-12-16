import type Database from 'better-sqlite3'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { liveService } from './live.ts'
import { tasks } from './tasks.ts'
import { edits } from './changes.ts'
import { amd } from './amd.ts'
import { regress } from './regress.ts'
import { createTerminalManager } from './terminal.ts'
import { createRagService } from './ragService.ts'
import {
  draft,
  editInput,
  upload,
  amdQuery,
  ragEval,
  regressionCreate,
  regressionCandidate,
  regressionRerun,
  regressionMatrix,
  id,
  editRead,
  manualReview,
  skillSwitch,
  review,
  confirm,
} from '../../../packages/contracts/src/index.ts'
import { digest, sha } from '../../../packages/runner/src/recipe.ts'
import { inspect, scrub } from '../../../packages/runner/src/verify.ts'
import { WorkspaceError } from './workspace.ts'
import { now } from './mock.ts'

export function operations(
  server: FastifyInstance,
  db: Database.Database,
  live: ReturnType<typeof liveService>,
  dir: string,
) {
  const t = tasks(db, live.ws, dir, live.create),
    e = edits(db, live.ws, dir),
    kb = live.kb,
    r = regress(db, dir, { tasks: t }),
    terminals = createTerminalManager(),
    ragService = createRagService({ cwd: process.cwd() })
  const int = setInterval(() => {
    try {
      t.dispatch()
    } catch {
      server.log.error('Task reconciliation failed')
    }
  }, 2000)
  int.unref()
  server.addHook('onClose', async () => {
    clearInterval(int)
    terminals.closeAll()
    ragService.close()
    t.close()
  })
  server.register(async (s) => {
    s.addHook('onRequest', async (req, rep) => {
      if (
        req.method === 'POST' &&
        (req.headers['x-fpe-action'] !== 'user' ||
          (req.headers['sec-fetch-site'] &&
            req.headers['sec-fetch-site'] !== 'same-origin'))
      )
        return rep.code(403).send({ error: { message: '请在本机界面操作' } })
      rep.header('cache-control', 'no-store')
    })
    const get = (path: string, fn: (key: string, q: any) => unknown) =>
      s.get('/api/v1/' + path, async (req) => ({
        data: await fn(id.parse((req.params as any).id ?? 'local'), req.query),
      }))
    const post = <T extends z.ZodType>(
      path: string,
      schema: T,
      fn: (body: z.output<T>, key: string) => unknown,
      bodyLimit = 65536,
    ) =>
      s.post('/api/v1/' + path, { bodyLimit }, async (req) => {
        const key = id.parse((req.params as any).id ?? 'local')
        const k = id.parse(req.headers['idempotency-key'])
        const body = schema.parse(req.body)
        const hash = sha(JSON.stringify(body)),
          route = path + '/' + key
        const seen = db
          .prepare(
            "SELECT body_sha,response_json FROM requests WHERE actor='local' AND route=? AND request_key=?",
          )
          .get(route, k) as any
        if (seen) {
          if (seen.body_sha !== hash || !seen.response_json)
            throw new WorkspaceError('重试冲突', 409)
          return JSON.parse(seen.response_json)
        }
        if (path === 'changes/read' || path === 'docs/search')
          return { data: await fn(body, key) }
        const reserved = db
          .prepare(
            "INSERT OR IGNORE INTO requests VALUES('local',?,?,?,'processing',NULL,?)",
          )
          .run(route, k, hash, now())
        if (!reserved.changes)
          throw new WorkspaceError('同一请求正在处理，请稍后核对结果', 409)
        try {
          const result = { data: await fn(body, key) }
          db.prepare(
            "update requests set state='done',response_json=? where actor='local' and route=? and request_key=?",
          ).run(JSON.stringify(result), route, k)
          return result
        } catch (error) {
          db.prepare(
            "update requests set state='failed' where actor='local' and route=? and request_key=?",
          ).run(route, k)
          throw error
        }
      })
    get('tasks/:id', (p) => t.list(p))
    post('tasks', draft, (b) => t.add(b))
    post('tasks/:id/revise', draft, (b, key) => t.add(b, key))
    get('tasks/:id/plan', (key) => t.plan(key))
    post('tasks/:id/start', z.strictObject({ digest: id }), (b, key) =>
      t.start(key, b.digest),
    )
    post('tasks/:id/manual', manualReview, (b, key) => t.manual(key, b))
    post('tasks/:id/accept', review, (b, key) => t.accept(key, b))
    post('runs/:id/export', z.strictObject({}), (b, k) => t.exportRun(k))
    get('regressions', (_key, q) =>
      r.list(z.object({ project: id }).parse(q).project),
    )
    post('regressions', regressionCreate, (b) => r.create(b.projectId, b))
    get('regressions/:id', (key) => r.detail(key))
    post('regressions/:id/candidates', regressionCandidate, (b, key) =>
      r.addCandidate(key, b),
    )
    post('regressions/:id/rerun', regressionRerun.default({}), (b, key) =>
      r.rerun(key, b),
    )
    post(
      'regressions/:id/matrix',
      regressionMatrix,
      (b, key) => r.saveMatrix(key, b),
      2_000_000,
    )
    get('rag-evals', () => r.listRag())
    post('rag-evals', ragEval.default({}), (b) => r.evaluateRag(b))
    get('rag/service/status', () => ragService.status())
    post('rag/service/start', z.strictObject({}), () => ragService.start())
    const terminalAfter = z.coerce.number().int().nonnegative().default(0)
    get('terminals', () => terminals.list())
    get('terminals/:id', (key, q) =>
      terminals.snapshot(key, terminalAfter.parse(q?.after ?? 0)),
    )
    s.get('/api/v1/terminals/:id/stream', async (req, reply) => {
      const key = id.parse((req.params as any).id)
      const after = terminalAfter.parse((req.query as any)?.after ?? 0)
      terminals.snapshot(key, after)
      reply.hijack()
      const raw = reply.raw
      raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      raw.write(': connected\n\n')
      let closed = false
      let closeAfterFlush = false
      let blocked = false
      let pending: string[] = []
      let pendingBytes = 0
      const MAX_PENDING_BYTES = 1024 * 1024
      const MAX_PENDING_FRAMES = 512
      let unsubscribe: (() => void) | undefined
      const heartbeat = setInterval(() => {
        if (!closed && !raw.writableEnded && !blocked) raw.write(': ping\n\n')
      }, 15000)
      const finish = () => {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        raw.removeListener('drain', flush)
        unsubscribe?.()
        pending = []
        pendingBytes = 0
        if (!raw.writableEnded) raw.end()
      }
      const flush = () => {
        if (closed || raw.writableEnded) return
        blocked = false
        while (pending.length && !blocked && !closed) {
          const frame = pending.shift()!
          pendingBytes -= Buffer.byteLength(frame)
          let ok = true
          try {
            ok = raw.write(frame)
          } catch {
            finish()
            return
          }
          if (!ok) blocked = true
        }
        if (!blocked && pending.length === 0 && closeAfterFlush) finish()
      }
      const sendFrame = (frame: string, isFinal = false) => {
        if (closed || raw.writableEnded) return
        if (isFinal) closeAfterFlush = true
        if (blocked) {
          pending.push(frame)
          pendingBytes += Buffer.byteLength(frame)
          if (
            pendingBytes > MAX_PENDING_BYTES ||
            pending.length > MAX_PENDING_FRAMES
          ) {
            finish()
          }
          return
        }
        let ok = true
        try {
          ok = raw.write(frame)
        } catch {
          finish()
          return
        }
        if (!ok) blocked = true
        if (isFinal && ok) finish()
      }
      raw.on('drain', flush)
      raw.on('close', () => {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        raw.removeListener('drain', flush)
        unsubscribe?.()
        pending = []
        pendingBytes = 0
      })
      try {
        unsubscribe = terminals.subscribe(key, after, (event) => {
          if (closed || raw.writableEnded) return
          const final = event.type === 'state' && event.state === 'closed'
          sendFrame(
            `id: ${event.seq}\nevent: terminal\ndata: ${JSON.stringify(event)}\n\n`,
            final,
          )
        })
        if (closed) unsubscribe()
      } catch {
        finish()
      }
    })
    post(
      'terminals',
      z.strictObject({ kind: z.enum(['shell', 'mcp-vivado']) }),
      (b) => terminals.create(b.kind),
    )
    post(
      'terminals/:id/input',
      z.strictObject({ text: z.string().max(8000) }),
      (b, key) => terminals.input(key, b.text),
    )
    post('terminals/:id/interrupt', z.strictObject({}), (_b, key) =>
      terminals.interrupt(key),
    )
    post('terminals/:id/close', z.strictObject({}), (_b, key) =>
      terminals.close(key),
    )
    get('runner', () =>
      t.queue.db
        .prepare(
          'SELECT id,kind,state,stage,beat,reason,created,cancel FROM queue ORDER BY rowid DESC LIMIT 50',
        )
        .all(),
    )
    get('runner/:id/log', (k, q) =>
      t.log(k, z.string().optional().parse(q.name)),
    )
    get('runner/:id/evidence', (k) => {
      const r = t.queue.get(k)
      if (r?.state !== 'succeeded') throw new WorkspaceError('作业尚无完整收据')
      return inspect(join(dir, 'jobs', k), r)
    })
    post('runner/:id/export', z.strictObject({ digest: id }), (b, k) =>
      t.exportJob(k, b.digest),
    )
    post('runner/:id/cancel', z.strictObject({}), (b, k) => {
      t.queue.cancel(k)
      return { id: k }
    })
    get('artifacts/:id', (k) => {
      const a = db.prepare('select * from artifacts where id=?').get(k) as any
      if (!a || !/\.(log|rpt|json)$|^diagnosis$/i.test(a.kind))
        throw new WorkspaceError('仅可预览文本证据')
      const p = join(dir, 'store', 'sha256', a.sha)
      if (!existsSync(p) || digest(p) !== a.sha)
        throw new WorkspaceError('证据已变化')
      return {
        text: scrub(readFileSync(p, 'utf8').slice(0, 128000)),
        sha: a.sha,
        size: statSync(p).size,
      }
    })
    post('changes/read', editRead, (b) => {
      if (
        !db
          .prepare(
            "select 1 from sessions where id=? and project_id=? and mode='build'",
          )
          .get(b.sessionId, b.projectId)
      )
        throw new WorkspaceError('需要匹配工程的 Build 会话', 403)
      const { source } = live.ws.writable(b.projectId, b.file)
      if (Buffer.byteLength(source.text) > 500000)
        throw new WorkspaceError('文件超过编辑上限')
      return { sha: source.sha, rel: b.file.rel, text: source.text }
    })
    post('changes/propose', editInput, (b) => e.propose(b), 2100000)
    post('changes/:id/apply', confirm, (b, key) =>
      e.apply(key, b.digest, b.allow),
    )
    get('changes/:id', (key) => e.list(key))
    get('knowledge/:id', (p, q) =>
      q.q ? kb.search(p, z.string().min(1).max(100).parse(q.q)) : kb.list(p),
    )
    post('knowledge/upload', upload, (b) => kb.ingest(b), 16500000)
    post('knowledge/:id/remove', z.strictObject({ projectId: id }), (b, k) =>
      kb.remove(b.projectId, k),
    )
    post('knowledge/:id/rebuild', z.strictObject({ projectId: id }), (b, k) =>
      kb.rebuild(b.projectId, k),
    )
    post('docs/search', amdQuery, async (b) => {
      const result = await amd(b)
      const key = sha(JSON.stringify(b))
      const saved = db
        .prepare(
          "select payload_json from events where topic='amd.cached' and entity_id=? order by seq desc limit 1",
        )
        .pluck()
        .get(key)
      if (result.cards.length)
        db.prepare(
          "INSERT INTO events(workspace_id,topic,entity_id,payload_json,created_at) VALUES('demo','amd.cached',?,?,?)",
        ).run(key, JSON.stringify(result.cards), now())
      else if (saved)
        return { ...result, cards: JSON.parse(String(saved)), archived: true }
      return result
    })
    get('skills', () => t.skills.describe())
    post('skills/switch', skillSwitch, (b) =>
      t.skills.change(b.expected, b.next, b.rollback),
    )
  })
}
