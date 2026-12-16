import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'
import { ledger } from '../../packages/runner/src/ledger.ts'

test.use({ channel: 'msedge' })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v110-reg-'))
  const root = join(dir, 'demo')
  const data = join(dir, 'data')
  const dbPath = join(dir, 'workbench.sqlite')
  mkdirSync(root)
  writeFileSync(
    join(root, 'demo.xpr'),
    '<Project><Option Name="Part" Val="test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="top"/><File Path="$PPRDIR/top.v"/></FileSet><FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet></Project>',
  )
  writeFileSync(join(root, 'top.v'), 'module top; endmodule\n')
  writeFileSync(
    join(root, 'clock.xdc'),
    'create_clock -period 8 [get_ports clk]\n',
  )
  return { dir, root, data, dbPath }
}

async function apiPost(
  request: APIRequestContext,
  url: string,
  csrf: string,
  path: string,
  body: unknown,
) {
  const r = await request.post(url + '/api/v1/' + path, {
    headers: {
      'X-FPE': 'local',
      'X-FPE-CSRF': csrf,
      'X-FPE-Action': 'user',
      'Idempotency-Key': randomUUID(),
      Origin: url,
    },
    data: body,
  })
  const text = await r.text()
  expect(r.ok(), `POST ${path} -> ${r.status()} ${text}`).toBe(true)
  return JSON.parse(text).data
}

async function addCandidate(page: Page, runId: string, label: string) {
  const panel = page.locator('.regression-panel')
  const select = panel.getByLabel('选择候选 Run', { exact: true })
  await expect(select.locator(`option[value="${runId}"]`)).toHaveCount(1)
  await select.selectOption(runId)
  await panel.getByLabel('候选标签（可选）', { exact: true }).fill(label)
  await panel.getByRole('button', { name: '加入对比', exact: true }).click()
  const card = panel.locator('li.regression-candidate', { hasText: label })
  await expect(card).toBeVisible({ timeout: 15000 })
  return card
}

