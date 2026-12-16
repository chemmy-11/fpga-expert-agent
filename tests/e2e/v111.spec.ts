import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'

test.use({ channel: 'msedge' })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v111-'))
  const data = join(dir, 'data')
  const dbPath = join(dir, 'workbench.sqlite')
  mkdirSync(data, { recursive: true })
  return { dir, data, dbPath }
}

const ragStatusStopped = {
  port: 8080,
  endpoint: 'http://127.0.0.1:8080/mcp/doc-search',
  listening: false,
  state: 'stopped',
  message: '本地 RAG 未启动，可点击快捷启动',
  docker: { engineReady: true },
  pkg: { installed: true, home: 'D:\\expert-agent\\rag\\qwen3-embedding-0.6b' },
}
const ragStatusReady = {
  ...ragStatusStopped,
  listening: true,
  state: 'ready',
  message: '本地 RAG 已就绪',
}

function ragFixture(id: string, hits: number) {
  const terms = [
    'report_timing_summary',
    'report_cdc',
    'report_drc',
    'create_clock',
    'set_input_delay',
    'UG903',
    'UG906',
    'UG949',
    'report_clocks',
    'check_timing',
  ]
  const cases = terms.map((term, index) => ({
    term,
    latencyMs: 120 + index * 30,
    cards: 6,
    exactCards: index < hits ? 3 : 0,
    hit: index < hits,
    expected: term,
    warnings: [],
  }))
  return {
    id,
    createdAt: '2026-12-16T12:00:00.000Z',
    dataset: 'amd-local-rag-v1',
    cases,
    summary: {
      total: 10,
      hits,
      unavailable: 0,
      recall: hits / 10,
      recallDefinition:
        'recall = hits / (total - unavailable); null when (total - unavailable) = 0',
      avgLatencyMs: 1450.5,
      maxLatencyMs: 3210,
      p95LatencyMs: 3210,
      warnings: [],
    },
    resources: {
      rssBefore: 216420352,
      rssAfter: 45883392,
      rssDelta: -170536960,
      heapUsed: 19132488,
      note: '当前工作台 Node 进程内存采样，不代表独立 AMD 部署进程。',
    },
  }
}

