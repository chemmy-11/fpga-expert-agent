import { access } from './access.ts'
import { operations } from './operations.ts'
import Fastify from 'fastify'
import { openapi } from '../../../packages/contracts/src/openapi.ts'
import staticPlugin from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { z } from 'zod'
import {
  builtinKeyInput,
  createSession,
  id,
  providerActive,
  providerInput,
  providerRemove,
  question,
  snapshot,
  type Session,
  schemas,
} from '../../../packages/contracts/src/index.ts'
import { info, openDatabase } from '../../../packages/db/src/index.ts'
import { seed, now, create, turn, hash } from './mock.ts'

import { liveService, type Options } from './live.ts'
import { WorkspaceError } from './workspace.ts'
import {
  modelSettingsView,
  modelSelections,
  removeProvider,
  resolveActiveProvider,
  saveBuiltinKey,
  saveProvider,
  setActiveProvider,
} from './providers.ts'
import { createDirectoryPicker } from './folder.ts'
import {
  mount,
  dependency,
  locationRef,
  previewRequest,
} from '../../../packages/contracts/src/index.ts'
export function app(path: string, options?: Options) {
  const server = Fastify({ bodyLimit: 32768, forceCloseConnections: true })
  const db = openDatabase(path)
  if (!options) seed(db)
  const streams = new Set<ServerResponse>()
  server.addHook('onClose', async () => {
    db.close()
  })
  server.addHook('preClose', async () => {
    await live?.close()
    for (const s of streams) s.end()
  })
  server.addHook('onRequest', async (req, rep) => {
    if (
      !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') ||
      (req.headers.origin &&
        req.headers.origin !== 'http://' + req.headers.host) ||
      (req.method === 'POST' &&
        req.headers['x-fpe'] !== (options ? 'local' : 'mock'))
    )
      return rep
        .code(403)
        .send({ error: { code: 'LOCAL_ONLY', message: '仅限本地工作台' } })
    rep.header('X-Content-Type-Options', 'nosniff')
  })
  if (options?.port !== undefined) access(server, options.dir, options.port)
  else if (options && new URL(options.route.endpoint).hostname !== '127.0.0.1')
    throw Error('non-local provider requires browser authentication')
  server.setErrorHandler((e: any, req, rep) => {
    if (e instanceof WorkspaceError)
      return rep
        .code(e.statusCode)
        .send({ error: { code: 'WORKSPACE', message: e.message } })
    const status = e instanceof z.ZodError ? 400 : (e.statusCode ?? 500)
    rep.code(status).send({
      requestId: req.id,
      error: {
        code:
          status === 409
            ? 'IDEMPOTENCY_CONFLICT'
            : status === 404
              ? 'NOT_FOUND'
              : status === 400
                ? 'INVALID_REQUEST'
                : 'ERROR',
        message:
          status === 409
            ? '会话忙、快照已变更或请求已失效，请刷新后重试'
            : status === 404
              ? '资源不存在'
              : status === 400
                ? '请检查输入参数'
                : '服务异常',
      },
    })
  })
  const fail = (statusCode: number): never => {
    throw Object.assign(Error(), { statusCode })
  }
  const getSession = (key: string) =>
    (db
      .prepare(
        'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions WHERE id=?',
      )
      .get(key) as Session | undefined) ?? fail(404)
  const cursor = () =>
    Number(db.prepare('SELECT coalesce(max(seq),0) FROM events').pluck().get())
  const eventString = (e: any) =>
    'id: ' +
    e.seq +
    '\nevent: ' +
    e.topic +
    '\ndata: ' +
    e.payload_json +
    '\n\n'
  const live = options
    ? liveService(db, options, (topic, sid) => {
        const payload_json = JSON.stringify({ sessionId: sid, v: 1 })
        const seq = db
          .prepare(
            "INSERT INTO events(workspace_id,topic,entity_id,payload_json,created_at) VALUES('demo',?,?,?,?)",
          )
          .run(topic, sid, payload_json, now()).lastInsertRowid
        for (const s of streams)
          if (!s.write(eventString({ topic, seq, payload_json }))) s.end()
      })
    : undefined
  const modelFields = () => {
    if (!options) return { model: undefined as string | undefined }
    if (options.offline)
      return { model: 'offline', modelReady: false, modelSelections: [] }
    const active = resolveActiveProvider(db, options)
    return {
      model: active.model,
      provider: active.name,
      providerId: active.id,
      modelReady: active.ready,
      modelSelections: modelSelections(db, options),
    }
  }
  const mutate = (
    route: string,
    key: unknown,
    body: unknown,
    op: () => { id: string; sessionId: string; start?: () => void },
    topic: string,
  ) => {
    const k = id.parse(key),
      digest = hash(JSON.stringify(body))
    const result = db
      .transaction(() => {
        const seen = db
          .prepare(
            "SELECT body_sha,response_json FROM requests WHERE actor='demo' AND route=? AND request_key=?",
          )
          .get(route, k) as any
        if (seen) {
          if (seen.body_sha !== digest) fail(409)
          return { value: JSON.parse(seen.response_json), event: '' }
        }
        const { start, ...data } = op(),
          value = { data, requestId: randomUUID() }
        db.prepare("INSERT INTO requests VALUES('demo',?,?,?,'done',?,?)").run(
          route,
          k,
          digest,
          JSON.stringify(value),
          now(),
        )
        const payload = JSON.stringify({ v: 1, ...data })
        const seq = db
          .prepare(
            "INSERT INTO events(workspace_id,topic,entity_id,payload_json,created_at) VALUES('demo',?,?,?,?)",
          )
          .run(topic, data.id, payload, now()).lastInsertRowid
        return {
          value,
          start,
          event: eventString({ topic, seq, payload_json: payload }),
        }
      })
      .immediate()
    if ('start' in result) result.start?.()
    if (result.event)
      for (const s of streams) if (!s.write(result.event)) s.end()
    return result.value
  }
  server.get('/api/v1/health', async () => ({
    data: {
      ...info(db),
      mock: !live,
      ...modelFields(),
      hardware: false,
    },
  }))
  server.get('/api/v1/schemas', async () => ({ data: schemas }))
  server.get('/api/v1/openapi.json', async () => openapi)
  server.get('/api/v1/bootstrap', async () => ({
    data: db.transaction(() =>
      snapshot.parse({
        mock: !live,
        ...modelFields(),
        requests: live?.requests(),
        cursor: cursor(),
        projects: db
          .prepare('SELECT id,name FROM projects ORDER BY rowid')
          .all(),
        sessions: db
          .prepare(
            'SELECT id,project_id AS projectId,mode,title,updated_at AS updatedAt FROM sessions ORDER BY updated_at DESC,rowid DESC',
          )
          .all(),
      }),
    )(),
  }))
  server.get('/api/v1/events', async (req, rep) => {
    const last = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(req.headers['last-event-id'] ?? (req.query as any).after ?? 0)
    rep.hijack()
    const raw = rep.raw
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    })
    raw.write(': connected\n\n')
    const pending = db
      .prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 501')
      .all(last)
    if (pending.length > 500 || last > cursor())
      raw.write('id: ' + cursor() + '\nevent: reset.required\ndata: {}\n\n')
    else for (const e of pending) raw.write(eventString(e))
    streams.add(raw)
    const timer = setInterval(() => raw.write(': ping\n\n'), 15000)
    raw.on('close', () => {
      clearInterval(timer)
      streams.delete(raw)
    })
  })
  server.post('/api/v1/sessions', async (req, rep) => {
    const data = createSession.parse(req.body)
    if (!live && data.snapshotSha) fail(400)
    rep.code(201)
    return mutate(
      'sessions',
      req.headers['idempotency-key'],
      data,
      () => {
        if (
          !db.prepare('SELECT id FROM projects WHERE id=?').get(data.projectId)
        )
          fail(404)
        const sid = live
          ? live.create(data.projectId, data.mode, data.snapshotSha)
          : create(db, data.projectId, data.mode)
        return { id: sid, sessionId: sid }
      },
      'session.created',
    )
  })
  server.get('/api/v1/sessions/:sid/turns', async (req) => {
    const s = getSession(id.parse((req.params as any).sid))
    const rows = db
      .prepare(
        'SELECT m.body_json FROM turns t JOIN messages m ON t.id=m.turn_id WHERE t.session_id=? ORDER BY t.rowid,m.seq',
      )
      .pluck()
      .all(s.id)
    return { data: rows.map((v) => JSON.parse(String(v))) }
  })
  server.get('/api/v1/sessions/:sid/model', async (req) => {
    const s = getSession(id.parse((req.params as any).sid))
    return {
      data: live ? live.sessionModel(s.id) : { providerId: '', model: '' },
    }
  })
  server.post('/api/v1/sessions/:sid/turns', async (req, rep) => {
    const s = getSession(id.parse((req.params as any).sid)),
      data = question.parse(req.body)
    if (!live && (data.model || data.context)) fail(400)
    rep.code(202)
    return mutate(
      'turns/' + s.id,
      req.headers['idempotency-key'],
      data,
      () =>
        live
          ? live.begin(
              s,
              data.text,
              data.providerId || data.reasoningEffort !== undefined
                ? {
                    providerId: data.providerId,
                    model: data.model,
                    reasoningEffort: data.reasoningEffort,
                  }
                : data.model,
              data.context,
            )
          : { id: turn(db, s.id, s.projectId, data.text), sessionId: s.id },
      'turn.message',
    )
  })
  server.get('/api/v1/citations/:id', async (req) => {
    const row = db
      .prepare('SELECT meta_json FROM citations WHERE id=?')
      .pluck()
      .get(id.parse((req.params as any).id))
    if (!row) fail(404)
    return { data: JSON.parse(String(row)) }
  })
  if (live) {
    operations(server, db, live, options!.dir)
    const pickDirectory = createDirectoryPicker(options!.pickDirectory)
    server.post('/api/v1/system/pick-directory', async () => {
      try {
        return { data: { path: (await pickDirectory()) ?? null } }
      } catch (e) {
        if (e instanceof WorkspaceError) throw e
        throw new WorkspaceError(
          '无法打开系统文件夹选择窗口，请重试或手动填写工程根目录',
        )
      }
    })
    server.get('/api/v1/settings', async () => ({
      data: modelSettingsView(db, options!),
    }))
    server.post('/api/v1/settings/providers', async (req) => {
      const data = providerInput.parse(req.body)
      return { data: saveProvider(db, options!, data) }
    })
    server.post('/api/v1/settings/providers/remove', async (req) => {
      const data = providerRemove.parse(req.body)
      return { data: removeProvider(db, options!, data.id) }
    })
    server.post('/api/v1/settings/builtin-key', async (req) => {
      const data = builtinKeyInput.parse(req.body)
      return { data: saveBuiltinKey(db, options!, data) }
    })
    server.post('/api/v1/settings/active', async (req) => {
      const data = providerActive.parse(req.body)
      return { data: setActiveProvider(db, options!, data.id) }
    })
    const ws = live.ws
    const pid = (r: any) => id.parse(r.params.pid)
    const safe = <T>(read: () => T) => {
      try {
        return { data: read() }
      } catch (e) {
        if (e instanceof WorkspaceError || e instanceof z.ZodError) throw e
        throw new WorkspaceError('文件不可用，请核对挂载路径、格式及编码')
      }
    }
    server.post('/api/v1/projects/discover', async (req) =>
      safe(() =>
        ws.discover(
          z.strictObject({ root: mount.shape.root }).parse(req.body).root,
        ),
      ),
    )
    server.post('/api/v1/projects', async (req) => {
      const data = mount.parse(req.body)
      return mutate(
        'projects',
        req.headers['idempotency-key'],
        data,
        () => ({ id: safe(() => ws.create(data)).data, sessionId: '' }),
        'project.changed',
      )
    })
    server.post('/api/v1/projects/:pid/dependencies', async (req) => {
      const data = dependency.parse(req.body)
      return mutate(
        'dependencies/' + pid(req),
        req.headers['idempotency-key'],
        data,
        () => ({
          id: safe(() => ws.attach(pid(req), data)).data,
          sessionId: '',
        }),
        'project.changed',
      )
    })
    server.post('/api/v1/projects/:pid/preview', async (req) =>
      safe(() => {
        const p = previewRequest.parse(req.body)
        if (p.sessionId && getSession(p.sessionId).projectId !== pid(req))
          return fail(404)
        return live.preview(pid(req), p.context, p.text, p.sessionId, p.include)
      }),
    )
    server.get('/api/v1/projects/:pid/context', async (req) =>
      safe(() => {
        const cat = ws.catalog(pid(req))
        if (cat.localOnly) throw new WorkspaceError('工程仅限本地')
        return cat.preview
      }),
    )
    server.get('/api/v1/projects/:pid/catalog', async (req) =>
      safe(() => ws.describe(pid(req))),
    )
    server.get('/api/v1/projects/:pid/search', async (req) =>
      safe(() =>
        ws.search(
          pid(req),
          z
            .string()
            .trim()
            .min(1)
            .max(100)
            .parse((req.query as any).q),
        ),
      ),
    )
    server.post('/api/v1/projects/:pid/source', async (req) =>
      safe(() => {
        const ref = locationRef
          .extend({
            start: z.number().int().positive().default(1),
            end: z.number().int().positive().optional(),
          })
          .parse(req.body)
        const { lines, text, ...meta } = ws.catalog(pid(req)).read(ref)
        const end = Math.min(lines.length, ref.end ?? ref.start + 79)
        if (end < ref.start || end - ref.start >= 400)
          throw new WorkspaceError('请选择有效范围，最多 400 行')
        return {
          ...meta,
          start: ref.start,
          end,
          total: lines.length,
          text: lines.slice(ref.start - 1, end).join('\n'),
        }
      }),
    )
    server.get('/api/v1/sessions/:sid/context', async (req) => ({
      data: live.plan(getSession(id.parse((req.params as any).sid)).id),
    }))
    server.get('/api/v1/turns/:tid/context', async (req) => {
      const row = db
        .prepare('SELECT context_json FROM turns WHERE id=?')
        .pluck()
        .get(id.parse((req.params as any).tid))
      if (!row) return fail(404)
      return { data: JSON.parse(String(row)) }
    })
    server.post('/api/v1/sessions/:sid/stop', async (req) => {
      const sid = id.parse((req.params as any).sid),
        tid = id.parse((req.body as any)?.turnId)
      live.stop(sid, tid)
      return { data: { id: tid, sessionId: sid } }
    })
    server.post('/api/v1/approvals/:aid', async (req) => {
      const aid = id.parse((req.params as any).aid)
      return { data: live.decide(aid, req.body) }
    })
  }
  const root = fileURLToPath(new URL('../../web/dist/', import.meta.url))
  if (existsSync(root)) server.register(staticPlugin, { root })
  return server
}