test('v1.1.0: baseline freeze, candidates, evidence, matrix and local RAG', async ({
  page,
}, info) => {
  test.setTimeout(120000)
  const { dir, root, data, dbPath } = fixture()

  // A local-only AMD MCP stub on the fixed loopback endpoint (127.0.0.1:8080).
  // No request leaves the machine.
  const mcp = createServer(async (req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    for await (const block of req) raw += block
    if (!raw) {
      res.writeHead(202, { 'content-type': 'application/json' })
      res.end()
      return
    }
    const message = JSON.parse(raw)
    if (message.method === 'notifications/initialized') {
      res.writeHead(202, { 'content-type': 'application/json' })
      res.end()
      return
    }
    let result: any
    if (message.method === 'initialize')
      result = {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'v110-local-stub', version: '1' },
      }
    else if (message.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'vivado_doc_search',
            description: 'local test stub',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string' },
                limit: { type: 'integer' },
                alpha: { type: 'number' },
                version: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        ],
      }
    else if (message.method === 'tools/call') {
      const query = String(message.params?.arguments?.query ?? 'query')
      result = {
        content: [
          {
            type: 'text',
            text:
              'DOC #v110-1\nversion: 2023.1\nurl: https://docs.amd.com/r/2023.1-English/ug835-vivado-tcl-commands/' +
              encodeURIComponent(query) +
              '\n' +
              query +
              ' 本地模拟精确命中',
          },
        ],
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  mcp.listen(8080, '127.0.0.1')
  await once(mcp, 'listening')

  const api = app(dbPath, {
    dir: data,
    port: 0,
    projects: {},
    pickDirectory: async () => root,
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

    // Mount the temp project through the real UI.
    await page.getByRole('button', { name: '挂载工程', exact: true }).click()
    await page.getByLabel('工程根目录').fill(root)
    await page.getByRole('button', { name: '查找 XPR', exact: true }).click()
    await page.getByLabel(/允许逐次/).check()
    await page
      .getByRole('button', { name: '确认挂载工程', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    const bootstrap = (
      await (await page.request.get(url + '/api/v1/bootstrap')).json()
    ).data
    const project = bootstrap.projects.find(
      (p: any) => p.id !== 'prj13' && p.id !== 'prj6',
    )
    expect(project).toBeTruthy()
    const pid = encodeURIComponent(project.id)
    const csrf = await page.evaluate(async () => {
      const r = await fetch('/api/v1/access')
      return r.headers.get('X-FPE-CSRF') ?? ''
    })
    expect(csrf).toBeTruthy()

    // Four isolated diagnostic runs give us a baseline and three candidates.
    const specs = [
      ['基线任务', '基线任务'],
      ['退化候选', '退化候选'],
      ['修复候选', '修复候选'],
      ['条件不一致候选', '条件不一致候选'],
    ] as const
    const runs: Record<string, { taskId: string; runId: string }> = {}
    for (const [title, key] of specs) {
      const added = await apiPost(page.request, url, csrf, 'tasks', {
        projectId: project.id,
        title: `v110-${title}`,
        goal: '核对工程',
        recipe: 'diag',
      })
      const planResponse = await page.request.get(
        url + '/api/v1/tasks/' + added.id + '/plan',
      )
      expect(planResponse.ok()).toBe(true)
      const planned = (await planResponse.json()).data
      const started = await apiPost(
        page.request,
        url,
        csrf,
        'tasks/' + added.id + '/start',
        { digest: planned.digest },
      )
      runs[key] = { taskId: added.id, runId: started.id }
    }

    // Slide the DB slightly to preset regression outcomes:
    // baseline has an existing constraints failure; the degraded candidate adds
    // an identity failure; the restored candidate clears constraint failure;
    // the fourth candidate differs only in an unallowed fixed condition (board).
    const raw = new Database(dbPath)
    raw.pragma('busy_timeout=5000')
    try {
      const evalFor = (runId: string) => {
        const id = raw
          .prepare(
            'SELECT id FROM evaluations WHERE run_id=? ORDER BY rowid DESC LIMIT 1',
          )
          .pluck()
          .get(runId) as string | undefined
        expect(id).toBeTruthy()
        return id!
      }
      const patchFinding = (
        runId: string,
        key: string,
        verdict: string,
        reason: string,
      ) => {
        const evaluationId = evalFor(runId)
        const row = raw
          .prepare(
            'SELECT detail_json FROM findings WHERE evaluation_id=? AND key=?',
          )
          .get(evaluationId, key) as { detail_json: string } | undefined
        expect(row, `finding ${key} on ${runId}`).toBeTruthy()
        let detail: any = {}
        try {
          detail = JSON.parse(row!.detail_json)
        } catch {}
        const result = raw
          .prepare(
            'UPDATE findings SET verdict=?, reason_code=?, detail_json=? WHERE evaluation_id=? AND key=?',
          )
          .run(
            verdict,
            reason,
            JSON.stringify({ ...detail, verdict, reason }),
            evaluationId,
            key,
          )
        expect(result.changes).toBe(1)
      }
      patchFinding(
        runs['基线任务'].runId,
        'constraints',
        'fail',
        '基线中已有约束覆盖缺口',
      )
      patchFinding(
        runs['退化候选'].runId,
        'constraints',
        'fail',
        '退化候选仍保留约束覆盖缺口',
      )
      patchFinding(
        runs['退化候选'].runId,
        'identity',
        'fail',
        '预置退化：顶层识别失败',
      )
      const bindingRow = raw
        .prepare('SELECT binding_json FROM runs WHERE id=?')
        .get(runs['条件不一致候选'].runId) as { binding_json: string }
      const binding = JSON.parse(bindingRow.binding_json)
      binding.board = 'B · 仅仿真'
      raw
        .prepare('UPDATE runs SET binding_json=? WHERE id=?')
        .run(JSON.stringify(binding), runs['条件不一致候选'].runId)
    } finally {
      raw.close()
    }

    // Open the new right-side tab bar and its permanent Start page.
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await expect(
      page.getByRole('tab', { name: '开始', exact: true }),
    ).toBeVisible()
    const startItems = page.locator('aside.right-side .start-item')
    await expect(startItems).toHaveCount(7)
    await expect(
      page.locator('aside.right-side .start-item[aria-label="回归"]'),
    ).toHaveCount(1)
    await page
      .locator('aside.right-side .start-item[aria-label="回归"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '回归', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    const panel = page.locator('.regression-panel')
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('heading', { name: '回归列表' })).toBeVisible()

    // Create a regression from the frozen baseline run.
    await panel.getByRole('button', { name: '新建回归', exact: true }).click()
    const baselineSelect = panel.getByLabel('基线 Run', { exact: true })
    await expect(
      baselineSelect.locator(`option[value="${runs['基线任务'].runId}"]`),
    ).toHaveCount(1)
    await baselineSelect.selectOption(runs['基线任务'].runId)
    await expect(panel.getByLabel('回归标题', { exact: true })).toHaveValue(
      /基线任务/,
    )
    await panel.getByLabel('回归标题', { exact: true }).fill('基线任务 回归')
    await panel.getByRole('button', { name: '创建回归', exact: true }).click()
    await expect(
      panel.getByLabel('选择候选 Run', { exact: true }),
    ).toBeVisible()
    await expect(panel).toContainText('基线任务 回归')

    // Add the degraded candidate: one new failure and one existing failure.
    const degraded = await addCandidate(
      page,
      runs['退化候选'].runId,
      '退化候选',
    )
    await expect(degraded).toHaveAttribute(
      'data-comparison-status',
      'comparable',
    )
    await expect(degraded).toContainText('outcome：新增失败')
    await expect(
      degraded
        .locator('.regression-count')
        .filter({ hasText: '新增失败' })
        .locator('dd'),
    ).toHaveText('1')
    await expect(
      degraded
        .locator('.regression-count')
        .filter({ hasText: '已有失败' })
        .locator('dd'),
    ).toHaveText('1')
    const identityCheck = degraded
      .locator('li.regression-check', {
        hasText: 'identity',
      })
      .first()
    await expect(identityCheck).toContainText('新增失败')
    await identityCheck.locator('summary').click()
    await identityCheck.getByRole('button', { name: /查看候选报告/ }).click()
    await expect(
      identityCheck.locator('pre.regression-artifact-text'),
    ).toContainText('preview', { timeout: 10000 })

    // A restored candidate is clearly separated from the degradation.
    const restored = await addCandidate(
      page,
      runs['修复候选'].runId,
      '修复候选',
    )
    await expect(restored).toHaveAttribute(
      'data-comparison-status',
      'comparable',
    )
    await expect(restored).toContainText('outcome：恢复')
    await expect(
      restored
        .locator('.regression-count')
        .filter({ hasText: '恢复' })
        .locator('dd'),
    ).toHaveText('1')

    // An unallowed fixed-condition difference is incomparable, with reasons.
    const mismatch = await addCandidate(
      page,
      runs['条件不一致候选'].runId,
      '条件不一致',
    )
    await expect(mismatch).toHaveAttribute(
      'data-comparison-status',
      'incomparable',
    )
    await expect(mismatch).toContainText('不可比')
    await expect(mismatch).not.toContainText('outcome：新增失败')
    const reasons = mismatch.locator('.regression-reasons')
    await expect(reasons).toContainText('板卡条件')
    await expect(reasons).toContainText('B · 仅仿真')
    await page.locator('.regression-scroll').evaluate((el) => {
      el.scrollTop = 0
    })
    await page.screenshot({
      path: info.outputPath('v110-regression-detail-dark.png'),
    })

    // Build and save a 3×2 comparison matrix with one deliberately missing cell.
    const matrixForm = panel.locator('form.regression-matrix-form')
    await matrixForm.scrollIntoViewIfNeeded()
    await matrixForm.getByLabel('行轴名称', { exact: true }).fill('版本')
    await matrixForm.getByLabel('列轴名称', { exact: true }).fill('观测')
    await matrixForm
      .getByLabel('行值（每行一个）', { exact: true })
      .fill('基线\n退化\n修复')
    await matrixForm
      .getByLabel('列值（每行一个）', { exact: true })
      .fill('静态\n实测')
    await matrixForm
      .getByRole('button', { name: '生成矩阵', exact: true })
      .click()
    const draft = panel.locator('.regression-matrix-draft')
    await expect(draft).toContainText('矩阵草稿：版本 × 观测')
    const editor = draft.locator('.regression-matrix-editor')
    await editor
      .getByLabel('「基线」×「静态」的 Run', { exact: true })
      .selectOption(runs['基线任务'].runId)
    await editor
      .getByLabel('「基线」×「静态」备注（可选）', { exact: true })
      .fill('基线冻结观测')
    await editor
      .getByLabel('「退化」×「静态」的 Run', { exact: true })
      .selectOption(runs['退化候选'].runId)
    await editor
      .getByLabel('「退化」×「实测」的 Run', { exact: true })
      .selectOption(runs['修复候选'].runId)
    await editor
      .getByLabel('「修复」×「静态」的 Run', { exact: true })
      .selectOption(runs['修复候选'].runId)
    await editor
      .getByLabel('「修复」×「实测」的 Run', { exact: true })
      .selectOption(runs['条件不一致候选'].runId)
    // 「基线」×「实测」 stays as 缺格.
    await draft.getByRole('button', { name: '保存矩阵', exact: true }).click()
    const matrixRegion = panel.getByRole('region', {
      name: '对照矩阵 版本 × 观测（可横向滚动）',
    })
    await expect(matrixRegion).toBeVisible({ timeout: 15000 })
    await expect(matrixRegion.locator('td.regression-matrix-td')).toHaveCount(6)
    await expect(
      matrixRegion.locator('.regression-matrix-td--missing'),
    ).toHaveCount(1)
    await expect(matrixRegion).toContainText('缺格')
    await expect(matrixRegion).toContainText('备注：基线冻结观测')
    const matrixNotes = panel.locator('.regression-matrix-notes')
    await expect(matrixNotes).toContainText('缺格（missing）')
    await expect(matrixNotes).toContainText('基线 × 实测')
    await expect(matrixNotes.locator('.regression-cannot-list')).toContainText(
      '不能比较「基线」下「静态」与「实测」的差异：缺少「基线 × 实测」观测',
    )
    await matrixRegion.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: info.outputPath('v110-regression-matrix-dark.png'),
    })

    // Return to the list; the saved regression survives and RAG evaluates the
    // local loopback stub endpoint (no external network).
    await panel.getByRole('button', { name: '返回列表', exact: true }).click()
    await expect(panel.getByRole('heading', { name: '回归列表' })).toBeVisible()
    await expect(panel.locator('.regression-list')).toContainText(
      '基线任务 回归',
    )
    await expect(panel.locator('.regression-list')).toContainText('候选 3 个')
    const ragResult = panel.locator('.regression-rag-result')
    await expect(ragResult).toHaveCount(0)
    await panel
      .getByRole('button', { name: '运行本地 AMD RAG 评测', exact: true })
      .click()
    await expect(ragResult).toContainText('最新评测结果', { timeout: 20000 })
    await expect(ragResult).toContainText('数据集 amd-local-rag-v1')
    await expect(ragResult).toContainText('resources')
    await expect(
      panel.getByRole('region', {
        name: '本地 AMD RAG 逐项结果（可横向滚动）',
      }),
    ).toBeVisible()
    await expect(panel.locator('.regression-rag-table tbody tr')).toHaveCount(
      10,
    )
    await expect(
      panel.locator('.regression-rag-table tr[data-case-state="hit"]'),
    ).toHaveCount(10)
    await page.screenshot({
      path: info.outputPath('v110-regression-rag-dark.png'),
    })

    // A task's "view job" entry must focus that exact job, including when the
    // jobs tab already exists with a different selection. Seed the two real
    // diag jobs into the local queue as cancelled arb3 entries for the check.
    const db = new Database(dbPath)
    db.pragma('busy_timeout=5000')
    const jobFor = (runId: string) =>
      db.prepare('SELECT id FROM jobs WHERE run_id=?').pluck().get(runId) as
        string | undefined
    const baselineJob = jobFor(runs['基线任务'].runId)
    const degradedJob = jobFor(runs['退化候选'].runId)
    expect(baselineJob).toMatch(/^[a-f0-9]{16}$/)
    expect(degradedJob).toMatch(/^[a-f0-9]{16}$/)
    const q = ledger(data)
    for (const id of [baselineJob!, degradedJob!]) {
      q.submit(id, 'arb3')
      q.cancel(id)
    }
    q.db.close()
    const firstJob = (
      (await (await page.request.get(url + '/api/v1/runner')).json())
        .data as any[]
    )[0]?.id
    expect([baselineJob, degradedJob]).toContain(firstJob)
    const targetKey = firstJob === baselineJob ? '退化候选' : '基线任务'
    const targetJob = firstJob === baselineJob ? degradedJob : baselineJob
    db.prepare("UPDATE jobs SET kind='arb3' WHERE id IN (?,?)").run(
      baselineJob,
      degradedJob,
    )
    db.close()

    await page.getByRole('tab', { name: '开始', exact: true }).click()
    await page
      .locator('aside.right-side .start-item[aria-label="作业"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '作业', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(
      page.locator('.op-item.active').filter({ hasText: firstJob }),
    ).toHaveCount(1, { timeout: 10000 })

    await page.getByRole('tab', { name: '开始', exact: true }).click()
    await page
      .locator('aside.right-side .start-item[aria-label="任务"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '任务', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    const taskButton = page
      .locator('.op-item')
      .filter({ hasText: 'v110-' + targetKey })
    await expect(taskButton).toBeVisible({ timeout: 10000 })
    await taskButton.click()
    const openLogButton = page.getByRole('button', {
      name: '查看作业',
      exact: true,
    })
    await expect(openLogButton).toBeVisible({ timeout: 10000 })
    await openLogButton.click()
    await expect(
      page.getByRole('tab', { name: '作业', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(
      page.locator('.op-item.active').filter({ hasText: targetJob }),
    ).toHaveCount(1)
    await page.screenshot({
      path: info.outputPath('v110-job-focus-dark.png'),
    })
  } finally {
    await page.close()
    await api.close()
    mcp.close()
    mcp.closeAllConnections?.()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
