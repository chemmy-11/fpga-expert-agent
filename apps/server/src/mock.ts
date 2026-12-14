import type Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import type { Message, Session } from '../../../packages/contracts/src/index.ts'

const records = [
  [
    'prj13',
    'prj13.xpr',
    'XPR · 工程摘要',
    '顶层为 aurora_mem_bridge，目标器件为 xcku060-ffva1156-2-i。示例包含 48 个源文件。',
    'Top: aurora_mem_bridge\nPart: xcku060-ffva1156-2-i\nSources: 48',
  ],
  [
    'prj13',
    'aurora_mem_bridge.xdc',
    'XDC · 检查范围',
    '示例工程的约束入口为 xdc/aurora_mem_bridge.xdc。检查时还需要核对时钟定义、IP 生成约束和未约束端点。当前没有实现结果。',
    'Constraint set: constrs_1\nSource: xdc/aurora_mem_bridge.xdc\nCoverage: not evaluated',
  ],
  [
    'prj13',
    'arb3_tb.sv',
    '仿真 · 判据',
    '仲裁器仿真需要分开检查正常设计与缺陷对照。若负例只发生超时，不能据此认定测试检出了路由缺陷。',
    'POS: ARB3_TB: PASS\nNEG: response mismatch + FAIL\nTimeout: insufficient',
  ],
  [
    'prj6',
    'project_6.xpr',
    'XPR · 工程摘要',
    '示例工程使用 eth_udp_loop 顶层，提供单板 UDP 回显测试入口。板卡状态尚未验证。',
    'Top: eth_udp_loop\nTest: UDP echo\nBoard: unknown',
  ],
  [
    'prj6',
    'eth_udp_loop.xdc',
    'XDC · 检查范围',
    '约束文件为 eth_udp_loop.xdc。复核时需要对照实际板卡与时钟配置。',
    'File: eth_udp_loop.xdc\nCoverage: not evaluated',
  ],
] as const
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const now = () => new Date().toISOString()

export function answer(project: string, text: string): Message {
  if (
    /烧录|上板|启动构建|运行仿真|修改文件|执行命令|program_device|run_tcl/i.test(
      text,
    )
  )
    return {
      role: 'assistant',
      text: '当前为模拟环境，工程写入、构建和板卡操作均已禁用。没有执行任何操作。',
    }
  const rows = records.filter((r) => r[0] === project)
  const row = /xdc|约束|时钟|时序/i.test(text)
    ? rows[1]
    : /仿真|仲裁|arb/i.test(text)
      ? rows[2]
      : /工程|顶层|器件|文件|项目|xpr|top/i.test(text)
        ? rows[0]
        : undefined
  if (!row)
    return {
      role: 'assistant',
      text: '示例资料中没有匹配的内容。可以询问工程顶层、器件或 XDC 约束入口。',
    }
  return {
    role: 'assistant',
    text: row[3],
    ref: {
      id: randomUUID(),
      title: row[1],
      locator: row[2],
      text: row[4],
      sha: hash(row[4]),
    },
  }
}
export function seed(db: Database.Database) {
  db.transaction(() => {
    db.prepare(
      "INSERT OR IGNORE INTO workspaces VALUES('demo','EIF','{}',?)",
    ).run(now())
    for (const [id, name] of [
      ['prj13', 'Project 13'],
      ['prj6', 'Project 6'],
    ]) {
      db.prepare(
        "INSERT OR IGNORE INTO mounts VALUES(?,'demo',?,'read','{}')",
      ).run(id, 'mock://' + id)
      db.prepare(
        "INSERT OR IGNORE INTO projects VALUES(?,'demo',?,'.',?,'{}',1)",
      ).run(id, id, name)
    }
  }).immediate()
}
export function create(
  db: Database.Database,
  projectId: string,
  mode: Session['mode'],
) {
  const id = randomUUID(),
    time = now()
  db.prepare("INSERT INTO sessions VALUES(?,?,?,'新会话','idle',1,?,?)").run(
    id,
    projectId,
    mode,
    time,
    time,
  )
  db.prepare(
    "INSERT INTO runtime_segments VALUES(?,1,?,'{}','mock','idle',?,NULL)",
  ).run(id, id, time)
  return id
}
export function turn(
  db: Database.Database,
  id: string,
  project: string,
  text: string,
) {
  const time = now(),
    turnId = randomUUID(),
    result = answer(project, text)
  db.prepare(
    "INSERT INTO turns VALUES(?,?,1,NULL,NULL,'{}',NULL,'finished',?)",
  ).run(turnId, id, time)
  const write = db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)')
  for (const [seq, msg] of (
    [{ role: 'user', text }, result] as Message[]
  ).entries()) {
    write.run(randomUUID(), turnId, seq, msg.role, JSON.stringify(msg), time)
  }
  const ref = result.ref
  if (ref)
    db.prepare("INSERT INTO citations VALUES(?,?,'mock',?,?,?)").run(
      ref.id,
      turnId,
      ref.sha,
      ref.locator,
      JSON.stringify(ref),
    )
  db.prepare(
    "UPDATE sessions SET updated_at=?, title=CASE WHEN title='新会话' THEN ? ELSE title END WHERE id=?",
  ).run(time, Array.from(text).slice(0, 28).join(''), id)
  return turnId
}
