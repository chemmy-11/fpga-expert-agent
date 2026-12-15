import { useEffect, useRef, useState } from 'react'
import { X, FileCode2, Search, Pin, Plus, FolderOpen } from 'lucide-react'
import type {
  ContextPlan,
  Citation,
} from '../../../packages/contracts/src/index.ts'
import type { workspace } from '../../server/src/workspace.ts'
type Catalog = ReturnType<ReturnType<typeof workspace>['describe']>
type Entry = Pick<Catalog['entries'][number], 'mountId' | 'rel'>
type Source = Entry & {
  text: string
  start: number
  end: number
  total: number
  sha: string
  localOnly: boolean
}
type Request = (path: string, body?: unknown, mock?: boolean) => Promise<any>
type Props = {
  pid: string
  name: string
  plan: ContextPlan
  update: (p: ContextPlan) => void
  request: Request
  close: () => void
  open: (id: string) => void
  initial: string
  reference?: Citation
}
export function Explorer({
  pid,
  name,
  plan,
  update,
  request,
  close,
  open,
  initial,
  reference,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [tab, setTab] = useState(initial)
  const [catalog, setCatalog] = useState<Catalog>()
  const [source, setSource] = useState<Source>()
  const [range, setRange] = useState([1, 40])
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<{
    hits: (Entry & { start: number; text: string })[]
    truncated: boolean
  }>()
  const [local, setLocal] = useState(true)
  const [path, setPath] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const [picking, setPicking] = useState(false)
  const [filter, setFilter] = useState('')
  const [notice, setNotice] = useState('')
  const base = 'projects/' + pid + '/'
  function run(fn: () => Promise<void>) {
    setError('')
    setNotice('')
    fn().catch((e) => setError(e.message))
  }
  async function pickDirectory() {
    if (picking) return
    setPicking(true)
    setError('')
    setNotice('')
    try {
      const result = (await request('system/pick-directory', {}, false)) as {
        path?: string | null
      } | null
      const picked = result?.path
      if (!picked) {
        setNotice('未选择目录')
        return
      }
      setPath(picked)
      setPaths([])
      setError('')
      setNotice('')
      const found = (await request(
        'projects/discover',
        { root: picked },
        false,
      )) as string[]
      setPaths(found)
      if (found.length) {
        setNotice('已找到 XPR，请选择要挂载的工程')
      } else {
        setError('未找到 XPR，请选择包含 XPR 的目录')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPicking(false)
    }
  }
  async function load() {
    setCatalog(await request(base + 'catalog'))
  }
  async function view(f: Entry, start = 1, end = start + 39) {
    const s = await request(
      base + 'source',
      { mountId: f.mountId, rel: f.rel, start, end },
      false,
    )
    setSource(s)
    setRange([s.start, s.end])
  }
  useEffect(() => {
    modal.current?.showModal()
    if (initial !== '挂载')
      run(async () => {
        await load()
        if (reference?.mountId && reference.rel)
          await view(
            { mountId: reference.mountId, rel: reference.rel },
            reference.start,
            reference.end,
          )
      })
  }, [])
  function add(pinned: boolean) {
    if (!source) return
    const { mountId, rel, start, end, sha } = source
    const items = plan.items.filter(
      (i) =>
        !(
          i.mountId === mountId &&
          i.rel === rel &&
          i.start === start &&
          i.end === end
        ),
    )
    update({
      ...plan,
      items: [
        ...items,
        { mountId, rel, start, end, sha, pinned, exclude: false },
      ],
    })
    setNotice(pinned ? '已固定，后续回合将继续附加' : '已加入下一回合')
  }
  const files = catalog?.entries.filter((f) =>
    f.rel.toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <dialog ref={modal} className="explorer" onCancel={close}>
      <header>
        <FolderOpen />
        {name}
        <small>只读</small>
        <button aria-label="关闭工程浏览器" onClick={close}>
          <X />
        </button>
      </header>
      <div className="tabs">
        {['文件', '约束', '搜索', '上下文', '挂载'].map((t) => (
          <button
            key={t}
            className={tab === t ? 'chosen' : ''}
            onClick={() => {
              setTab(t)
              setFilter('')
              setError('')
              if (t !== '挂载' && !catalog) run(load)
            }}
          >
            {t}
            {t === '上下文' ? ' ' + plan.items.length : ''}
          </button>
        ))}
      </div>
      {error && <div role="alert">{error}</div>}
      {notice && <div role="status">{notice}</div>}
      <div className="explore-grid">
        <div className="tree">
          {tab === '挂载' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                run(async () => {
                  const localOnly = data.has('localOnly')
                  if (!paths.length) {
                    const result = await request(
                      'projects/discover',
                      { root: path },
                      false,
                    )
                    setPaths(result)
                    if (!result.length)
                      setError('未找到 XPR，请选择更具体的目录')
                    return
                  }
                  const p = await request(
                    'projects',
                    {
                      root: path,
                      name:
                        data.get('name') ||
                        String(data.get('xpr')).split('/').at(-1),
                      editable: data.has('editable'),
                      xpr: data.get('xpr'),
                      encoding: data.get('encoding'),
                      localOnly,
                    },
                    false,
                  )
                  open(p.id)
                })
              }}
            >
              <h3>本机目录</h3>
              <div className="tabs pick-row">
                <input
                  aria-label="工程根目录"
                  required
                  placeholder="D:/FPGA/prj/project_13"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value)
                    setPaths([])
                  }}
                />
                <button
                  type="button"
                  disabled={picking}
                  onClick={pickDirectory}
                >
                  <FolderOpen aria-hidden="true" />
                  {picking ? '选择中…' : '选择目录'}
                </button>
              </div>
              {paths.length > 0 && (
                <>
                  <select aria-label="选择 XPR" name="xpr">
                    {paths.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                  <input name="name" placeholder="工程名称（可选）" />
                  <label>
                    <input type="checkbox" name="editable" />{' '}
                    允许逐次审批后编辑主目录
                  </label>
                  <select name="encoding">
                    <option value="utf-8">UTF-8</option>
                    <option value="gbk">GBK</option>
                  </select>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  name="localOnly"
                  checked={local}
                  onChange={(e) => setLocal(e.target.checked)}
                />
                仅限本地，禁止发送给模型
              </label>
              <button className="chosen" type="submit">
                {paths.length ? '确认挂载工程' : '查找 XPR'}
              </button>
              <button
                type="button"
                onClick={() =>
                  run(async () => {
                    await request(
                      base + 'dependencies',
                      { root: path, localOnly: local },
                      false,
                    )
                    await load()
                    setTab('文件')
                    setNotice('已添加只读依赖')
                  })
                }
              >
                作为当前工程的只读依赖
              </button>
              <p>
                工程根目录应包含 XPR、RTL
                和约束目录。外部依赖须单独登记。只有取消“仅限本地”后，才可手动选择片段发送。
              </p>
            </form>
          )}
          {tab === '文件' && catalog && (
            <>
              <h3>{catalog.parsed.top ?? '未设置顶层'}</h3>
              <p>
                {catalog.parsed.part} · Vivado{' '}
                {catalog.parsed.version || '未知'}
              </p>
              <details>
                <summary>
                  {catalog.parsed.sets.length} 个文件集 ·{' '}
                  {catalog.parsed.runs.length} 个运行配置
                </summary>
                {catalog.mounts.map((m) => (
                  <p key={m.id}>
                    {m.root} · {m.localOnly ? '仅本地' : '只读'}
                  </p>
                ))}
                {catalog.parsed.sets.map((s) => (
                  <button
                    key={s.line}
                    onClick={() => run(() => view(catalog.entries[0], s.line))}
                  >
                    {s.attrs.Name} · {s.files.length}
                  </button>
                ))}
                {catalog.parsed.runs.map((r) => (
                  <button
                    key={r.line}
                    onClick={() => run(() => view(catalog.entries[0], r.line))}
                  >
                    {r.attrs.Id} · {r.attrs.State}
                  </button>
                ))}
              </details>
              <input
                placeholder="筛选文件"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {files?.map((f, i) => (
                <button
                  key={i}
                  title={f.rel}
                  disabled={f.state !== '可读'}
                  onClick={() => run(() => view(f))}
                >
                  <FileCode2 />
                  <span>
                    {f.rel}
                    <small>
                      {f.set} · {f.state}
                      {f.localOnly ? ' · 仅本地' : ''}
                    </small>
                  </span>
                </button>
              ))}
            </>
          )}
          {tab === '约束' && catalog && (
            <>
              <p>
                当前约束集 {catalog.parsed.constraints ?? '未知'} · 静态解析
              </p>
              <input
                placeholder="筛选时钟、端口或命令"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {!catalog.xdc.length && <p>未找到可读 XDC</p>}
              {catalog.xdc.map((f) => (
                <div key={f.rel}>
                  <h3>{f.rel}</h3>
                  <p>
                    {f.commands.length} 条命令 ·{' '}
                    {f.commands.filter((c) => c.kind === 'clock').length}{' '}
                    条时钟定义
                  </p>
                  {f.issues.map((i) => (
                    <p key={i}>{i}</p>
                  ))}
                  {f.commands
                    .filter((c) =>
                      c.raw.toLowerCase().includes(filter.toLowerCase()),
                    )
                    .map((c, i) => (
                      <button
                        key={i}
                        onClick={() => run(() => view(f, c.start, c.end))}
                      >
                        <span>
                          <small>
                            L{c.start} {c.dynamic ? '· 需 Tcl 求值' : ''}
                          </small>
                          {c.raw}
                        </span>
                      </button>
                    ))}
                </div>
              ))}
            </>
          )}
          {tab === '搜索' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                run(async () =>
                  setSearch(
                    await request(
                      base + 'search?q=' + encodeURIComponent(query),
                    ),
                  ),
                )
              }}
            >
              <input
                required
                placeholder="搜索工程原文"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button>
                <Search />
                搜索原文
              </button>
              {search && (
                <p>
                  {search.hits.length} 条结果{' '}
                  {search.truncated ? '· 已截断' : ''}
                </p>
              )}
              {search?.hits.map((h, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => run(() => view(h, h.start, h.start))}
                >
                  <span>
                    <small>
                      {h.rel} · L{h.start}
                    </small>
                    {h.text}
                  </span>
                </button>
              ))}
            </form>
          )}
          {tab === '上下文' && (
            <>
              <h3>下一回合</h3>
              <p>
                固定片段跨回合保留。排除仅影响后续装配，清除历史影响请新建会话。
              </p>
              <label>
                注入预算（估算 Token）
                <input
                  type="number"
                  min={128}
                  max={16000}
                  value={plan.budget}
                  onChange={(e) =>
                    update({ ...plan, budget: Number(e.target.value) })
                  }
                />
              </label>
              <select
                aria-label="上下文意图"
                value={plan.intent}
                onChange={(e) =>
                  update({
                    ...plan,
                    intent: e.target.value as ContextPlan['intent'],
                  })
                }
              >
                <option value="auto">按问题排序</option>
                <option value="xdc">约束优先</option>
                <option value="rtl">RTL 优先</option>
                <option value="sim">仿真优先</option>
              </select>
              {plan.items.map((item, i) => {
                const change = (patch: Partial<typeof item>) =>
                  update({
                    ...plan,
                    items: plan.items.map((v, j) =>
                      j === i ? { ...v, ...patch } : v,
                    ),
                  })
                return (
                  <div className="piece" key={i}>
                    <button
                      onClick={() =>
                        run(() => view(item, item.start, item.end))
                      }
                    >
                      {item.rel} · L{item.start}–{item.end}
                    </button>
                    <div className="tabs">
                      <button onClick={() => change({ pinned: !item.pinned })}>
                        {item.pinned ? '取消固定' : '固定'}
                      </button>
                      <button
                        onClick={() => change({ exclude: !item.exclude })}
                      >
                        {item.exclude ? '恢复' : '排除'}
                      </button>
                      <button
                        onClick={() =>
                          update({
                            ...plan,
                            items: plan.items.filter((_, j) => j !== i),
                          })
                        }
                      >
                        移除
                      </button>
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </div>
        <div className="reader">
          {source && tab !== '挂载' ? (
            <>
              <h3>{source.rel}</h3>
              {reference?.fileSha && source.rel === reference.rel && (
                <p>
                  {reference.fileSha === source.sha
                    ? '与引用版本一致'
                    : '当前文件已更新，原引用已保留'}
                </p>
              )}
              <form
                className="tabs"
                onSubmit={(e) => {
                  e.preventDefault()
                  run(() => view(source, range[0], range[1]))
                }}
              >
                {[0, 1].map((i) => (
                  <input
                    key={i}
                    aria-label={i ? '结束行' : '起始行'}
                    type="number"
                    min={1}
                    max={source.total}
                    value={range[i]}
                    onChange={(e) =>
                      setRange(
                        range.map((v, j) =>
                          j === i ? Number(e.target.value) : v,
                        ),
                      )
                    }
                  />
                ))}
                <button>读取行段</button>
                <small>共 {source.total} 行</small>
              </form>
              <pre>
                {source.text.split('\n').map((l, i) => (
                  <div key={i}>
                    <span>{source.start + i}</span>
                    {l}
                  </div>
                ))}
              </pre>
              <div className="tabs">
                {source.localOnly ? (
                  '仅限本地，不能附加'
                ) : (
                  <>
                    <button className="chosen" onClick={() => add(false)}>
                      <Plus />
                      附加 L{source.start}–{source.end}
                    </button>
                    <button onClick={() => add(true)}>
                      <Pin />
                      固定片段
                    </button>
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="empty-reader">
              <FileCode2 size={30} />
              <p>
                {tab === '挂载'
                  ? '登记工程目录不会自动发送源码'
                  : '选择文件、约束命令或搜索结果查看原文'}
              </p>
            </div>
          )}
        </div>
      </div>
    </dialog>
  )
}
