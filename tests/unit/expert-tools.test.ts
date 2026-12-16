import { test, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../../packages/db/src/index.ts'
import { seed } from '../../apps/server/src/mock.ts'
import { workspace } from '../../apps/server/src/workspace.ts'
import { knowledge } from '../../apps/server/src/kb.ts'
import { expertTools } from '../../packages/runtime/src/gateway.ts'
import {
  runExpertTool,
  type ExpertToolContext,
} from '../../apps/server/src/expertTools.ts'

function fixture(localOnly = false) {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-tools-'))
  const root = join(dir, 'uart-led-demo')
  const data = join(dir, 'data')
  mkdirSync(root, { recursive: true })
  mkdirSync(data, { recursive: true })
  writeFileSync(
    join(root, 'uart_led_demo.xpr'),
    [
      '<Project Version="7" Minor="63" Path="uart_led_demo.xpr">',
      '<Configuration><Option Name="Part" Val="xc7a35tcsg324-1"/></Configuration>',
      '<FileSets>',
      '<FileSet Name="sources_1" Type="DesignSrcs"><Option Name="TopModule" Val="uart_led_top"/><File Path="$PPRDIR/top.v"/></FileSet>',
      '<FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet>',
      '</FileSets></Project>',
    ].join('\n'),
  )
  writeFileSync(join(root, 'top.v'), 'module uart_led_top; endmodule\n')
  writeFileSync(
    join(root, 'clock.xdc'),
    'create_clock -period 10.000 -name sys_clk [get_ports clk]\n',
  )
  const db = openDatabase(':memory:')
  seed(db)
  const ws = workspace(db, { dir: data, projects: {} })
  const projectId = ws.create({
    name: 'uart-led-demo',
    root,
    xpr: 'uart_led_demo.xpr',
    encoding: 'utf-8',
    editable: false,
    localOnly,
  })
  const kb = knowledge(db, data)
  const ctx: ExpertToolContext = {
    db,
    ws,
    kb,
    dir: data,
    projectId,
    mode: 'chat',
  }
  return {
    ctx,
    root,
    async close() {
      db.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

test('expert skills include the local read-only playbook and Ross adaptation metadata', async () => {
  const f = fixture()
  try {
    const list = await runExpertTool(f.ctx, expertTools.skillList, {})
    expect(list.isError).toBeFalsy()
    expect(list.structuredContent).toMatchObject({
      kind: 'skill-list',
      summary: '可用专属技能 11 项',
    })
    const entries = (list.structuredContent as any).entries
    expect(entries.map((entry: any) => entry.name)).toEqual(
      expect.arrayContaining([
        'fpga-review-playbook',
        'vivado-timing-methodology-checks',
        'amd-doc-search',
      ]),
    )
    const local = await runExpertTool(f.ctx, expertTools.skillRead, {
      name: 'fpga-review-playbook',
    })
    expect(local.isError).toBeFalsy()
    expect(local.content[0].text).toContain('FPGA 工程复核行动手册')
    expect(local.structuredContent).toMatchObject({
      kind: 'skill',
      name: 'fpga-review-playbook',
      custom: true,
      version: '1.0.0',
    })
    const ross = await runExpertTool(f.ctx, expertTools.skillRead, {
      name: 'vivado-timing-methodology-checks',
    })
    expect(ross.isError).toBeFalsy()
    expect(ross.content[0].text).toContain('使用本地 timing 校验器')
    expect(ross.structuredContent).toMatchObject({
      kind: 'skill',
      custom: false,
      name: 'vivado-timing-methodology-checks',
    })
    const missing = await runExpertTool(f.ctx, expertTools.skillRead, {
      name: 'not-a-real-skill',
    })
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toContain('未找到专属技能')
  } finally {
    await f.close()
  }
})

test('kb_search returns only allowed sources and never sends local-only snippets to the model', async () => {
  const f = fixture()
  try {
    await f.ctx.kb.ingest({
      name: 'timing-review-notes.md',
      scope: 'project',
      projectId: f.ctx.projectId,
      content: Buffer.from(
        '# 时序复核经验\nreport_timing_summary 先核对 WNS/TNS，再检查输入延迟约束。\n',
      ).toString('base64'),
      localOnly: false,
    })
    await f.ctx.kb.ingest({
      name: 'private-notes.md',
      scope: 'project',
      projectId: f.ctx.projectId,
      content: Buffer.from(
        '时序 confidential-marker 仅本地记录，不可发送给外部模型。\n',
      ).toString('base64'),
      localOnly: true,
    })
    const out = await runExpertTool(f.ctx, expertTools.kbSearch, {
      query: '时序',
    })
    expect(out.isError).toBeFalsy()
    expect(out.structuredContent).toMatchObject({
      kind: 'kb',
      totalAllowed: 1,
      filteredLocal: 1,
    })
    const hit = (out.structuredContent as any).hits[0]
    expect(hit.title).toBe('timing-review-notes.md')
    expect(hit.locator).toMatch(/^L\d+/)
    expect(hit.excerpt).toContain('WNS/TNS')
    expect(out.content[0].text).toContain('timing-review-notes.md')
    expect(out.content[0].text).not.toContain('confidential-marker')
    expect(JSON.stringify(out.structuredContent)).not.toContain(
      'confidential-marker',
    )
    const none = await runExpertTool(f.ctx, expertTools.kbSearch, {
      query: '记录',
    })
    expect(none.isError).toBeFalsy()
    expect(none.content[0].text).toContain('仅限本地')
    expect(none.content[0].text).not.toContain('confidential-marker')
    expect(none.structuredContent).toMatchObject({
      kind: 'kb',
      totalAllowed: 0,
      filteredLocal: 1,
    })
  } finally {
    await f.close()
  }
})

test('amd_doc_search calls the local RAG only with fixed public terms and reports exact/misses honestly', async () => {
  const f = fixture()
  try {
    const calls: any[] = []
    f.ctx.rag = async (input) => {
      calls.push(input)
      return {
        cards: [
          {
            versions: '2023.1',
            exact: true,
            link: 'https://docs.amd.com/r/2023.1-English/ug906/report_timing_summary',
            text: 'DOC #UG906\nTitle: report_timing_summary\nReport timing summary with WNS/TNS.',
          },
          {
            versions: '2024.1',
            exact: false,
            text: 'DOC #UG906\nTitle: report_timing_summary (newer)',
          },
        ],
        warnings: [],
      }
    }
    const out = await runExpertTool(f.ctx, expertTools.amdDocSearch, {
      term: 'report_timing_summary',
    })
    expect(out.isError).toBeFalsy()
    expect(calls).toEqual([
      { term: 'report_timing_summary', mode: 'local', onlineAllowed: false },
    ])
    expect(out.structuredContent).toMatchObject({
      kind: 'rag',
      term: 'report_timing_summary',
      total: 2,
      exact: 1,
      summary: '本地 RAG 返回 2 张卡片 · 2023.1 精确匹配 1 张',
    })
    expect((out.structuredContent as any).cards).toHaveLength(2)
    expect(out.content[0].text).toContain('2023.1 精确匹配')
    expect(out.content[0].text).toContain('https://docs.amd.com/')
    const invalid = await runExpertTool(f.ctx, expertTools.amdDocSearch, {
      term: 'private_user_query',
    } as any)
    expect(invalid.isError).toBe(true)

    f.ctx.rag = async () => ({ cards: [], warnings: ['DOC_LOCAL_UNAVAILABLE'] })
    const unavailable = await runExpertTool(f.ctx, expertTools.amdDocSearch, {
      term: 'check_timing',
    })
    expect(unavailable.isError).toBe(true)
    expect(unavailable.structuredContent).toMatchObject({
      kind: 'rag',
      total: 0,
      summary: '本地 RAG 不可用，未返回文档',
    })
    expect(unavailable.content[0].text).toContain('不可用')
  } finally {
    await f.close()
  }
})

test('Vivado MCP tools are offline, read-only, path-bound and reject local-only projects', async () => {
  const f = fixture()
  try {
    const calls: any[] = []
    f.ctx.mcp = async (tool, payload) => {
      calls.push({ tool, payload })
      if (tool === 'parse_xpr')
        return {
          code: 0,
          stdout:
            '=== 工程信息（离线解析 .xpr）===\n  文件: ' +
            join(f.root, 'uart_led_demo.xpr') +
            '\nPart: xc7a35tcsg324-1\n顶层模块: uart_led_top\nXDC: clock.xdc',
          stderr: '',
        }
      return {
        code: 0,
        stdout: '=== XDC 静态检查: PASS ===\n检查 1 个文件，无问题。',
        stderr: '',
      }
    }
    const parsed = await runExpertTool(f.ctx, expertTools.parseXpr, {})
    expect(parsed.isError).toBeFalsy()
    expect(parsed.structuredContent).toMatchObject({
      kind: 'mcp',
      tool: 'parse_xpr',
      exitCode: 0,
      summary: '退出码 0 · 当前工程 XPR 离线解析完成（未启动 Vivado）',
    })
    expect(calls[0]).toEqual({
      tool: 'parse_xpr',
      payload: { file_path: join(f.root, 'uart_led_demo.xpr') },
    })
    expect(parsed.content[0].text).toContain('<当前工程 XPR>')
    expect(parsed.content[0].text).not.toContain(f.root)
    const lint = await runExpertTool(f.ctx, expertTools.xdcLint, {})
    expect(lint.isError).toBeFalsy()
    expect(lint.structuredContent).toMatchObject({
      kind: 'mcp',
      tool: 'xdc_lint',
      exitCode: 0,
      filesChecked: 1,
      summary: '退出码 0 · PASS · 1 个 XDC 静态检查通过',
    })
    expect(calls[1]).toEqual({
      tool: 'xdc_lint',
      payload: { xdc_paths: [join(f.root, 'clock.xdc')] },
    })
    expect(lint.content[0].text).toContain('未启动 Vivado')
    expect(lint.content[0].text).toContain('未修改文件')
    const invalid = await runExpertTool(f.ctx, expertTools.xdcLint, {
      path: 'C:\\Windows\\system.ini',
    } as any)
    expect(invalid.isError).toBe(true)
    const failedLint = await runExpertTool(
      {
        ...f.ctx,
        mcp: async () => ({
          code: 2,
          stdout: '',
          stderr: 'ERROR: 发现约束问题',
        }),
      },
      expertTools.xdcLint,
      {},
    )
    expect(failedLint.isError).toBe(true)
    expect(failedLint.structuredContent).toMatchObject({
      kind: 'mcp',
      exitCode: 2,
    })
    expect(failedLint.content[0].text).toContain('不能把此结果当成约束通过')
  } finally {
    await f.close()
  }
  const local = fixture(true)
  try {
    local.ctx.mcp = async () => {
      throw Error('local-only files must not reach MCP output')
    }
    const parsed = await runExpertTool(local.ctx, expertTools.parseXpr, {})
    expect(parsed.isError).toBe(true)
    expect(parsed.content[0].text).toContain('仅限本地')
    const lint = await runExpertTool(local.ctx, expertTools.xdcLint, {})
    expect(lint.isError).toBe(true)
    expect(lint.content[0].text).toContain('仅限本地')
  } finally {
    await local.close()
  }
})
