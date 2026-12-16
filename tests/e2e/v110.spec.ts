import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'

test.use({ channel: 'msedge' })

function demoFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v110-'))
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
  return { dir, root, data }
}

async function mountDemo(page: Page, data: string, root: string, url: string) {
  await page.goto(url + '/#launch=' + issue(data))
  await expect(page).toHaveURL(url + '/')
  await page.getByRole('button', { name: '挂载工程', exact: true }).click()
  await page.getByLabel('工程根目录').fill(root)
  await page.getByRole('button', { name: '查找 XPR', exact: true }).click()
  await page.getByLabel(/允许逐次/).check()
  await page.getByRole('button', { name: '确认挂载工程', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('v1.1.0: one-line Chat/Build welcome and multi-page dock tabs', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const { dir, root, data } = demoFixture()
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
    await mountDemo(page, data, root, url)

    // Chat and Build new sessions show exactly one distinctive welcome line.
    const welcome = page.locator('main .welcome')
    await expect(welcome.locator('.welcome-line')).toHaveText(
      '把工程里的疑问，聊成可验证的答案。',
    )
    await expect(
      welcome.locator('.hero, h1, .prompts, button, svg, small'),
    ).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('v110-welcome-chat.png') })
    const nav = page.locator('nav.side-left')
    const chatButton = nav
      .locator('.mode-switch')
      .getByRole('button', { name: 'Chat', exact: true })
    const buildButton = nav
      .locator('.mode-switch')
      .getByRole('button', { name: 'Build', exact: true })
    await expect(chatButton).toHaveAttribute('aria-pressed', 'true')
    await expect(buildButton).toHaveAttribute('aria-pressed', 'false')
    await buildButton.click()
    await expect(buildButton).toHaveAttribute('aria-pressed', 'true')
    await expect(chatButton).toHaveAttribute('aria-pressed', 'false')
    await expect(welcome.locator('.welcome-line')).toHaveText(
      '把每一步改动，写成可复核的证据。',
    )
    await expect(
      welcome.locator('.hero, h1, .prompts, button, svg, small'),
    ).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('v110-welcome-build.png') })
    await chatButton.click()
    await expect(welcome.locator('.welcome-line')).toHaveText(
      '把工程里的疑问，聊成可验证的答案。',
    )

    // The old icon rail is gone; the dock now uses a DSH-style tab bar.
    await expect(page.locator('.side-rail')).toHaveCount(0)
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    const tabs = page
      .getByRole('tablist', { name: '工作台页面' })
      .getByRole('tab')
    await expect(tabs).toHaveCount(1)
    await expect(
      page.getByRole('tab', { name: '开始', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(
      page.getByRole('button', { name: '关闭开始页面', exact: true }),
    ).toHaveCount(0)
    await page.waitForTimeout(350)

    // Open a knowledge page, type in it, open another page and come back.
    await page
      .locator('aside.right-side .start-item[aria-label="知识库"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '知识库', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(tabs).toHaveCount(2)
    const search = page.getByPlaceholder('搜索中英文资料')
    await search.fill('跨页签保留')
    await page.getByRole('tab', { name: '开始', exact: true }).click()
    await expect(
      page.getByRole('tab', { name: '开始', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await page
      .locator('aside.right-side .start-item[aria-label="任务"]')
      .click()
    await expect(
      page.getByRole('tab', { name: '任务', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(tabs).toHaveCount(3)
    await page.getByRole('tab', { name: '知识库', exact: true }).click()
    await expect(search).toHaveValue('跨页签保留')
    await page.waitForTimeout(200)
    await page.screenshot({ path: info.outputPath('v110-tabs-dark.png') })

    // Closing the inactive tab keeps the active tab; closing the active one
    // returns to a neighbouring tab, while the Start tab is permanent.
    await page.getByRole('tab', { name: '任务', exact: true }).click()
    await page
      .getByRole('button', { name: '关闭知识库页面', exact: true })
      .click()
    await expect(tabs).toHaveCount(2)
    await expect(
      page.getByRole('tab', { name: '任务', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await page
      .getByRole('button', { name: '关闭任务页面', exact: true })
      .click()
    await expect(
      page.getByRole('tab', { name: '开始', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(tabs).toHaveCount(1)
    await page
      .getByRole('button', { name: '打开开始页面', exact: true })
      .click()
    await expect(
      page.getByRole('tab', { name: '开始', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')

    // Tabs survive collapsing and reopening the dock; the icon rail never returns.
    await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
    await expect(page.locator('aside.right-side')).toBeHidden()
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await expect(page.locator('aside.right-side')).toBeVisible()
    await expect(
      page.getByRole('tab', { name: '开始', exact: true }),
    ).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.side-rail')).toHaveCount(0)
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
