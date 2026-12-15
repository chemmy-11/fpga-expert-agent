import type Database from 'better-sqlite3'
import { randomUUID, createHash } from 'node:crypto'
import {
  join,
  dirname,
  basename,
  relative,
  resolve,
  isAbsolute,
  parse,
  sep,
} from 'node:path'
import {
  realpathSync,
  lstatSync,
  fstatSync,
  openSync,
  closeSync,
  readSync,
  readdirSync,
} from 'node:fs'
import { z } from 'zod'
import {
  mount,
  dependency,
  locationRef,
} from '../../../packages/contracts/src/index.ts'
import { parseXdc, parseXpr } from './parsers.ts'
import { summary, roots } from './context.ts'

export class WorkspaceError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
  ) {
    super(message)
  }
}
function deny(message = '路径不在允许的只读范围内'): never {
  throw new WorkspaceError(message)
}
const slash = (v: string) => v.replaceAll('\\', '/')
const inside = (root: string, file: string) => {
  const rel = relative(root, file)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
const forbidden =
  /^(?:\.|.*[. ]$|(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|(?:out|output|node_modules|logs|cache|secrets|.*\.(?:cache|gen|runs|sim|hw|ip_user_files))$)|[<>:"|?*\x00-\x1f]/i
const allowed =
  /\.(?:xpr|xdc|v|vh|sv|svh|vhd|vhdl|xci|bd|tcl|coe|mem|mif|sdc|rpt)$/i
type Root = { id: string; root: string; identity: string; localOnly: boolean }
type Config = {
  editable?: boolean
  xpr: string
  encoding: 'utf-8' | 'gbk'
  dependencies: string[]
}
const identity = (s: { dev: bigint; ino: bigint }) => s.dev + ':' + s.ino
function safePath(path: string) {
  const p = resolve(path)
  const parts = p.slice(parse(p).root.length).split(sep)
  let current = parse(p).root
  for (const item of parts) {
    if (forbidden.test(item)) deny()
    current = join(current, item)
    if (lstatSync(current).isSymbolicLink()) deny()
  }
  if (realpathSync.native(p).toLowerCase() !== p.toLowerCase()) deny()
  return p
}
function directory(path: string, privateDir: string) {
  if (
    !isAbsolute(path) ||
    /^[/\\]{2}/.test(path) ||
    slash(path).split('/').includes('..')
  )
    deny()
  const root = safePath(path)
  if (
    root === parse(root).root ||
    inside(privateDir, root) ||
    inside(root, privateDir)
  )
    deny()
  const stat = lstatSync(root, { bigint: true })
  if (!stat.isDirectory()) deny()
  return { root, identity: identity(stat) }
}
function check(root: Root, rel: string) {
  if (
    !rel ||
    slash(rel)
      .split('/')
      .some((s) => !s || forbidden.test(s)) ||
    !allowed.test(rel)
  )
    deny()
  if (
    identity(lstatSync(safePath(root.root), { bigint: true })) !== root.identity
  )
    deny('挂载目录已改变，请重新登记')
  const path = safePath(join(root.root, rel))
  const stat = lstatSync(path, { bigint: true })
  if (
    !inside(root.root, path) ||
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.size > 8000000n
  )
    deny('文件类型、大小或链接不受支持')
  return { path, stat }
}
function load(root: Root, rel: string, encoding: string) {
  const { path, stat } = check(root, rel)
  const fd = openSync(path, 'r')
  try {
    const verify = () => {
      const actual = fstatSync(fd, { bigint: true })
      if (
        identity(actual) !== identity(stat) ||
        actual.size !== stat.size ||
        actual.ctimeNs !== stat.ctimeNs ||
        identity(check(root, rel).stat) !== identity(stat)
      )
        deny('文件在读取时发生变更')
    }
    verify()
    const data = Buffer.alloc(Number(stat.size))
    let n = 0
    while (n < data.length) {
      const count = readSync(fd, data, n, data.length - n, n)
      if (!count) deny('文件在读取时发生变更')
      n += count
    }
    verify()
    const sha = createHash('sha256').update(data).digest('hex')
    const text = new TextDecoder(/\.xpr$/i.test(rel) ? 'utf-8' : encoding, {
      fatal: true,
    }).decode(data)
    if (text.includes('\0')) deny()
    return { sha, text }
  } finally {
    closeSync(fd)
  }
}
function expand(raw: string, xpr: string) {
  const dir = dirname(xpr),
    base = join(dir, parse(xpr).name)
  const vars: Record<string, string> = {
    PPRDIR: dir,
    PSRCDIR: base + '.srcs',
    PGENDIR: base + '.gen',
    PCACHEDIR: base + '.cache',
    PRUNDIR: base + '.runs',
    PIPUSERFILESDIR: base + '.ip_user_files',
  }
  const v = slash(raw).replace(/^\$(\w+)(?=\/|$)/, (_, key) => vars[key] ?? '$')
  if (v.includes('$') || /^[/\\]{2}/.test(v) || /^[a-z]:[^/\\]/i.test(v))
    return ''
  return resolve(dir, v)
}
export function workspace(
  db: Database.Database,
  opt: { dir: string; projects?: Record<string, string> },
) {
  const privateDir = resolve(opt.dir)
  const get = (id: string) => {
    const row = db.prepare('SELECT * FROM mounts WHERE id=?').get(id) as any
    if (!row) deny('尚未挂载')
    return { id, root: row.root, ...JSON.parse(row.identity_json) } as Root
  }
  const config = (pid: string) => {
    const row = db
      .prepare('SELECT mount_id,config_json FROM projects WHERE id=?')
      .get(pid) as any
    if (!row) deny('工程未登记')
    const cfg = JSON.parse(row.config_json) as Config
    if (!cfg.xpr) deny('XPR 不可用')
    const main = get(row.mount_id)
    return {
      cfg,
      main,
      all: [main, ...cfg.dependencies.map(get)].sort(
        (a, b) => b.root.length - a.root.length,
      ),
    }
  }
  function register(
    path: string,
    localOnly: boolean,
    id = randomUUID() as string,
  ) {
    const { root, identity } = directory(path, privateDir)
    const found = db
      .prepare('SELECT id FROM mounts WHERE root=? COLLATE NOCASE')
      .get(root) as any
    if (found && found.id !== id) {
      const existing = get(found.id)
      if (existing.identity !== identity || existing.localOnly !== localOnly)
        deny('目录已按其他权限或身份登记')
      return existing
    }
    db.prepare(
      "INSERT INTO mounts VALUES(?,'demo',?,'read',?) ON CONFLICT(id) DO UPDATE SET root=excluded.root,identity_json=excluded.identity_json",
    ).run(id, root, JSON.stringify({ identity, localOnly }))
    return get(id)
  }
  function create(data: z.infer<typeof mount>, preset?: string) {
    const main = register(data.root, data.localOnly, preset)
    const xpr = slash(data.xpr)
    if (!/\.xpr$/i.test(xpr)) deny()
    const xml = load(main, xpr, 'utf-8')
    try {
      parseXpr(xml.text)
    } catch {
      deny('XPR XML 结构无效')
    }
    const cfg = JSON.stringify({
      xpr,
      dependencies: [],
      encoding: data.encoding,
      editable: data.editable === true,
    })
    const projectId = preset ?? randomUUID()
    if (preset)
      db.prepare('UPDATE projects SET config_json=?,rel=? WHERE id=?').run(
        cfg,
        xpr,
        preset,
      )
    else {
      if (
        db
          .prepare(
            'SELECT id FROM projects WHERE mount_id=? AND rel=? COLLATE NOCASE',
          )
          .get(main.id, xpr)
      )
        deny('该工程已经挂载')
      db.prepare("INSERT INTO projects VALUES(?,'demo',?,?,?,?,1)").run(
        projectId,
        main.id,
        xpr,
        data.name,
        cfg,
      )
    }
    return projectId
  }
  for (const [id, file] of Object.entries(opt.projects ?? roots)) {
    if (
      !db
        .prepare("SELECT id FROM projects WHERE id=? AND config_json='{}'")
        .get(id)
    )
      continue
    const root = opt.projects ? dirname(file) : dirname(dirname(file))
    try {
      db.transaction(() =>
        create(
          {
            name: id,
            root,
            xpr: relative(root, file),
            encoding: 'utf-8',
            localOnly: false,
          },
          id,
        ),
      )()
    } catch {
      /* Missing projects remain visible, without access. */
    }
  }
  function attach(pid: string, data: z.infer<typeof dependency>) {
    const { cfg, main } = config(pid)
    const dep = register(data.root, data.localOnly)
    if (
      dep.id === main.id ||
      cfg.dependencies.includes(dep.id) ||
      cfg.dependencies.length >= 24
    )
      deny('依赖重复或数量超限')
    cfg.dependencies.push(dep.id)
    db.prepare(
      'UPDATE projects SET config_json=?,version=version+1 WHERE id=?',
    ).run(JSON.stringify(cfg), pid)
    return pid
  }
  function catalog(pid: string) {
    const { cfg, main, all } = config(pid)
    const doc = load(main, cfg.xpr, 'utf-8')
    const parsed = parseXpr(doc.text)
    if (parsed.files.length > 5000) deny('XPR 声明的文件数量超过 5000')
    const xpr = join(main.root, cfg.xpr)
    const restricted = db
      .prepare(
        "SELECT root FROM mounts WHERE json_extract(identity_json,'$.localOnly')=1",
      )
      .pluck()
      .all() as string[]
    function locate(path: string, set: string, line: number) {
      const owner = path && all.find((m) => inside(m.root, path))
      if (!owner)
        return {
          set,
          line,
          rel: basename(path) || '未知路径',
          mountId: '',
          localOnly: true,
          state: '未挂载',
        }
      const rel = slash(relative(owner.root, path))
      const localOnly =
        main.localOnly || restricted.some((root) => inside(root, path))
      let state = '可读'
      try {
        check(owner, rel)
      } catch {
        state = '缺失或受限'
      }
      return { set, line, rel, mountId: owner.id, localOnly, state }
    }
    const entries = [
      locate(xpr, 'XPR', 1),
      ...parsed.files.map((f) =>
        locate(expand(f.attrs.Path, xpr), f.set, f.line),
      ),
    ]
    const read = (ref: z.infer<typeof locationRef>) => {
      const entry = entries.find(
        (e) =>
          e.mountId === ref.mountId && e.rel === ref.rel && e.state === '可读',
      )
      if (!entry) return deny('文件未在当前工程声明或不可读')
      const data =
        ref.rel === cfg.xpr && ref.mountId === main.id
          ? doc
          : load(
              all.find((m) => m.id === ref.mountId)!,
              ref.rel,
              cfg.encoding,
            )
      const lines = data.text.split(/\r\n?|\n/)
      return { ...entry, ...data, lines }
    }
    const preview = summary(xpr, parsed)
    return {
      entries,
      parsed,
      read,
      preview,
      sha: doc.sha,
      localOnly: entries[0].localOnly,
      all,
    }
  }
  function describe(pid: string) {
    const { entries, parsed, read, preview, sha, all } = catalog(pid)
    let scanned = 0
    const xdc = entries
      .filter((e) => /\.xdc$/i.test(e.rel) && e.state === '可读')
      .map((entry) => {
        try {
          const { text, sha: fileSha } = read(entry)
          scanned += text.length
          if (scanned > 8000000)
            return { ...entry, commands: [], issues: ['超出静态解析大小上限'] }
          return { ...entry, fileSha, ...parseXdc(text) }
        } catch {
          return { ...entry, commands: [], issues: ['无法解码文件'] }
        }
      })
    return {
      entries,
      xdc,
      parsed,
      preview,
      sha,
      mounts: all.map(({ root, id, localOnly }) => ({ root, id, localOnly })),
    }
  }
  function search(pid: string, q: string) {
    const { entries, read } = catalog(pid)
    const hits = []
    let bytes = 0
    for (const e of entries) {
      if (e.state !== '可读' || !/\.(xdc|svh?|vh?|vhdl?|xpr)$/i.test(e.rel))
        continue
      try {
        const { lines, text } = read(e)
        bytes += text.length
        for (const [i, line] of lines.entries()) {
          const pos = line.toLowerCase().indexOf(q.toLowerCase())
          if (pos >= 0)
            hits.push({
              ...e,
              start: i + 1,
              text: line.slice(Math.max(0, pos - 45), pos + 100),
            })
          if (hits.length >= 80) return { hits, truncated: true }
        }
        if (bytes > 16000000) return { hits, truncated: true }
      } catch {
        continue
      }
    }
    return { hits, truncated: false }
  }
  function discover(path: string) {
    const { root } = directory(path, privateDir)
    const files: string[] = []
    let scanned = 0
    function visit(dir: string, depth: number) {
      if (depth > 4 || ++scanned > 250 || files.length >= 50) return
      for (const entry of readdirSync(safePath(dir), { withFileTypes: true })) {
        if (forbidden.test(entry.name) || entry.isSymbolicLink()) continue
        const path = join(dir, entry.name)
        if (entry.isFile() && /\.xpr$/i.test(entry.name))
          files.push(slash(relative(root, path)))
        else if (entry.isDirectory()) visit(path, depth + 1)
      }
    }
    visit(root, 0)
    return files
  }
  function writable(pid: string, ref: z.infer<typeof locationRef>) {
    const { main, cfg } = config(pid)
    if (!cfg.editable) deny('请在挂载时明确允许 Build 编辑')
    const source = catalog(pid).read(ref)
    if (
      ref.mountId !== main.id ||
      !/^.*\.(?:v|sv|vh|svh|vhd|vhdl|xdc)$/i.test(ref.rel)
    )
      deny('仅限主根 RTL/XDC')
    const path = check(main, ref.rel).path
    const nested = db
      .prepare('SELECT root FROM mounts WHERE id<>?')
      .pluck()
      .all(main.id) as string[]
    if (nested.some((m) => inside(m, path) && inside(main.root, m)))
      deny('依赖挂载只读')
    return { path, encoding: cfg.encoding, source }
  }
  return { catalog, describe, search, create, attach, discover, writable }
}
export type Workspace = ReturnType<typeof workspace>
