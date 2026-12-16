import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { runTurn, verify } from '../../../packages/runtime/src/index.ts'
import {
  projectTool,
  type Route,
} from '../../../packages/runtime/src/gateway.ts'
import { runExpertTool, type ExpertToolContext } from './expertTools.ts'
import {
  pending,
  decision,
  type Session,
  type Citation,
  type ReasoningEffort,
  type ToolTrace,
} from '../../../packages/contracts/src/index.ts'
import { hash, now, create, seed } from './mock.ts'
import { redact } from '../../../packages/runner/src/verify.ts'
import { knowledge } from './kb.ts'
import { workspace, WorkspaceError } from './workspace.ts'
import { assemble, prompt, verifyRefs } from './manifest.ts'
import {
  BUILTIN_PROVIDER_ID,
  builtinDefaultReasoningEffort,
  builtinReasoningEfforts,
  builtinSupportsReasoning,
  isLoopbackEndpoint,
  lookupRouteByModel,
  lookupRouteByModelEndpoint,
  lookupRouteByProvider,
  lookupSelectedRoute,
  resolveActiveProvider,
  type ResolvedRoute,
} from './providers.ts'
import type { ContextPlan } from '../../../packages/contracts/src/index.ts'
export type Options = {
  port?: number
  offline?: boolean
  dir: string
  route: Route
  builtinModels?: string[]
  models?: string[]
  routes?: Route[]
  projects?: Record<string, string>
  pickDirectory?: () => Promise<string | null | undefined>
  toolDeps?: Pick<ExpertToolContext, 'rag' | 'mcp'>
}
const conflict = () => {
  throw Object.assign(Error(), { statusCode: 409 })
}
export type TurnSelection =
  | string
  | {
      providerId?: string
      model?: string
      reasoningEffort?: ReasoningEffort
    }
