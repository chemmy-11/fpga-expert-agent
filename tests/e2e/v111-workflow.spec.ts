import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'
import { openDatabase } from '../../packages/db/src/index.ts'
import { seed } from '../../apps/server/src/mock.ts'
import { workspace } from '../../apps/server/src/workspace.ts'
import { knowledge } from '../../apps/server/src/kb.ts'

test.use({ channel: 'msedge' })

test('v1.1.1: one review turn calls Skill, KB, AMD RAG and Vivado MCP tools with per-call approval and visible traces', async ({
  page,
}, info) => {
  test.setTimeout(150000)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v111-flow-'))
  const root = join(dir, 'uart-led-demo')
  const data = join(dir, 'data')
  const dbPath = join(dir, 'workbench.sqlite')
  mkdirSync(root, { recursive: true })
  mkdirSync(data, { recursive: true })
  writeFileSync(
    join(root, 'uart_led_demo.xpr'),
    [
      '<Project Version="7" Minor="63" Path="uart_led_demo.xpr">',
      '<Configuration><Option Name="Part" Val="xc7a35tcsg324-1"/></Configuration>',
      '<FileSets>',
      '<FileSet Name="sources_1" Type="DesignSrcs"><Config><Option Name="TopModule" Val="uart_led_top"/></Config><File Path="$PPRDIR/top.v"/></FileSet>',
      '<FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet>',
      '</FileSets></Project>',
    ].join('\n'),
  )
  writeFileSync(join(root, 'top.v'), 'module uart_led_top; endmodule\n')
  writeFileSync(
    join(root, 'clock.xdc'),
    'create_clock -period 10.000 -name sys_clk [get_ports clk]\n',
  )
  const seedDb = openDatabase(dbPath)
  seed(seedDb)
  const seedWs = workspace(seedDb, { dir: data, projects: {} })
  const projectId = seedWs.create({
    name: 'uart-led-demo',
    root,
    xpr: 'uart_led_demo.xpr',
    encoding: 'utf-8',
    editable: false,
    localOnly: false,
  })
  await knowledge(seedDb, data).ingest({
    name: 'timing-review-notes.md',
    scope: 'project',
    projectId,
    content: Buffer.from(
      '# 时序复核规范\nreport_timing_summary 需先核对 WNS、TNS 与输入延迟；主时钟由 clock.xdc 声明。\n',
    ).toString('base64'),
    localOnly: false,
  })
  seedDb.close()

  const steps = [
    {
      name: 'mcp__expert_kb__skill_read',
      args: { name: 'fpga-review-playbook' },
    },
    {
      name: 'mcp__expert_kb__kb_search',
      args: { query: 'report_timing_summary' },
    },
    {
      name: 'mcp__expert_kb__amd_doc_search',
      args: { term: 'report_timing_summary' },
    },
    { name: 'mcp__expert_vivado__parse_xpr', args: {} },
    { name: 'mcp__expert_vivado__xdc_lint', args: {} },
  ]
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-flow',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    send({ role: 'assistant' })
    const completed = (body.messages ?? []).filter(
      (message: any) => message.role === 'tool',
    ).length
    if (completed < steps.length) {
      const step = steps[completed]
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_flow_' + (completed + 1),
            type: 'function',
            function: {
              name: step.name,
              arguments: JSON.stringify(step.args),
            },
          },
        ],
      })
      send({}, 'tool_calls')
    } else {
      send({
        content:
          '结论：只读复核链路已完成，约束静态检查通过；尚未运行 Vivado 综合实现。\n依据：专属技能行动手册、团队时序复核规范、AMD RAG report_timing_summary 卡片与 Vivado MCP 输出。\n下一步：人工核对异步复位例外并运行 report_timing_summary。',
      })
      send({}, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const ragCalls: string[] = []
  const mcpCalls: any[] = []
  const api = app(dbPath, {
    dir: data,
    port: 0,
    projects: {},
    route: {
      key: 'fake',
      model: 'tool-flow',
      endpoint: 'http://127.0.0.1:' + (provider.address() as any).port + '/v1',
    },
    toolDeps: {
      rag: async (input) => {
        ragCalls.push(input.term)
        return {
          cards: [
            {
              versions: '2023.1',
              exact: true,
              link: 'https://docs.amd.com/r/2023.1-English/ug906',
              text: 'DOC #UG906\nTitle: report_timing_summary\nUse Report Timing Summary to inspect WNS, TNS, WHS, THS.',
            },
          ],
          warnings: [],
        }
      },
      mcp: async (tool, payload) => {
        mcpCalls.push({ tool, payload })
        if (tool === 'parse_xpr')
          return {
            code: 0,
            stdout:
              '=== 工程信息（离线解析 .xpr）===\nPart: xc7a35tcsg324-1\n顶层模块: uart_led_top\nXDC: clock.xdc',
            stderr: '',
          }
        return {
          code: 0,
          stdout: '=== XDC 静态检查: PASS ===\n检查了 1 个文件,无问题。',
          stderr: '',
        }
      },
    },
  })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')
    await page
      .getByRole('button', { name: 'uart-led-demo', exact: true })
      .click()
    await page
      .locator('main textarea[placeholder="询问当前工程…"]')
      .fill('请对这个 UART 工程做一次只读复核，并给出下一步时序检查清单。')
    await page.getByRole('button', { name: '发送', exact: true }).click()

    for (let index = 0; index < steps.length; index++) {
      const allow = page.getByRole('button', { name: '允许一次', exact: true })
      await expect(allow).toBeVisible({ timeout: 30000 })
      await allow.click()
      await page.waitForTimeout(500)
    }
    await expect(page.locator('.assistant').last()).toContainText(
      '只读复核链路已完成',
      { timeout: 30000 },
    )
    await expect(
      page.getByRole('button', { name: '允许一次', exact: true }),
    ).toHaveCount(0)
    const traces = page.locator('.assistant .tool-trace[data-status="done"]')
    await expect(traces).toHaveCount(5, { timeout: 15000 })
    expect(
      await page
        .locator('.assistant .tool-trace')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('data-tool')),
        ),
    ).toEqual(steps.map((step) => step.name))
    await expect(
      page.locator(
        '.assistant .tool-trace[data-tool="mcp__expert_kb__skill_read"]',
      ),
    ).toContainText('本机专属行动手册')
    await expect(
      page.locator(
        '.assistant .tool-trace[data-tool="mcp__expert_kb__kb_search"]',
      ),
    ).toContainText('timing-review-notes.md')
    await expect(
      page.locator(
        '.assistant .tool-trace[data-tool="mcp__expert_kb__amd_doc_search"]',
      ),
    ).toContainText('2023.1 精确匹配')
    await expect(
      page.locator(
        '.assistant .tool-trace[data-tool="mcp__expert_vivado__xdc_lint"]',
      ),
    ).toContainText('PASS')
    expect(ragCalls).toEqual(['report_timing_summary'])
    expect(mcpCalls.map((call) => call.tool)).toEqual(['parse_xpr', 'xdc_lint'])
    await page.screenshot({ path: info.outputPath('v111-tool-workflow.png') })
  } finally {
    provider.close()
    provider.closeAllConnections?.()
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