test('v1.1.1: RAG panel lives in AMD docs with quick start and single-line summary', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const { dir, data, dbPath } = fixture()
  const api = app(dbPath, {
    dir: data,
    port: 0,
    projects: {},
    route: {
      key: 'fake',
      model: 'test',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  })
  try {
    let started = false
    let startCalls = 0
    let evaluation = ragFixture('rag-v111-fixture', 6)
    const evaluations = [evaluation]
    await page.route('**/api/v1/rag/service/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: started ? ragStatusReady : ragStatusStopped,
        }),
      })
    })
    await page.route('**/api/v1/rag/service/start', async (route) => {
      expect(route.request().method()).toBe('POST')
      startCalls++
      started = true
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            ok: true,
            status: ragStatusReady,
            log: [
              'Loaded Qwen3-Embedding-0.6B',
              'MCP healthy at 127.0.0.1:8080',
            ],
            message: '本地 RAG 已就绪',
          },
        }),
      })
    })
    await page.route('**/api/v1/rag-evals', async (route) => {
      if (route.request().method() === 'POST') {
        evaluation = ragFixture('rag-v111-next', 7)
        evaluations.unshift(evaluation)
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: evaluation }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: evaluations }),
      })
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await page
      .locator('aside.right-side .start-item[aria-label="AMD 文档"]')
      .click()
    await expect(
      page.getByRole('tab', { name: 'AMD 文档', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')

    const rag = page.locator('.rag-panel')
    await expect(rag).toBeVisible()
    await expect(
      rag.getByRole('heading', { name: '本地 AMD RAG 评测', exact: true }),
    ).toBeVisible()
    await expect(rag.locator('.rag-status')).toContainText('本地服务：未启动')
    const quickStart = rag.getByRole('button', {
      name: '快捷启动本地 RAG',
      exact: true,
    })
    await expect(quickStart).toBeEnabled()
    await quickStart.click()
    await expect(rag.locator('.rag-status')).toContainText('本地服务：已就绪', {
      timeout: 10000,
    })
    await expect(rag).toContainText('本地 RAG 已就绪')
    expect(startCalls).toBe(1)

    // The old evaluation list is already visible; running it prepends a new one.
    const latest = rag.locator('.rag-result[data-rag-record="latest"]')
    await expect(latest).toContainText('最新评测结果')
    await expect(latest).toContainText('数据集 amd-local-rag-v1')
    await rag
      .getByRole('button', { name: '运行本地 AMD RAG 评测', exact: true })
      .click()
    await expect(latest).toContainText('rag-v111-next')
    await expect(rag.locator('.rag-result')).toHaveCount(1)
    await expect(rag.locator('details.rag-history')).toHaveCount(1)

    // Summary cards are single inline rows: label + value, no raw field code
    // and no second-line English key.
    const stats = latest.locator('.rag-stats .rag-stat')
    await expect(stats).toHaveCount(7)
    await expect(latest.locator('.rag-stats code')).toHaveCount(0)
    expect(
      (await latest.locator('.rag-stats dt').allTextContents()).map((text) =>
        text.trim(),
      ),
    ).toEqual([
      '总数',
      '命中',
      '不可用',
      '召回率',
      '平均延迟',
      '最大延迟',
      'P95 延迟',
    ])
    const layout = await stats.evaluateAll((elements) =>
      elements.map((element) => {
        const dt = element.querySelector('dt')!
        const dd = element.querySelector('dd')!
        const a = dt.getBoundingClientRect()
        const b = dd.getBoundingClientRect()
        return {
          children: element.children.length,
          sameRow: Math.abs(a.top - b.top) < 3,
          noCode: element.querySelectorAll('code,small').length === 0,
        }
      }),
    )
    for (const item of layout)
      expect(item).toEqual({
        children: 2,
        sameRow: true,
        noCode: true,
      })
    await expect(
      latest.locator('.rag-table tbody tr[data-case-state="hit"]'),
    ).toHaveCount(7)
    await rag.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('v111-amd-rag-dark.png') })

    // RAG is no longer duplicated in the regression page.
    await page.getByRole('tab', { name: '开始', exact: true }).click()
    await page
      .locator('aside.right-side .start-item[aria-label="回归"]')
      .click()
    await expect(
      page.getByRole('heading', { name: '回归列表', exact: true }),
    ).toBeVisible()
    await expect(
      page.locator('.regression-panel').getByRole('heading', {
        name: '本地 AMD RAG 评测',
        exact: true,
      }),
    ).toHaveCount(0)
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('v1.1.1: sidebar terminal runs daily commands and shows MCP Vivado output', async ({
  page,
}, info) => {
  test.setTimeout(120000)
  const { dir, data, dbPath } = fixture()
  const api = app(dbPath, {
    dir: data,
    port: 0,
    projects: {},
    route: {
      key: 'fake',
      model: 'test',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    const startItems = page.locator('aside.right-side .start-item')
    await expect(startItems).toHaveCount(8)
    await page
      .locator('aside.right-side .start-item[aria-label="终端"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '终端', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    const panel = page.locator('.terminal-panel')
    await expect(panel).toBeVisible()
    await expect(
      panel.getByRole('tab', { name: '日常命令', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')

    const shellInput = panel.getByLabel('日常命令输入', { exact: true })
    await expect(shellInput).toBeEnabled({ timeout: 15000 })
    await shellInput.fill('Write-Output "v111-shell-ok"')
    await panel.getByRole('button', { name: '发送', exact: true }).click()
    const shellLog = panel.getByRole('log', {
      name: '日常终端输出',
      exact: true,
    })
    await expect(
      shellLog
        .locator('.terminal-event[data-type="output"]')
        .filter({ hasText: 'v111-shell-ok' }),
    ).toHaveCount(1, { timeout: 15000 })
    expect(await shellInput.inputValue()).toBe('')
    await page.screenshot({
      path: info.outputPath('v111-terminal-shell-dark.png'),
    })

    await panel.getByRole('tab', { name: 'MCP Vivado', exact: true }).click()
    const mcpLog = panel.getByRole('log', {
      name: 'MCP Vivado 输出',
      exact: true,
    })
    await expect(mcpLog).toContainText('parse_xpr', { timeout: 30000 })
    const mcpInput = panel.getByLabel('MCP Vivado 参数输入', {
      exact: true,
    })
    await expect(mcpInput).toBeEnabled({ timeout: 30000 })
    await mcpInput.fill('list')
    await panel.getByRole('button', { name: '发送', exact: true }).click()
    await expect(
      mcpLog.locator('.terminal-event[data-type="input"]'),
    ).toHaveCount(2, { timeout: 30000 })
    await expect(
      mcpLog.locator('.terminal-event[data-type="exit"]'),
    ).toHaveCount(2, { timeout: 30000 })
    await expect(mcpInput).toBeEnabled()
    await expect(mcpLog).toContainText('get_timing_report')
    await expect(
      panel.getByRole('button', { name: '快速列出工具', exact: true }),
    ).toBeVisible()
    await page.screenshot({
      path: info.outputPath('v111-terminal-mcp-dark.png'),
    })

    // Collapsing the whole terminal tab releases the sidebar but not the
    // sessions; switching away and back preserves both outputs.
    await page.getByRole('tab', { name: '开始', exact: true }).click()
    await page
      .locator('aside.right-side .start-item[aria-label="任务"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '任务', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('tab', { name: '终端', exact: true }).click()
    await expect(mcpLog).toBeVisible()
    await expect(mcpLog).toContainText('parse_xpr')
    await panel.getByRole('tab', { name: '日常命令', exact: true }).click()
    await expect(shellLog).toBeVisible()
    await expect(
      shellLog
        .locator('.terminal-event[data-type="output"]')
        .filter({ hasText: 'v111-shell-ok' }),
    ).toHaveCount(1)
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('v1.1.1: composer picks DeepSeek models and thinking depth, wiring them to the provider', async ({
  page,
}, info) => {
  test.setTimeout(150000)
  const { dir, data, dbPath } = fixture()
  const seen: any[] = []
  const authorizations: string[] = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    seen.push(body)
    authorizations.push(String(req.headers.authorization ?? ''))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-v111-model',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    send({ role: 'assistant' })
    send({
      content:
        '真实回路答复：' +
        body.model +
        ' / ' +
        (body.reasoning_effort ?? body.thinking?.type),
    })
    send({}, 'stop')
    res.end('data: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const endpoint =
    'http://127.0.0.1:' + (provider.address() as any).port + '/v1'
  const api = app(dbPath, {
    dir: data,
    port: 0,
    projects: {},
    route: { key: '', model: 'deepseek-flash', endpoint },
    builtinModels: ['deepseek-flash', 'deepseek-v4-pro'],
  })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')
    // Built-in DeepSeek key can be saved from Settings without exposing it.
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const settingsDialog = page.getByRole('dialog')
    await settingsDialog
      .getByRole('button', { name: '模型供应商', exact: true })
      .click()
    await expect(
      settingsDialog.getByText('DeepSeek 官方', { exact: true }).first(),
    ).toBeVisible()
    await settingsDialog
      .getByRole('button', { name: '设置密钥', exact: true })
      .click()
    await settingsDialog
      .getByLabel('API Key', { exact: true })
      .fill('key-from-settings-ui')
    await settingsDialog
      .getByRole('button', { name: '保存密钥', exact: true })
      .click()
    await expect(
      settingsDialog.getByText('已保存内置模型密钥', { exact: true }),
    ).toBeVisible()
    await expect(
      settingsDialog.getByRole('button', { name: '更新密钥', exact: true }),
    ).toBeVisible()
    await expect(page.getByText('key-from-settings-ui')).toHaveCount(0)
    await settingsDialog
      .getByRole('button', { name: '关闭设置', exact: true })
      .click()
    await expect(settingsDialog).toHaveCount(0)
    const modelSelect = page.getByLabel('选择模型', { exact: true })
    const depthSelect = page.getByLabel('思考深度', { exact: true })
    await expect(modelSelect).toBeEnabled({ timeout: 15000 })
    await expect(modelSelect.locator('option')).toHaveCount(2)
    await expect(modelSelect.locator('option:checked')).toHaveText(
      'DeepSeek 官方 · deepseek-flash',
    )
    await expect(depthSelect).toBeEnabled()
    await expect(depthSelect).toHaveValue('high')
    await expect(depthSelect.locator('option')).toHaveText([
      '关闭思考',
      '低',
      '高',
      '最高',
    ])

    // First turn of a brand-new session: switch model + depth before sending.
    await modelSelect.selectOption('builtin::deepseek-v4-pro')
    await depthSelect.selectOption('max')
    await page
      .locator('main textarea[placeholder="询问当前工程…"]')
      .fill('请用最高思考深度分析')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.locator('.assistant').last()).toContainText(
      '真实回路答复：deepseek-v4-pro / max',
      { timeout: 30000 },
    )
    await expect(
      page.getByRole('button', { name: '停止回答', exact: true }),
    ).toHaveCount(0, { timeout: 15000 })
    expect(seen).toHaveLength(1)
    expect(authorizations[0]).toBe('Bearer key-from-settings-ui')
    expect(seen[0]).toMatchObject({
      model: 'deepseek-v4-pro',
      thinking: { type: 'enabled' },
      reasoning_effort: 'max',
    })
    await page.screenshot({ path: info.outputPath('v111-model-depth.png') })

    // Same session, different model + thinking off: switches on a new branch.
    await expect(modelSelect).toBeEnabled()
    await expect(modelSelect.locator('option:checked')).toHaveText(
      'DeepSeek 官方 · deepseek-v4-pro',
    )
    await expect(depthSelect).toHaveValue('max')
    await modelSelect.selectOption('builtin::deepseek-flash')
    await depthSelect.selectOption('off')
    await page
      .locator('main textarea[placeholder="询问当前工程…"]')
      .fill('关闭思考再回答一次')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.locator('.assistant').last()).toContainText(
      '真实回路答复：deepseek-flash / disabled',
      { timeout: 30000 },
    )
    await expect(
      page.getByRole('button', { name: '停止回答', exact: true }),
    ).toHaveCount(0, { timeout: 15000 })
    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
    })
    expect(seen[1].reasoning_effort).toBeUndefined()

    // A brand-new session resets the card to the configured active provider.
    await page
      .getByRole('button', { name: '新会话', exact: true })
      .first()
      .click()
    await expect(modelSelect).toBeEnabled({ timeout: 15000 })
    await expect(modelSelect.locator('option:checked')).toHaveText(
      'DeepSeek 官方 · deepseek-flash',
    )
    await expect(depthSelect).toHaveValue('high')
  } finally {
    provider.close()
    provider.closeAllConnections?.()
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('v1.1.1: terminal screen follows the dark neutral and light blue theme', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const { dir, data, dbPath } = fixture()
  const api = app(dbPath, {
    dir: data,
    port: 0,
    projects: {},
    route: {
      key: 'fake',
      model: 'test',
      endpoint: 'http://127.0.0.1:1/v1',
    },
  })
  const openTerminal = async () => {
    const expand = page.getByRole('button', {
      name: '展开工作台',
      exact: true,
    })
    if (await expand.isVisible()) await expand.click()
    await page
      .locator('aside.right-side .start-item[aria-label="终端"]')
      .click()
    await expect(page.getByLabel('日常命令输入', { exact: true })).toBeEnabled({
      timeout: 15000,
    })
  }
  const screenColors = () =>
    page
      .locator('.terminal-pane[data-kind="shell"] .terminal-screen')
      .evaluate((el) => {
        const style = getComputedStyle(el)
        const parse = (value: string) =>
          (value.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number)
        return {
          bg: parse(style.backgroundColor),
          fg: parse(style.color),
          scheme: style.colorScheme,
        }
      })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')
    await openTerminal()
    const dark = await screenColors()
    expect(Math.max(...dark.bg)).toBeLessThanOrEqual(20)
    expect(Math.min(...dark.fg)).toBeGreaterThan(200)
    expect(dark.scheme).toContain('dark')
    await page.screenshot({ path: info.outputPath('v111-terminal-dark.png') })

    await page.evaluate(() => localStorage.setItem('fpe.theme', 'light'))
    await page.reload()
    await openTerminal()
    const light = await screenColors()
    expect(light.bg[2]).toBeGreaterThan(light.bg[0])
    expect(light.bg[2]).toBeGreaterThan(245)
    expect(light.bg[0]).toBeGreaterThan(225)
    expect(Math.max(...light.fg)).toBeLessThan(100)
    expect(light.scheme).toContain('light')
    await page.screenshot({ path: info.outputPath('v111-terminal-light.png') })
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