export function liveService(
  db: Database.Database,
  opt: Options,
  publish: (topic: string, id: string) => void,
) {
  verify()
  seed(db)
  const ws = workspace(db, opt)
  const kb = knowledge(db, opt.dir)
  const kbRefs = (pid: string, p: ContextPlan) =>
    (p.knowledge ?? []).map((sourceId) => ({
      ...kb.cite(pid, sourceId),
      sourceId,
    }))
  const running = new Map<
    string,
    { controller: AbortController; job: Promise<void> }
  >()
  const traceStates = new Map<
    string,
    { traces: ToolTrace[]; persist: () => void }
  >()
  const waits = new Map<
    string,
    {
      sid: string
      requestId: string
      traceId?: string
      resolve: (answer: any) => void
      payload: ReturnType<typeof pending.parse>
    }
  >()
  const update = db.prepare(
    'UPDATE messages SET body_json=? WHERE turn_id=? AND seq=1',
  )
  const recover = db
    .prepare(
      "SELECT t.id,m.body_json FROM turns t JOIN messages m ON m.turn_id=t.id WHERE t.status='running' AND m.seq=1",
    )
    .all() as any[]
  db.transaction(() => {
    for (const row of recover) {
      const msg = JSON.parse(row.body_json)
      update.run(
        JSON.stringify({
          ...msg,
          streaming: false,
          text: msg.text + '\n回合中断，请新建会话。',
        }),
        row.id,
      )
    }
    db.exec(
      "UPDATE runtime_segments SET state='interrupted' WHERE state='running'; UPDATE turns SET status='interrupted' WHERE status='running'; UPDATE approvals SET state='expired' WHERE state='pending'",
    )
  })()
  const segment = (sid: string) =>
    db
      .prepare(
        'SELECT * FROM runtime_segments WHERE session_id=? ORDER BY epoch DESC',
      )
      .get(sid) as any
  function decide(id: string, raw: unknown) {
    const w = waits.get(id)
    if (!w) return conflict()
    if (
      running.get(w.sid)?.controller.signal.aborted &&
      (raw as any)?.outcome !== 'cancelled'
    )
      return conflict()
    const d = decision.parse(raw)
    let reply: any
    if (w.payload.tool) {
      if (!d.outcome || d.answers) return conflict()
      reply = { outcome: d.outcome }
    } else if (d.outcome === 'cancelled') reply = { cancelled: true }
    else {
      const qs = w.payload.questions!
      if (d.outcome || !d.answers || d.answers.length !== qs.length)
        return conflict()
      for (const [idx, q] of qs.entries()) {
        const a = d.answers[idx]
        if (
          a.id !== q.id ||
          new Set(a.selected).size !== a.selected.length ||
          (!q.multiSelect && a.selected.length > 1) ||
          a.selected.some((s) => !q.options?.some((o) => o.label === s))
        )
          return conflict()
      }
      reply = { answers: d.answers }
    }
    db.prepare(
      "UPDATE approvals SET state='decided',decision_json=?,decided_at=? WHERE id=? AND state='pending'",
    ).run(JSON.stringify(reply), now(), id)
    waits.delete(id)
    if (w.traceId) {
      const state = traceStates.get(w.sid)
      const trace = state?.traces.find((item) => item.id === w.traceId)
      if (trace) {
        trace.status = d.outcome === 'allowed-once' ? 'approved' : 'rejected'
        trace.summary =
          trace.status === 'approved'
            ? '已获本次授权，等待本机工具执行'
            : '用户未批准本次工具调用'
        state?.persist()
      }
    }
    w.resolve(reply)
    publish('approval.changed', w.sid)
    return { id, sessionId: w.sid }
  }
  function closeWaits(sid: string, requestId?: string) {
    for (const [id, w] of waits)
      if (w.sid === sid && (!requestId || requestId === w.requestId))
        decide(id, { outcome: 'cancelled' })
  }
  function begin(
    s: Session,
    text: string,
    selected?: TurnSelection,
    context?: ContextPlan,
  ) {
    if (opt.offline) throw new WorkspaceError('本机工程模式未启用模型', 403)
    const sid = s.id,
      old = segment(sid)
    if (
      running.has(sid) ||
      old.state === 'interrupted' ||
      db
        .prepare(
          "SELECT id FROM turns WHERE session_id=? AND status IN ('running','interrupted')",
        )
        .get(sid)
    )
      return conflict()
    const meta = JSON.parse(old.route_json)
    const providerRoute = meta.providerId
      ? lookupRouteByProvider(db, opt, meta.providerId)
      : undefined
    const previousRoute: ResolvedRoute | undefined = meta.providerId
      ? providerRoute
      : lookupRouteByModelEndpoint(db, opt, meta.model, meta.endpoint)
    const selection =
      selected === undefined
        ? undefined
        : typeof selected === 'string'
          ? { model: selected }
          : selected
    const currentRoute = meta.providerId
      ? providerRoute
      : (lookupRouteByModelEndpoint(db, opt, meta.model, meta.endpoint) ??
        lookupRouteByModel(db, opt, meta.model))
    let route: ResolvedRoute | undefined
    if (selection) {
      if (selection.providerId) {
        route = lookupSelectedRoute(
          db,
          opt,
          selection.providerId,
          selection.model,
        )
      } else if (selection.model !== undefined) {
        // Explicit legacy model selection resolves by model name.
        route = lookupRouteByModel(db, opt, selection.model)
      } else {
        route = currentRoute
      }
    } else {
      // Never silently retarget a session whose provider has gone away to
      // another provider that happens to share a model name or endpoint.
      route = meta.providerId ? providerRoute : currentRoute
    }
    if (!previousRoute) {
      if (meta.providerId)
        throw new WorkspaceError(
          '原模型供应商已不可用，请新建会话或在设置中恢复该供应商',
          409,
        )
      return conflict()
    }
    if (!route)
      throw new WorkspaceError(
        selection
          ? '所选模型未配置或已移除，请刷新后重试'
          : '模型供应商不可用，请新建会话',
        409,
      )
    if (route.providerId === BUILTIN_PROVIDER_ID && !route.key)
      throw new WorkspaceError(
        'DeepSeek 官方未配置密钥，请先在设置中保存 API Key、设置环境变量 DEEPSEEK_API_KEY，或选择模型供应商',
        403,
      )
    const model = route.model
    // Previously sent history may only cross endpoints inside an isolated loopback test.
    if (
      route.endpoint !== meta.endpoint &&
      ![route.endpoint, meta.endpoint].every(isLoopbackEndpoint)
    )
      throw new WorkspaceError(
        '模型供应商地址已变更，已有会话不会把历史发送到新地址，请新建会话',
        409,
      )
    const allowedEfforts =
      route.providerId === BUILTIN_PROVIDER_ID && builtinSupportsReasoning(opt)
        ? builtinReasoningEfforts(opt)
        : []
    let reasoningEffort: ReasoningEffort | undefined
    if (selection?.reasoningEffort !== undefined) {
      if (!allowedEfforts.includes(selection.reasoningEffort))
        throw new WorkspaceError('所选模型不支持调整思考深度', 400)
      reasoningEffort = selection.reasoningEffort
    } else if (allowedEfforts.length > 0) {
      const preserved =
        route.providerId === meta.providerId &&
        route.model === meta.model &&
        typeof meta.reasoningEffort === 'string' &&
        allowedEfforts.includes(meta.reasoningEffort)
          ? (meta.reasoningEffort as ReasoningEffort)
          : undefined
      reasoningEffort = preserved ?? builtinDefaultReasoningEffort(opt)
    }
    const switching =
      model !== meta.model ||
      route.providerId !== meta.providerId ||
      reasoningEffort !== meta.reasoningEffort
    if (switching && old.state !== 'finished' && old.state !== 'idle')
      return conflict()
    const base = join(opt.dir, 'dsh', s.mode, sid)
    const previous = meta.branch ? join(base, 'branches', meta.branch) : base
    const branch = switching ? randomUUID() : meta.branch
    const home = branch ? join(base, 'branches', branch) : base
    const routeMeta = { ...meta }
    delete routeMeta.reasoningEffort
    const routeJson = JSON.stringify({
      ...routeMeta,
      model,
      endpoint: route.endpoint,
      providerId: route.providerId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      branch,
    })
    const ref: Citation | undefined = meta.ref
      ? { ...meta.ref, id: randomUUID() }
      : undefined
    const tid = randomUUID(),
      time = now(),
      epoch = old.epoch + (old.state === 'finished' ? 1 : 0)
    const previousPlan = plan(sid) as ContextPlan
    const chosen = context ?? previousPlan
    const manifest = assemble(
      ws,
      s.projectId,
      tid,
      text,
      chosen,
      historySize(sid),
      ref,
      kbRefs(s.projectId, chosen),
    )
    const refs = manifest.selected
    if (epoch !== old.epoch) {
      db.prepare(
        "INSERT INTO runtime_segments VALUES(?,?,?,?,?,'running',?,NULL)",
      ).run(sid, epoch, old.sdk_id, routeJson, old.profile_sha, time)
    } else
      db.prepare(
        "UPDATE runtime_segments SET state='running', route_json=? WHERE session_id=? AND epoch=?",
      ).run(routeJson, sid, epoch)
    db.prepare(
      "UPDATE sessions SET epoch=?,updated_at=?,title=CASE WHEN title='新会话' THEN ? ELSE title END WHERE id=?",
    ).run(epoch, time, Array.from(text).slice(0, 28).join(''), sid)
    db.prepare(
      "INSERT INTO turns VALUES(?,?,?,NULL,NULL,?,NULL,'running',?)",
    ).run(tid, sid, epoch, JSON.stringify({ ...manifest, plan: chosen }), time)
    const traces: ToolTrace[] = []
    const assistant = {
      turnId: tid,
      role: 'assistant',
      text: '',
      streaming: true,
      tools: traces,
      ref: refs.find((r) => !r.mountId && !r.sourceId),
      refs,
      manifest: {
        budget: manifest.budget,
        estimate: manifest.estimate,
        omitted: manifest.omitted,
      },
    }
    const write = db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)')
    for (const [seq, msg] of [{ role: 'user', text }, assistant].entries())
      write.run(randomUUID(), tid, seq, msg.role, JSON.stringify(msg), time)
    for (const ref of refs)
      db.prepare('INSERT INTO citations VALUES(?,?,?,?,?,?)').run(
        ref.id,
        tid,
        ref.sourceId ? 'knowledge' : ref.mountId ? 'file' : 'xpr',
        ref.sha,
        ref.locator,
        JSON.stringify(ref),
      )
    return {
      id: tid,
      sessionId: sid,
      start() {
        const controller = new AbortController()
        const { signal } = controller
        let timer: NodeJS.Timeout | undefined
        const persist = () => {
          update.run(
            JSON.stringify({ ...assistant, text: redact(assistant.text) }),
            tid,
          )
          publish('turn.delta', sid)
        }
        traceStates.set(sid, { traces, persist })
        const flush = () => {
          timer = undefined
          if (!signal.aborted) {
            persist()
          }
        }
        const job = runTurn({
          home,
          workHome: base,
          forkFrom: switching ? previous : undefined,
          mode: s.mode,
          sessionId: old.sdk_id,
          route,
          reasoningEffort,
          signal,
          snapshot: assistant.ref?.text,
          text: prompt(text, refs),
          profile: old.profile_sha === 'new' ? undefined : old.profile_sha,
          onProfile: (h) => {
            db.prepare(
              'UPDATE runtime_segments SET profile_sha=? WHERE session_id=? AND epoch=?',
            ).run(h, sid, epoch)
          },
          onQueued: (id) => {
            db.prepare('UPDATE turns SET sdk_message_id=? WHERE id=?').run(
              id,
              tid,
            )
          },
          onDelta: (t) => {
            if (!signal.aborted) {
              assistant.text += t
              timer ??= setTimeout(flush, 100)
            }
          },
          callTool: async (name, args) => {
            const traceId = randomUUID()
            const trace: ToolTrace = {
              id: traceId,
              tool: name,
              ...(Object.keys(args).length ? { args } : {}),
              status: 'approval',
              summary: '等待用户逐次授权',
            }
            traces.push(trace)
            const approvalId = randomUUID()
            const payload = pending.parse({
              id: approvalId,
              sessionId: sid,
              tool: name,
              ...(Object.keys(args).length ? { toolArgs: args } : {}),
            })
            const body = JSON.stringify({
              payload,
              rpcId: '',
              requestId: '',
              callId: traceId,
            })
            db.prepare(
              'INSERT INTO approvals VALUES(?,?,?,NULL,?,?,?,?,?,NULL,?,?)',
            ).run(
              approvalId,
              sid,
              epoch,
              'tool/approval',
              traceId,
              hash(body),
              body,
              'pending',
              null,
              null,
            )
            persist()
            const decision = await new Promise<any>((resolve) => {
              if (signal.aborted) {
                resolve({ outcome: 'cancelled' })
                return
              }
              const onAbort = () => closeWaits(sid)
              signal.addEventListener('abort', onAbort, { once: true })
              waits.set(approvalId, {
                sid,
                requestId: '',
                traceId,
                payload,
                resolve: (value) => {
                  signal.removeEventListener('abort', onAbort)
                  resolve(value)
                },
              })
              publish('approval.changed', sid)
            })
            if (decision?.outcome !== 'allowed-once') {
              if (trace.status !== 'rejected') {
                trace.status = 'rejected'
                trace.summary =
                  decision?.outcome === 'cancelled'
                    ? '已取消本次工具调用'
                    : '用户未批准本次工具调用'
                persist()
              }
              return {
                isError: true,
                content: [
                  {
                    type: 'text' as const,
                    text: '用户未批准或已取消本次只读工具调用，未执行：' + name,
                  },
                ],
              }
            }
            trace.status = 'running'
            trace.summary = '正在本机执行只读工具…'
            persist()
            try {
              const out =
                name === projectTool
                  ? assistant.ref?.text
                    ? {
                        content: [
                          {
                            type: 'text' as const,
                            text: assistant.ref.text,
                          },
                        ],
                        structuredContent: {
                          kind: 'project',
                          summary: '已读取本轮附加的工程快照',
                          excerpt: redact(assistant.ref.text).slice(0, 240),
                        },
                      }
                    : {
                        isError: true,
                        content: [
                          {
                            type: 'text' as const,
                            text: '本轮未附加工程快照；请在输入卡片勾选工程快照后再试。',
                          },
                        ],
                        structuredContent: {
                          kind: 'project',
                          summary: '本轮未附加工程快照',
                          excerpt: '',
                        },
                      }
                  : await runExpertTool(
                      {
                        db,
                        ws,
                        kb,
                        dir: opt.dir,
                        projectId: s.projectId,
                        mode: s.mode,
                        ...opt.toolDeps,
                      },
                      name,
                      args,
                    )
              const summary = out.structuredContent?.summary
              trace.status = out.isError ? 'error' : 'done'
              trace.summary =
                typeof summary === 'string'
                  ? summary
                  : out.isError
                    ? '工具返回失败'
                    : '工具调用完成'
              if (out.structuredContent) trace.detail = out.structuredContent
              persist()
              return out
            } catch (error: any) {
              trace.status = 'error'
              trace.summary = '工具执行异常'
              persist()
              return {
                isError: true,
                content: [
                  {
                    type: 'text' as const,
                    text:
                      '工具执行异常：' +
                      redact(String(error?.message ?? error)),
                  },
                ],
              }
            }
          },
          cancel: (id) => closeWaits(sid, id),
          request: async (rpcId, method, p, permitted) => {
            const id = randomUUID(),
              tool = method === 'approval/request'
            const toolArgs =
              tool &&
              p.arguments &&
              typeof p.arguments === 'object' &&
              !Array.isArray(p.arguments)
                ? (p.arguments as Record<string, unknown>)
                : undefined
            const payload = pending.parse({
              id,
              sessionId: sid,
              ...(tool
                ? {
                    tool: p.toolName,
                    ...(toolArgs ? { toolArgs } : {}),
                  }
                : { questions: p.questions }),
            })
            const fallback = tool
              ? { outcome: 'rejected' }
              : { cancelled: true }
            const ok =
              permitted &&
              !signal.aborted &&
              (tool || payload.questions?.length)
            const body = JSON.stringify({
              payload,
              rpcId,
              requestId: p.requestId,
              callId: p.callId,
            })
            db.prepare(
              'INSERT INTO approvals VALUES(?,?,?,NULL,?,?,?,?,?,NULL,?,?)',
            ).run(
              id,
              sid,
              epoch,
              method,
              rpcId,
              hash(body),
              body,
              ok ? 'pending' : 'rejected',
              ok ? null : JSON.stringify(fallback),
              ok ? null : now(),
            )
            if (!ok) return fallback
            let traceId: string | undefined
            if (tool) {
              const key =
                typeof p.callId === 'string' && p.callId
                  ? p.callId
                  : randomUUID()
              traceId = key
              if (!traces.some((item) => item.id === key)) {
                traces.push({
                  id: key,
                  tool: p.toolName,
                  ...(toolArgs ? { args: toolArgs } : {}),
                  status: 'approval',
                  summary: '等待用户逐次授权',
                })
                persist()
              }
            }
            return new Promise((resolve) => {
              waits.set(id, {
                sid,
                requestId: p.requestId,
                ...(traceId ? { traceId } : {}),
                resolve,
                payload,
              })
              publish('approval.changed', sid)
            })
          },
        })
          .then(
            (answer) => {
              assistant.text = redact(verifyRefs(answer, refs))
              return 'finished'
            },
            (e) => {
              assistant.text =
                redact(assistant.text) +
                '\n' +
                (signal.aborted ? '已停止' : redact(String(e.message))) +
                (switching
                  ? '，换模未完成，已保留原模型。'
                  : '，请新建会话继续。')
              return switching ? 'rolled_back' : 'interrupted'
            },
          )
          .then((status) => {
            clearTimeout(timer)
            closeWaits(sid)
            for (const trace of traces) {
              if (
                trace.status === 'approval' ||
                trace.status === 'approved' ||
                trace.status === 'running'
              ) {
                trace.status = status === 'interrupted' ? 'rejected' : 'error'
                trace.summary =
                  status === 'interrupted'
                    ? '回合已停止，工具调用未完成'
                    : '回合结束时工具调用未完成'
              }
            }
            if (status !== 'finished')
              db.prepare(
                "UPDATE approvals SET state='unconfirmed' WHERE session_id=? AND epoch=? AND state='decided'",
              ).run(sid, epoch)
            assistant.streaming = false
            db.transaction(() => {
              update.run(JSON.stringify(assistant), tid)
              db.prepare('UPDATE turns SET status=? WHERE id=?').run(
                status,
                tid,
              )
              db.prepare(
                'UPDATE runtime_segments SET state=?,ended_at=? WHERE session_id=? AND epoch=?',
              ).run(status, now(), sid, epoch)
              if (status === 'rolled_back') {
                db.prepare(
                  "INSERT INTO runtime_segments VALUES(?,?,?,?,?,'finished',?,?)",
                ).run(
                  sid,
                  epoch + 1,
                  old.sdk_id,
                  old.route_json,
                  old.profile_sha,
                  now(),
                  now(),
                )
                db.prepare('UPDATE sessions SET epoch=? WHERE id=?').run(
                  epoch + 1,
                  sid,
                )
              }
            })()
            traceStates.delete(sid)
            running.delete(sid)
            publish('turn.finished', sid)
          })
        running.set(sid, { controller, job })
      },
    }
  }
  function historySize(sid: string) {
    const size = (sql: string) => Number(db.prepare(sql).pluck().get(sid))
    return (
      size(
        'SELECT COALESCE(sum(length(cast(context_json as blob))),0) FROM turns WHERE session_id=?',
      ) +
      size(
        'SELECT COALESCE(sum(length(cast(body_json as blob))),0) FROM messages JOIN turns ON turns.id=messages.turn_id WHERE session_id=?',
      )
    )
  }
  function preview(
    pid: string,
    context: ContextPlan,
    text: string,
    sid?: string,
    include = false,
  ) {
    const ref = sid
      ? JSON.parse(segment(sid).route_json).ref
      : include
        ? ws.catalog(pid).preview
        : undefined
    return assemble(
      ws,
      pid,
      'preview',
      text,
      context,
      sid ? historySize(sid) : 0,
      ref ? { ...ref, id: randomUUID() } : undefined,
      kbRefs(pid, context),
    )
  }
  function plan(sid: string): ContextPlan {
    const last = db
      .prepare(
        'SELECT context_json FROM turns WHERE session_id=? ORDER BY rowid DESC LIMIT 1',
      )
      .pluck()
      .get(sid)
    const p = last ? JSON.parse(String(last)).plan : undefined
    return p
      ? {
          ...p,
          knowledge: [],
          items: p.items.filter((i: any) => i.pinned || i.exclude),
        }
      : { items: [], budget: 6000, intent: 'auto' }
  }
  return {
    ws,
    kb,
    plan,
    preview,
    begin,
    decide,
    requests: () => Array.from(waits.values(), (w) => w.payload),
    sessionModel(sid: string) {
      const meta = JSON.parse(segment(sid).route_json)
      return {
        providerId: typeof meta.providerId === 'string' ? meta.providerId : '',
        model: typeof meta.model === 'string' ? meta.model : '',
        ...(typeof meta.reasoningEffort === 'string'
          ? { reasoningEffort: meta.reasoningEffort as ReasoningEffort }
          : {}),
      }
    },
    create(pid: string, mode: Session['mode'], snapshotSha?: string) {
      const cat = snapshotSha ? ws.catalog(pid) : undefined
      if (cat?.localOnly) throw new WorkspaceError('该工程仅限本地')
      const ref = cat?.preview
      if (ref?.sha !== snapshotSha) return conflict()
      const id = create(db, pid, mode)
      const active = resolveActiveProvider(db, opt)
      const reasoningEffort =
        active.id === BUILTIN_PROVIDER_ID &&
        active.ready &&
        builtinSupportsReasoning(opt)
          ? builtinDefaultReasoningEffort(opt)
          : undefined
      db.prepare(
        "UPDATE runtime_segments SET profile_sha='new',route_json=? WHERE session_id=?",
      ).run(
        JSON.stringify({
          model: active.model,
          endpoint: active.endpoint,
          providerId: active.id,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ref,
        }),
        id,
      )
      return id
    },
    stop(sid: string, tid: string) {
      if (
        db
          .prepare(
            "SELECT id FROM turns WHERE id=? AND session_id=? AND status='running'",
          )
          .get(tid, sid)
      )
        running.get(sid)?.controller.abort()
    },
    async close() {
      for (const r of running.values()) r.controller.abort()
      await Promise.all(Array.from(running.values(), (r) => r.job))
    },
  }
}
