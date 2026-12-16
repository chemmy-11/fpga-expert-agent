import { useState, useEffect } from 'react'
import {
  Play,
  BookOpen,
  ClipboardList,
  Activity,
  FilePenLine,
  ShieldCheck,
  Search,
  Plus,
  ArrowUpRight,
  GitCompare,
  Terminal,
} from 'lucide-react'
import { RagPanel } from './RagPanel.tsx'
import type { ContextPlan } from '../../../packages/contracts/src/index.ts'
type Props = {
  fromAnswer: boolean
  createBuild: () => Promise<void>
  pid: string
  sid: string
  mode: string
  seed: string
  initial: string
  initialJobId?: string
  jobVersion?: number
  onSection: (section: string, jobId?: string) => void
  seedVersion?: number
  active?: boolean
  request: (p: string, b?: unknown, mock?: boolean) => Promise<any>
  plan: ContextPlan
  update: (p: ContextPlan) => void
}
export const workbenchSections = [
  ['任务', ClipboardList],
  ['作业', Activity],
  ['编辑', FilePenLine],
  ['知识库', BookOpen],
  ['AMD 文档', Search],
  ['技能', ShieldCheck],
  ['回归', GitCompare],
  ['终端', Terminal],
] as const
const labels: Record<string, string> = {
  diag: '约束诊断',
  arb3: '仲裁器正反仿真',
  dcp: 'Project 13 综合实现（待实测）',
  board: '单板验证',
  done: '已签收',
  waiting: '待处理',
  draft: '草稿',
  running: '运行中',
  review: '待签收',
  pass: '通过',
  fail: '失败',
  failed: '失败',
  pending_manual: '待人工复核',
  insufficient: '缺少证据',
  succeeded: '已执行',
  queued: '排队中',
  blocked: '等待资源',
  cancelled: '已取消',
  cancelling: '等待安全停止',
  unknown: '状态待核查',
}
function State({ s }: { s: string }) {
  return <span className={'pill ' + s}>{labels[s] ?? s}</span>
}
export function Workbench({
  fromAnswer,
  createBuild,
  pid,
  sid,
  mode,
  seed,
  initial,
  initialJobId,
  jobVersion = 0,
  onSection,
  seedVersion = 0,
  active: live = true,
  request,
  plan,
  update,
}: Props) {
  const snippets = fromAnswer
    ? Array.from(
        seed.matchAll(
          /^\x60{3}(?:verilog|systemverilog|vhdl|xdc|tcl|sv|v)?[ \t]*\r?\n([\s\S]*?)^\x60{3}[ \t]*\r?$/gim,
        ),
        (m) => m[1],
      )
    : []
  // A page owns one fixed section. Navigating inside it opens another tab
  // through onSection, so this instance keeps its own type and state intact.
  const [section] = useState(initial),
    [error, err] = useState(''),
    [notice, note] = useState('')
  const [items, setItems] = useState<any[]>([]),
    [detail, show] = useState<any>(),
    [active, select] = useState(initialJobId ?? ''),
    [busy, lock] = useState(false)
  const [tasks, setTasks] = useState<any[]>([]),
    [jobs, setJobs] = useState<any[]>([])
  const [approval, approve] = useState<any>(),
    [log, setLog] = useState<any>(),
    [query, search] = useState(''),
    [results, hits] = useState<any[]>([])
  const [source, edit] = useState<any>(),
    [changes, history] = useState<any[]>([]),
    [creating, newTask] = useState(fromAnswer && initial === '任务')
  const [draftNonce, renewDraft] = useState(0)
  const [bundle, setBundle] = useState<any>()
  const [rev, revise] = useState<any>()
  const post = (path: string, body: any = {}) => request(path, body, false)
  async function act(fn: () => Promise<any>) {
    lock(true)
    err('')
    note('')
    try {
      await fn()
    } catch (e: any) {
      err(e.message)
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    if (!seedVersion || !fromAnswer || initial !== '任务') return
    newTask(true)
    renewDraft((nonce) => nonce + 1)
    revise(undefined)
    approve(undefined)
    show(undefined)
    err('')
    note('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedVersion])
  useEffect(() => {
    if (section !== '作业' || !initialJobId || !jobVersion) return
    select(initialJobId)
    show(undefined)
    setLog(undefined)
  }, [initialJobId, jobVersion, section])
  useEffect(() => {
    if (!live) return
    let valid = true
    async function load() {
      if (section === '任务') {
        const rows = await request('tasks/' + pid)
        if (valid) setTasks(rows)
      }
      if (section === '作业') {
        const rows = await request('runner')
        if (valid) setJobs(rows)
      }
      if (section === '编辑' && mode === 'build' && sid) {
        const d = await request('projects/' + pid + '/catalog')
        if (valid)
          setItems(
            d.entries.filter(
              (f: any) =>
                f.state === '可读' &&
                /\.(sv|svh|vh|vhd|vhdl|v|xdc)$/i.test(f.rel),
            ),
          )
        const list = await request('changes/' + sid)
        if (valid) history(list)
      }
      if (section === '技能') {
        const d = await request('skills')
        if (valid) {
          setItems(d.entries)
          setBundle(d)
        }
      }
      if (section === '知识库') {
        const list = await request('knowledge/' + pid)
        if (valid) setItems(list)
      }
    }
    const refresh = () =>
      load().catch((e) => {
        if (valid) err(e.message)
      })
    void refresh()
    const timer = ['作业', '任务'].includes(section)
      ? setInterval(refresh, 2400)
      : undefined
    return () => {
      valid = false
      clearInterval(timer)
    }
  }, [section, pid, sid, live])
  const selected = tasks.find((t) => t.id === active) ?? tasks[0]
  const job = jobs.find((t) => t.id === active) ?? jobs[0]
  useEffect(() => {
    if (!live || section !== '作业' || !job) return
    let valid = true
    const refresh = () =>
      request(
        'runner/' +
          job.id +
          '/log' +
          (log?.row.id === job.id && log?.selected
            ? '?name=' + log.selected
            : ''),
      )
        .then((v) => {
          if (valid) setLog(v)
        })
        .catch((e) => {
          if (valid) err(e.message)
        })
    void refresh()
    const timer = setInterval(refresh, 3000)
    return () => {
      valid = false
      clearInterval(timer)
    }
  }, [section, job?.id, log?.selected, live])
  const taskList = async () => setTasks(await request('tasks/' + pid))
  const kbList = async () => setItems(await request('knowledge/' + pid))
  const editList = async () => history(await request('changes/' + sid))
  const openLog = (id: string) => onSection('作业', id)
  const toggle = (id: string) => {
    const ids = plan.knowledge ?? []
    update({
      ...plan,
      knowledge: ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id],
    })
  }
  return (
    <div className="explorer ops workbench-body">
      {error && <div role="alert">{error}</div>}
      {notice && <div role="status">{notice}</div>}
      <div className="explore-grid">
        <div className="tree">
          {section === '任务' && (
            <>
              <button
                className="chosen"
                onClick={() => {
                  newTask(true)
                  renewDraft((nonce) => nonce + 1)
                  revise(undefined)
                  approve(undefined)
                  show(undefined)
                }}
              >
                <Plus />
                起草任务
              </button>
              {tasks.map((t) => (
                <button
                  key={t.id}
                  className={
                    'op-item ' + (selected?.id === t.id ? 'active' : '')
                  }
                  onClick={() => {
                    select(t.id)
                    newTask(false)
                    approve(undefined)
                    show(undefined)
                  }}
                >
                  <span>
                    {t.title}
                    <small>
                      {labels[t.spec.recipe]} · r{t.revision}
                    </small>
                  </span>
                  <State s={t.status} />
                </button>
              ))}
            </>
          )}
          {section === '作业' && (
            <>
              <h3>本机执行队列</h3>
              <p>独立于对话与浏览器。取消请求在工具步骤之间生效。</p>
              {jobs.map((j) => (
                <button
                  key={j.id}
                  className={'op-item ' + (j.id === job?.id ? 'active' : '')}
                  onClick={() => {
                    select(j.id)
                    show(undefined)
                    setLog(undefined)
                  }}
                >
                  <span>
                    {labels[j.kind]}
                    <small>{j.id}</small>
                    <small>{j.stage}</small>
                  </span>
                  <State s={j.state} />
                </button>
              ))}
            </>
          )}
          {section === '编辑' &&
            (mode !== 'build' || !sid ? (
              <>
                <p>仅在 Build 会话中可用。挂载时需明确启用编辑。</p>
                <button className="chosen" onClick={() => act(createBuild)}>
                  新建 Build 会话
                </button>
              </>
            ) : (
              <>
                <h3>变更与撤销</h3>
                {changes.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => {
                      show(c)
                      edit(undefined)
                    }}
                  >
                    <span>
                      {c.file.rel}
                      <small>
                        {c.state} · {c.created_at.slice(0, 19)}
                      </small>
                    </span>
                  </button>
                ))}
                <h3>RTL 与约束</h3>
                {items.map((f, i) => (
                  <button
                    key={i}
                    onClick={() =>
                      act(async () => {
                        const file = { mountId: f.mountId, rel: f.rel }
                        const s = await post('changes/read', {
                          projectId: pid,
                          sessionId: sid,
                          file,
                        })
                        show(undefined)
                        edit({ ...s, original: s.text, file })
                      })
                    }
                  >
                    {f.rel}
                  </button>
                ))}
              </>
            ))}
          {section === '知识库' && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = new FormData(e.currentTarget)
                  act(async () => {
                    const file = data.get('file') as File
                    if (!file?.size || file.size > 12000000)
                      throw Error('请选择不超过 12 MB 的资料')
                    const content = await new Promise<string>(
                      (resolve, reject) => {
                        const reader = new FileReader()
                        reader.onerror = reject
                        reader.onload = () =>
                          resolve(String(reader.result).split(',')[1])
                        reader.readAsDataURL(file)
                      },
                    )
                    await post('knowledge/upload', {
                      projectId: pid,
                      scope: data.get('scope'),
                      content,
                      name: file.name,
                      localOnly: data.has('local'),
                    })
                    await kbList()
                    hits([])
                    note('已更新索引')
                  })
                }}
              >
                <h3>导入本地资料</h3>
                <input
                  type="file"
                  required
                  name="file"
                  accept=".md,.pdf,.txt"
                />
                <select name="scope">
                  <option value="project">仅当前工程</option>
                  <option value="personal">个人共享</option>
                </select>
                <label>
                  <input name="local" type="checkbox" defaultChecked /> 仅限本地
                </label>
                <button className="chosen" disabled={busy}>
                  建立索引
                </button>
              </form>
              {items.map((s) => (
                <div className="piece" key={s.id}>
                  <h3>{s.rel}</h3>
                  <p>
                    {s.total} 个片段 · {s.localOnly ? '仅本地' : '可选发'} ·{' '}
                    {s.intact ? '已校验' : '损坏'}
                  </p>
                  <div className="tabs">
                    {['rebuild', 'remove'].map((a) => (
                      <button
                        key={a}
                        disabled={busy}
                        onClick={() =>
                          act(async () => {
                            await post('knowledge/' + s.id + '/' + a, {
                              projectId: pid,
                            })
                            await kbList()
                            hits([])
                          })
                        }
                      >
                        {a === 'remove' ? '移出索引' : '重建'}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
          {section === 'AMD 文档' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const d = new FormData(e.currentTarget)
                act(async () =>
                  show(
                    await post('docs/search', {
                      term: d.get('term'),
                      mode: d.get('mode'),
                      onlineAllowed: d.has('online'),
                    }),
                  ),
                )
              }}
            >
              <h3>Vivado 2023.1</h3>
              <p>仅查询公开术语，命中结果须核对文档版本和器件系列。</p>
              <select name="term">
                {[
                  'report_timing_summary',
                  'report_cdc',
                  'report_drc',
                  'report_clocks',
                  'check_timing',
                  'create_clock',
                  'set_input_delay',
                  'UG903',
                  'UG906',
                  'UG949',
                ].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <select name="mode">
                <option value="online">官方在线</option>
                <option value="local">只查本地</option>
                <option value="hybrid">本地优先</option>
              </select>
              <label>
                <input name="online" type="checkbox" /> 允许向 AMD
                发送所选公开术语
              </label>
              <button className="chosen" disabled={busy}>
                <Search />
                检索文档
              </button>
            </form>
          )}
          {section === '技能' && (
            <>
              <h3>Ross {bundle?.tag}</h3>
              <small>{bundle?.digest?.slice(0, 16)}</small>
              <p>{bundle?.warning}</p>
              {bundle?.candidate && (
                <div className="piece">
                  <h3>待复核 {bundle.candidate.tag}</h3>
                  <p>{bundle.candidate.changed.join('、')}</p>
                  <code>{bundle.candidate.digest}</code>
                  <p>只切换差异与兼容性清单。不会加载外部代码。</p>
                </div>
              )}
              {[false, true].map((rollback) => {
                const next = rollback
                  ? bundle?.prior
                  : bundle?.candidate?.digest
                return next ? (
                  <button
                    key={next + rollback}
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const r = await post('skills/switch', {
                          next,
                          expected: bundle.digest,
                          rollback,
                        })
                        setBundle(r)
                        setItems(r.entries)
                        note('版本已切换，已有运行保持原绑定')
                      })
                    }
                  >
                    {rollback ? '回退到上一份清单' : '确认启用候选清单'}
                  </button>
                ) : null
              })}
              <p>只展示兼容性与文件差异，外部脚本默认关闭。</p>
              {items.map((x) => (
                <button key={x.name} onClick={() => show(x)}>
                  {x.name}
                </button>
              ))}
            </>
          )}
        </div>
        <div className="reader">
          {section === '任务' &&
            (creating || !selected ? (
              <form
                key={`${rev?.id ?? 'new'}:${seedVersion}:${draftNonce}`}
                onSubmit={(e) => {
                  e.preventDefault()
                  const d = new FormData(e.currentTarget)
                  act(async () => {
                    const result = await post(
                      rev ? 'tasks/' + rev.id + '/revise' : 'tasks',
                      {
                        title: d.get('title'),
                        goal: d.get('goal'),
                        recipe: d.get('recipe'),
                        projectId: pid,
                      },
                    )
                    await taskList()
                    select(result.id)
                    newTask(false)
                    revise(undefined)
                  })
                }}
              >
                <h3>{rev ? '新增修订' : '新任务草稿'}</h3>
                <input
                  required
                  aria-label="任务名称"
                  name="title"
                  maxLength={120}
                  placeholder="任务名称"
                  defaultValue={rev?.title ?? seed.slice(0, 48)}
                />
                <select
                  name="recipe"
                  aria-label="配方"
                  defaultValue={rev?.spec.recipe ?? 'diag'}
                >
                  {['diag', 'arb3', 'dcp', 'board'].map((k) => (
                    <option key={k} value={k}>
                      {labels[k]}
                      {k === 'board' ? '（硬件关闭）' : ''}
                    </option>
                  ))}
                </select>
                <textarea
                  required
                  name="goal"
                  aria-label="目标与范围"
                  placeholder="目标、范围与预期结果"
                  maxLength={2000}
                  defaultValue={rev?.spec.goal ?? seed.slice(0, 2000)}
                />
                <button disabled={busy} className="chosen">
                  保存草稿
                </button>
              </form>
            ) : (
              <>
                <h3>
                  {selected.title} · r{selected.revision}
                </h3>
                <p>{selected.spec.goal}</p>
                <p>判据　{selected.spec.criteria.join(' · ')}</p>
                {['draft', 'review', 'waiting'].includes(selected.status) && (
                  <div className="tabs">
                    <button
                      disabled={busy}
                      onClick={() => {
                        revise(selected)
                        newTask(true)
                      }}
                    >
                      修订
                    </button>
                    <button
                      className="chosen"
                      disabled={busy}
                      onClick={() =>
                        act(async () =>
                          approve(
                            await request('tasks/' + selected.id + '/plan'),
                          ),
                        )
                      }
                    >
                      <Play />
                      查看执行计划
                    </button>
                  </div>
                )}
                {approval?.binding.tid === selected.id && (
                  <div className="plan">
                    <strong>
                      {labels[approval.binding.kind]} · {approval.binding.part}
                    </strong>
                    <p>输入摘要　{approval.binding.input}</p>
                    <p>技能版本　{approval.binding.skills.slice(0, 16)}</p>
                    <p>
                      {approval.binding.board ?? '本机'} 单次任务 ·{' '}
                      {approval.binding.budget.activeMinutes} 分钟预算
                    </p>
                    <code>{approval.digest}</code>
                    <p>只运行已登记的配方。不会烧录板卡。</p>
                    <button
                      disabled={busy}
                      className="chosen"
                      onClick={() =>
                        act(async () => {
                          await post('tasks/' + selected.id + '/start', {
                            digest: approval.digest,
                          })
                          approve(undefined)
                          await taskList()
                        })
                      }
                    >
                      批准并执行
                    </button>
                  </div>
                )}
                {selected.runs.map((r: any, i: number) => (
                  <div className="piece" key={r.id}>
                    <h3>
                      第 {selected.runs.length - i} 次执行　
                      <State s={r.state} />
                    </h3>
                    <small>
                      {r.started_at} · r{r.revision}
                    </small>
                    <p>{r.reason}</p>
                    {r.state === 'running' && <State s={r.jobState} />}
                    {r.findings.map((f: any) => (
                      <div key={f.key}>
                        <p>
                          <State s={f.decision ?? f.verdict} /> {f.key} ·{' '}
                          {f.reason} · {f.file} L{f.line}{' '}
                          {f.decision ? '· 人工复核' : ''}
                        </p>
                        {i === 0 &&
                          selected.status === 'review' &&
                          f.verdict === 'pending_manual' &&
                          !f.decision && (
                            <form
                              className="tabs"
                              onSubmit={(e) => {
                                e.preventDefault()
                                const d = new FormData(e.currentTarget)
                                const pass =
                                  (
                                    e.nativeEvent as SubmitEvent
                                  ).submitter?.getAttribute('value') === 'pass'
                                act(async () => {
                                  await post(
                                    'tasks/' + selected.id + '/manual',
                                    {
                                      run: r.id,
                                      eval: r.evaluation,
                                      version: selected.version,
                                      review: r.review,
                                      note: d.get('note'),
                                      pass,
                                      key: f.key,
                                    },
                                  )
                                  await taskList()
                                })
                              }}
                            >
                              <input
                                required
                                maxLength={500}
                                name="note"
                                placeholder="复核依据与适用范围"
                              />
                              <button value="fail" disabled={busy}>
                                不通过
                              </button>
                              <button value="pass" disabled={busy}>
                                确认此项
                              </button>
                            </form>
                          )}
                      </div>
                    ))}
                    <div className="tabs">
                      {r.kind !== 'diag' && (
                        <button onClick={() => openLog(r.job)}>查看作业</button>
                      )}
                      {r.artifacts
                        .filter((a: any) =>
                          /\.(log|rpt|json)$|diagnosis/.test(a.kind),
                        )
                        .map((a: any) => (
                          <button
                            key={a.id}
                            onClick={() =>
                              act(async () =>
                                show(await request('artifacts/' + a.id)),
                              )
                            }
                          >
                            {a.kind.split('/').at(-1)}
                          </button>
                        ))}
                      {r.evaluation && (
                        <button
                          onClick={() =>
                            act(async () => {
                              const d = await post('runs/' + r.id + '/export')
                              note('已导出脱敏清单 ' + d.path)
                            })
                          }
                        >
                          导出复核清单
                        </button>
                      )}
                    </div>
                    {i === 0 &&
                      selected.status === 'review' &&
                      r.findings.every(
                        (f: any) =>
                          f.verdict === 'pass' || f.decision === 'pass',
                      ) && (
                        <form
                          className="tabs"
                          onSubmit={(e) => {
                            e.preventDefault()
                            const d = new FormData(e.currentTarget)
                            act(async () => {
                              await post('tasks/' + selected.id + '/accept', {
                                run: r.id,
                                eval: r.evaluation,
                                version: selected.version,
                                review: r.review,
                                note: d.get('note'),
                              })
                              await taskList()
                              note('签收已记录')
                            })
                          }}
                        >
                          <input name="note" required placeholder="签收说明" />
                          <button className="chosen" disabled={busy}>
                            确认签收
                          </button>
                        </form>
                      )}
                  </div>
                ))}
                {detail?.text && (
                  <>
                    <button onClick={() => show(undefined)}>关闭证据</button>
                    <pre>{detail.text}</pre>
                  </>
                )}
              </>
            ))}
          {section === '作业' &&
            (job ? (
              <>
                <h3>
                  {labels[job.kind]}　<State s={job.state} />
                </h3>
                <small>
                  {job.id} · {job.beat}
                </small>
                <p>
                  {job.state === 'cancelled'
                    ? '已取消，保留部分日志。'
                    : job.reason}
                </p>
                {job.state === 'queued' && (
                  <p>
                    若队列长时间未变化，请确认已在独立终端运行
                    Start-Runner.ps1。
                  </p>
                )}
                <div className="tabs">
                  {log?.files.map((file: string) => (
                    <button
                      key={file}
                      className={file === log.selected ? 'chosen' : ''}
                      onClick={() =>
                        act(async () =>
                          setLog(
                            await request(
                              'runner/' + job.id + '/log?name=' + file,
                            ),
                          ),
                        )
                      }
                    >
                      {file}
                    </button>
                  ))}
                  {job.state === 'succeeded' && (
                    <button
                      onClick={() =>
                        act(async () =>
                          show(await request('runner/' + job.id + '/evidence')),
                        )
                      }
                    >
                      验证收据
                    </button>
                  )}
                  {['queued', 'blocked', 'starting', 'running'].includes(
                    job.state,
                  ) && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          await post('runner/' + job.id + '/cancel')
                          note('已请求取消')
                        })
                      }
                    >
                      请求取消
                    </button>
                  )}
                </div>
                {detail?.review && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const out = await post('runner/' + job.id + '/export', {
                          digest: detail.review,
                        })
                        note('已导出作业复核清单 ' + out.path)
                      })
                    }
                  >
                    导出作业清单
                  </button>
                )}
                {detail?.findings?.map((f: any) => (
                  <p key={f.key}>
                    <State s={f.verdict} /> {f.key} · {f.reason} · {f.file} L
                    {f.line}
                  </p>
                ))}
                {log?.size > 65536 && <small>显示日志末尾 64 KiB</small>}
                <pre>{log?.text || '等待日志'}</pre>
              </>
            ) : (
              <p>暂无作业</p>
            ))}
          {section === '编辑' &&
            (source ? (
              <>
                <h3>{source.rel}</h3>
                {snippets.length > 0 && (
                  <>
                    <p>
                      建议会替换编辑框的全部内容，请先核对目标和完整性。批准差异后才写回。
                    </p>
                    <div className="tabs">
                      {snippets.map((text, i) => (
                        <button
                          key={i}
                          onClick={() => edit({ ...source, text })}
                        >
                          载入代码块 {i + 1} · {text.split('\n').length} 行
                        </button>
                      ))}
                      <button
                        onClick={() =>
                          edit({ ...source, text: source.original })
                        }
                      >
                        恢复原文
                      </button>
                    </div>
                  </>
                )}
                <textarea
                  aria-label="编辑源文件"
                  className="editor"
                  value={source.text}
                  onChange={(e) => edit({ ...source, text: e.target.value })}
                />
                <button
                  className="chosen"
                  onClick={() =>
                    act(async () => {
                      const result = await post('changes/propose', {
                        projectId: pid,
                        sessionId: sid,
                        file: source.file,
                        expected: source.sha,
                        text: source.text,
                      })
                      edit(undefined)
                      show({ ...result, id: result.change, state: 'proposed' })
                      await editList()
                    })
                  }
                >
                  生成差异
                </button>
              </>
            ) : detail ? (
              <>
                <pre>{detail.patch}</pre>
                {detail.state === 'proposed' && (
                  <div className="tabs">
                    {[true, false].map((allow) => (
                      <button
                        disabled={busy}
                        key={String(allow)}
                        onClick={() =>
                          act(async () => {
                            await post('changes/' + detail.id + '/apply', {
                              allow,
                              digest: detail.digest,
                            })
                            await editList()
                            show(undefined)
                            note(allow ? '已应用' : '已拒绝')
                          })
                        }
                      >
                        {allow ? '批准写入' : '拒绝'}
                      </button>
                    ))}
                  </div>
                )}
                {detail.state === 'applied' && (
                  <button
                    onClick={() =>
                      act(async () => {
                        const p = await post('changes/propose', {
                          projectId: pid,
                          sessionId: sid,
                          file: detail.file,
                          expected: detail.after_sha,
                          undoOf: detail.id,
                        })
                        show({ ...p, id: p.change, state: 'proposed' })
                        await editList()
                      })
                    }
                  >
                    预览单文件撤销
                  </button>
                )}
              </>
            ) : (
              <p>
                {snippets.length
                  ? '已提取 ' + snippets.length + ' 个代码块，请选择目标文件。'
                  : '选择文件预览差异。'}
                只有批准当前差异才会写入。
              </p>
            ))}
          {section === '知识库' && (
            <>
              <form
                className="tabs"
                onSubmit={(e) => {
                  e.preventDefault()
                  act(async () =>
                    hits(
                      await request(
                        'knowledge/' + pid + '?q=' + encodeURIComponent(query),
                      ),
                    ),
                  )
                }}
              >
                <input
                  placeholder="搜索中英文资料"
                  required
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <button>
                  <Search />
                  搜索知识库
                </button>
              </form>
              {results.map((r) => (
                <div key={r.ref_id} className="piece">
                  <h3>
                    {r.title} · {r.locator}
                  </h3>
                  <p>{r.body}</p>
                  {r.localOnly ? (
                    <small>仅本地</small>
                  ) : (
                    <button onClick={() => toggle(r.ref_id)}>
                      <Plus />
                      {plan.knowledge?.includes(r.ref_id)
                        ? '移除资料'
                        : '附加到下一轮'}
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
          {section === 'AMD 文档' && (
            <>
              <p>
                {detail?.warnings?.join(' · ')}{' '}
                {detail?.archived ? '归档结果' : ''}
              </p>
              {detail?.cards?.map((c: any, i: number) => (
                <div className="piece" key={i}>
                  <small>
                    {c.exact ? '匹配 2023.1' : '版本待核对'} · {c.versions}
                  </small>
                  {c.link && (
                    <a href={c.link} target="_blank" rel="noreferrer">
                      打开官方文档 <ArrowUpRight size={15} />
                    </a>
                  )}
                  <p>{c.text}</p>
                </div>
              ))}
              <RagPanel request={request} mock={false} active={live} />
            </>
          )}
          {section === '技能' &&
            items
              .filter((i) => !detail || detail.name === i.name)
              .map((i) => (
                <div key={i.name} className="piece">
                  <h3>{i.name}</h3>
                  <small>
                    {i.from ?? '新增'} → {i.to ?? '本地维护'} · {i.changed}{' '}
                    个文件差异
                  </small>
                  <p>{i.mode}</p>
                  {i.files?.length > 0 && (
                    <details>
                      <summary>变更文件</summary>
                      <pre>{i.files.join('\n')}</pre>
                    </details>
                  )}
                  {i.content && (
                    <details open>
                      <summary>{i.description || '本机行动手册'}</summary>
                      <pre>{i.content}</pre>
                    </details>
                  )}
                </div>
              ))}
        </div>
      </div>
    </div>
  )
}
