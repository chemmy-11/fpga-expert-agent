import { test, expect } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { issue } from '../../apps/server/src/access.ts'

test.use({ channel: 'msedge' })

function demoFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-v102-'))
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

function brightness(rgb: string) {
  const parts = (rgb.match(/[\d.]+/g) ?? []).map(Number)
  return ((parts[0] ?? 0) + (parts[1] ?? 0) + (parts[2] ?? 0)) / 3
}

test('v1.0.2: DSH start page, sliding sidebars and top mode switch', async ({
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
    await page.goto(url + '/#launch=' + issue(data))
    await expect(page).toHaveURL(url + '/')

    // Codex-like neutral charcoal dark surfaces and configured slide transitions.
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    const palette = await page.evaluate(() => ({
      root: getComputedStyle(document.documentElement).backgroundColor,
      nav: getComputedStyle(document.querySelector('nav.side-left')!)
        .backgroundColor,
      slideLeft: getComputedStyle(document.querySelector('nav.side-left')!)
        .transitionProperty,
      slideRight: getComputedStyle(document.querySelector('.right-dock')!)
        .transitionProperty,
    }))
    expect(palette.root).toBe('rgb(24, 24, 24)')
    expect(palette.nav).toBe('rgb(28, 28, 28)')
    expect(palette.slideLeft).toContain('margin-left')
    expect(palette.slideRight).toContain('margin-right')

    await page.getByRole('button', { name: '挂载工程', exact: true }).click()
    await page.getByLabel('工程根目录').fill(root)
    await page.getByRole('button', { name: '查找 XPR', exact: true }).click()
    await page.getByLabel(/允许逐次/).check()
    await page
      .getByRole('button', { name: '确认挂载工程', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // Chat/Build sits at the top of the left sidebar; the composer bar is gone.
    const nav = page.locator('nav.side-left')
    const modeSwitch = nav.locator('.mode-switch')
    const actions = nav.locator('.side-actions')
    await expect(modeSwitch).toBeVisible()
    const modeBox = (await modeSwitch.boundingBox())!
    const actionsBox = (await actions.boundingBox())!
    expect(modeBox.y).toBeLessThan(actionsBox.y)
    const chat = modeSwitch.getByRole('button', { name: 'Chat', exact: true })
    const build = modeSwitch.getByRole('button', {
      name: 'Build',
      exact: true,
    })
    await expect(chat).toHaveAttribute('aria-pressed', 'true')
    await expect(build).toHaveAttribute('aria-pressed', 'false')
    await expect(
      page.locator('.bar').getByRole('button', { name: 'Chat', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.locator('.bar').getByRole('button', { name: 'Build', exact: true }),
    ).toHaveCount(0)
    await build.click()
    await expect(build).toHaveAttribute('aria-pressed', 'true')
    await expect(chat).toHaveAttribute('aria-pressed', 'false')
    await expect(
      nav.getByRole('button', { name: '新会话', exact: true }),
    ).toHaveCount(1)
    await expect(page.locator('nav .side-actions')).toContainText('工程文件')

    // Opening the right dock starts on the DSH-style start page.
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    const dock = page.locator('.right-dock')
    const sidebar = page.locator('aside.right-side')
    const activeTab = page.locator(
      'aside.right-side [role="tab"][aria-selected="true"]',
    )
    const startItems = page.locator('aside.right-side .start-item')
    await expect(sidebar).toBeVisible()
    await expect(activeTab).toHaveText('开始')
    await expect(page.locator('aside.right-side .start-mark')).toBeVisible()
    await expect(startItems).toHaveCount(8)
    expect(
      await startItems.evaluateAll((els) =>
        els.map((el) => el.getAttribute('aria-label')),
      ),
    ).toEqual([
      '任务',
      '作业',
      '编辑',
      '知识库',
      'AMD 文档',
      '技能',
      '回归',
      '终端',
    ])
    await page.waitForTimeout(350)
    await page.screenshot({ path: info.outputPath('v102-start-dark.png') })

    // A start-page button opens that workbench pane; the rail returns to start.
    await page
      .locator('aside.right-side .start-item[aria-label="编辑"]')
      .click()
    await expect(activeTab).toHaveText('编辑')
    await page
      .getByRole('button', { name: '打开开始页面', exact: true })
      .click()
    await expect(activeTab).toHaveText('开始')
    await expect(startItems).toHaveCount(8)

    // Right sidebar slides away and becomes inert when collapsed.
    await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
    await expect(sidebar).toBeHidden()
    await expect(dock).toHaveClass(/collapsed/)
    expect(await dock.evaluate((el) => (el as HTMLElement).inert)).toBe(true)
    await expect(dock).toHaveAttribute('aria-hidden', 'true')
    await expect(
      page.getByRole('button', { name: '展开工作台', exact: true }),
    ).toBeFocused()
    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await expect(sidebar).toBeVisible()
    expect(await dock.evaluate((el) => (el as HTMLElement).inert)).toBe(false)
    await expect(dock).not.toHaveAttribute('aria-hidden', 'true')

    // Left navigation follows the same slide + inert lifecycle.
    await page.waitForTimeout(350)
    await page.getByRole('button', { name: '收起导航', exact: true }).click()
    await expect(nav).toBeHidden()
    expect(await nav.evaluate((el) => (el as HTMLElement).inert)).toBe(true)
    const expandNav = page.getByRole('button', {
      name: '展开导航',
      exact: true,
    })
    await expect(expandNav).toBeVisible()
    await expect(expandNav).toBeFocused()
    await expandNav.click()
    await expect(nav).toBeVisible()
    expect(await nav.evaluate((el) => (el as HTMLElement).inert)).toBe(false)
    await page.waitForTimeout(350)
    await page.screenshot({ path: info.outputPath('v102-sidebars-dark.png') })

    // Window resize / reopening the left rail re-clamps an overlarge right dock.
    const grip = page.getByRole('separator', { name: '调整右侧栏宽度' })
    await grip.focus()
    await page.keyboard.press('End')
    await expect
      .poll(async () => (await sidebar.boundingBox())!.width)
      .toBe(760)
    await page.getByRole('button', { name: '收起导航', exact: true }).click()
    await expect(nav).toBeHidden()
    await page.setViewportSize({ width: 1300, height: 900 })
    await page.waitForTimeout(80)
    await page.getByRole('button', { name: '展开导航', exact: true }).click()
    await expect(nav).toBeVisible()
    await expect
      .poll(async () => (await sidebar.boundingBox())!.width)
      .toBeLessThanOrEqual(736)
    await expect
      .poll(async () => (await sidebar.boundingBox())!.width)
      .toBeGreaterThanOrEqual(320)
    await page.waitForTimeout(300)
    await page.screenshot({ path: info.outputPath('v102-clamped-dark.png') })
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('v1.0.2: settings primary navigation and light theme switching', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const { dir, data } = demoFixture()
  const api = app(':memory:', {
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
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await page.getByRole('button', { name: '设置', exact: true }).click()
    const dialog = page.locator('dialog.settings-dialog')
    await dialog.waitFor()
    const categories = page.getByRole('navigation', { name: '设置分类' })
    await expect(categories).toBeVisible()
    await expect(
      categories.getByRole('button', { name: '外观', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(
      categories.getByRole('button', { name: '模型供应商', exact: true }),
    ).toBeVisible()
    await expect(
      categories.getByRole('button', { name: '关于', exact: true }),
    ).toBeVisible()

    const dark = page.getByRole('button', { name: '深色', exact: true })
    const light = page.getByRole('button', { name: '浅色', exact: true })
    const system = page.getByRole('button', { name: '跟随系统', exact: true })
    await expect(dark).toHaveAttribute('aria-pressed', 'true')
    await expect(light).toHaveAttribute('aria-pressed', 'false')
    await expect(system).toHaveAttribute('aria-pressed', 'false')

    await light.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(light).toHaveAttribute('aria-pressed', 'true')
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('fpe.theme')))
      .toBe('light')
    await expect
      .poll(async () =>
        brightness(
          await dialog.evaluate((el) => getComputedStyle(el).backgroundColor),
        ),
      )
      .toBeGreaterThan(220)
    await page.waitForTimeout(150)
    await page.screenshot({ path: info.outputPath('v102-settings-light.png') })

    await categories.getByRole('button', { name: '关于', exact: true }).click()
    const about = page.locator('.settings-about')
    await expect(about).toContainText('FPGA Expert Agent')
    await expect(about).toContainText('v1.1.1')
    await expect(about).toContainText('本机单机试用限定')
    await expect(about).toContainText('保存在本机浏览器')
    await expect(about).toContainText('硬件访问')
    await expect(about).toContainText('禁用')
    await page.screenshot({
      path: info.outputPath('v102-settings-about-light.png'),
    })

    await categories
      .getByRole('button', { name: '模型供应商', exact: true })
      .click()
    await expect(
      page.getByText('DeepSeek 官方', { exact: true }).first(),
    ).toBeVisible()
    await expect(
      categories.getByRole('button', { name: '模型供应商', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
    await categories.getByRole('button', { name: '外观', exact: true }).click()
    await expect(light).toHaveAttribute('aria-pressed', 'true')

    await page.getByRole('button', { name: '关闭设置', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect
      .poll(async () =>
        brightness(
          await page.evaluate(
            () => getComputedStyle(document.documentElement).backgroundColor,
          ),
        ),
      )
      .toBeGreaterThan(220)
    await page.screenshot({ path: info.outputPath('v102-app-light.png') })

    await page.getByRole('button', { name: '展开工作台', exact: true }).click()
    await expect(page.locator('aside.right-side')).toBeVisible()
    await expect(
      page.locator('aside.right-side [role="tab"][aria-selected="true"]'),
    ).toHaveText('开始')
    await page.waitForTimeout(350)
    await page.screenshot({ path: info.outputPath('v102-start-light.png') })

    // The explicit light choice survives reload.
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await dialog.waitFor()
    await expect(
      page.getByRole('button', { name: '浅色', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')

    // Follow-system reacts to the OS colour-scheme media query.
    await page.getByRole('button', { name: '跟随系统', exact: true }).click()
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  } finally {
    await page.close()
    await api.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
