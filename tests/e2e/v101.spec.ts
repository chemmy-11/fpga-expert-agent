import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'

test.use({ channel: 'msedge' })

test('v1.0.1: native folder picker, resizable sidebar and custom provider', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v101-'))
  const root = join(dir, 'demo')
  const data = join(dir, 'data')
  mkdirSync(root)
  writeFileSync(
    join(root, 'demo.xpr'),
    '<Project><Option Name="Part" Val="test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="top"/><File Path="$PPRDIR/top.v"/></FileSet><FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet></Project>',
  )
  writeFileSync(join(root, 'top.v'), 'module top; endmodule\n')
  writeFileSync(
    join(root, 'clock.xdc'),
    'create_clock -period 8 [get_ports clk]',
  )

  let providerBody = ''
  const provider = createServer(async (req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    for await (const block of req) raw += block
    providerBody = raw
    const body = JSON.parse(raw)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of [
      [{ role: 'assistant' }, null],
      [{ content: '自定义模型回复 OK' }, null],
      [{}, 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-v101',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    res.end('data: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const providerPort = (provider.address() as any).port

  const api = app(':memory:', {
    dir: data,
    port: 0,
    projects: {},
    pickDirectory: async () => root,
    route: {
      key: 'fake',
      model: 'test',
      endpoint: 'http://127.0.0.1:' + providerPort + '/v1',
    },
  })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')
    await page.getByRole('button', { name: '挂载工程', exact: true }).click()
    await page.getByRole('button', { name: '选择目录', exact: true }).click()
    await expect(page.getByLabel('工程根目录')).toHaveValue(root)
    await expect(
      page.getByRole('button', { name: '确认挂载工程', exact: true }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: '确认挂载工程', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('main header')).toContainText('demo.xpr')

    // Dock: expand, drag-resize, collapse, re-expand and verify the width kept.
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    const sidebar = page.locator('aside.right-side')
    await sidebar.waitFor()
    await page.waitForTimeout(350)
    const startWidth = (await sidebar.boundingBox())!.width
    expect(startWidth).toBeGreaterThanOrEqual(320)
    const grip = page.getByRole('separator', { name: '调整右侧栏宽度' })
    const gripBox = (await grip.boundingBox())!
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + 200)
    await page.mouse.down()
    await page.waitForTimeout(60)
    await page.mouse.move(gripBox.x + gripBox.width / 2 - 64, gripBox.y + 200, {
      steps: 6,
    })
    await page.mouse.up()
    await expect
      .poll(async () => (await sidebar.boundingBox())!.width)
      .toBeGreaterThan(startWidth + 40)
    const resizedWidth = (await sidebar.boundingBox())!.width
    await expect(
      page.locator('aside.right-side [role="tab"][aria-selected="true"]'),
    ).toHaveText('开始')
    await expect(
      page.locator('aside.right-side .start-item[aria-label="任务"]'),
    ).toBeVisible()
    await page.screenshot({ path: info.outputPath('workbench-dock.png') })

    await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
    await expect(sidebar).toBeHidden()
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await sidebar.waitFor()
    expect(
      Math.abs((await sidebar.boundingBox())!.width - resizedWidth),
    ).toBeLessThanOrEqual(2)
    await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
    await expect(sidebar).toBeHidden()

    // Settings: add a local OpenAI-compatible provider, save and see it active.
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('dialog').waitFor()
    const settingsNav = page.getByRole('navigation', { name: '设置分类' })
    await settingsNav
      .getByRole('button', { name: '模型供应商', exact: true })
      .click()
    await expect(
      page.getByText('DeepSeek 官方', { exact: true }).first(),
    ).toBeVisible()
    await page.getByRole('button', { name: '添加供应商', exact: true }).click()
    await page.getByLabel('供应商名称').fill('测试本地')
    await page
      .getByLabel('API 地址')
      .fill('http://127.0.0.1:' + providerPort + '/v1')
    await page.getByLabel('模型 ID').fill('custom-model')
    await page.getByLabel('API Key').fill('secret-v101-key')
    await page.getByRole('button', { name: '保存供应商', exact: true }).click()
    await expect(page.getByText('已保存供应商')).toBeVisible()
    await expect(
      page.locator('li.settings-provider[aria-current="true"]'),
    ).toContainText('测试本地')
    await expect(page.getByText('secret-v101-key')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('settings-provider.png') })
    await page.getByRole('button', { name: '关闭设置', exact: true }).click()
    await expect(page.locator('dialog.settings-dialog')).toHaveCount(0)

    // A new session uses the active custom provider (real DSH turn).
    await page
      .getByRole('button', { name: '新会话', exact: true })
      .first()
      .click()
    await page.locator('main textarea').fill('你好，自定义供应商')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.locator('.assistant')).toContainText(
      '自定义模型回复 OK',
      { timeout: 35000 },
    )
    expect(JSON.parse(providerBody).model).toBe('custom-model')
    await expect(
      page.getByLabel('选择模型').locator('option:checked'),
    ).toContainText('测试本地')
    await page.screenshot({
      path: info.outputPath('custom-provider-chat.png'),
    })

    // A new answer action replaces a dirty task draft even while the dock stays open.
    const taskDraft = page.locator('.assistant').getByRole('button', {
      name: '起草任务',
      exact: true,
    })
    await taskDraft.click()
    await expect(
      page.locator('aside.right-side [role="tab"][aria-selected="true"]'),
    ).toHaveText('任务')
    const goal = page.getByLabel('目标与范围')
    await goal.fill('旧草稿内容')
    await taskDraft.click()
    await expect(goal).not.toHaveValue('旧草稿内容')
    await expect(goal).toHaveValue(/自定义模型回复 OK/)

    // Reload: provider selection persists and the dock width is restored.
    await page.reload()
    await expect(
      page.getByLabel('选择模型').locator('option:checked'),
    ).toContainText('测试本地')
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('dialog').waitFor()
    await page
      .getByRole('navigation', { name: '设置分类' })
      .getByRole('button', { name: '模型供应商', exact: true })
      .click()
    await expect(
      page.locator('li.settings-provider[aria-current="true"]'),
    ).toContainText('测试本地')
    await page
      .locator('li.settings-provider', { hasText: '测试本地' })
      .getByRole('button', { name: '编辑', exact: true })
      .click()
    await page.getByLabel('供应商名称').fill('测试本地改')
    await page.getByRole('button', { name: '保存供应商', exact: true }).click()
    await expect(page.getByText('已保存供应商')).toBeVisible()
    await expect(
      page.locator('li.settings-provider', { hasText: '测试本地改' }),
    ).toContainText('密钥已保存')
    await page
      .locator('li.settings-provider', { hasText: '测试本地改' })
      .getByRole('button', { name: '编辑', exact: true })
      .click()
    await page.getByLabel('清除已保存的 API Key').check()
    await page.getByRole('button', { name: '保存供应商', exact: true }).click()
    await expect(page.getByText('已保存供应商')).toBeVisible()
    await expect(
      page.locator('li.settings-provider', { hasText: '测试本地改' }),
    ).toContainText('未设置密钥')
    await page.getByRole('button', { name: '关闭设置', exact: true }).click()
    await expect(page.locator('dialog.settings-dialog')).toHaveCount(0)
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    const restored = page.locator('aside.right-side')
    await restored.waitFor()
    expect(
      Math.abs((await restored.boundingBox())!.width - resizedWidth),
    ).toBeLessThanOrEqual(2)
  } finally {
    await page.close()
    await api.close()
    provider.close()
    provider.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('v1.0.1: workbench editor state is reset when the selected session changes', async ({
  page,
}) => {
  test.setTimeout(60000)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v101-session-'))
  const root = join(dir, 'demo')
  const data = join(dir, 'data')
  mkdirSync(root)
  writeFileSync(
    join(root, 'demo.xpr'),
    '<Project><Option Name="Part" Val="test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="top"/><File Path="$PPRDIR/top.v"/></FileSet></Project>',
  )
  writeFileSync(join(root, 'top.v'), 'module top; endmodule\n')
  const api = app(':memory:', {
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
    await page.getByRole('button', { name: '挂载工程', exact: true }).click()
    await page.getByLabel('工程根目录').fill(root)
    await page.getByRole('button', { name: '查找 XPR', exact: true }).click()
    await page.getByLabel(/允许逐次/).check()
    await page
      .getByRole('button', { name: '确认挂载工程', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await page
      .locator('aside.right-side .start-item[aria-label="编辑"]')
      .click()
    await expect(
      page.locator('aside.right-side [role="tab"][aria-selected="true"]'),
    ).toHaveText('编辑')
    await page
      .getByRole('button', { name: '新建 Build 会话', exact: true })
      .click()
    await page.getByRole('button', { name: 'top.v', exact: true }).click()
    await expect(page.locator('.ops textarea.editor')).toBeVisible()

    // Switching to a new Chat session at wide width keeps the dock, but must
    // not keep the previous Build session's editor state.
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await expect(page.locator('.ops textarea.editor')).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '新建 Build 会话', exact: true }),
    ).toBeVisible()
    await expect(
      page.locator('aside.right-side [role="tab"][aria-selected="true"]'),
    ).toHaveText('编辑')
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
