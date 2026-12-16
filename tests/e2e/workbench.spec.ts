import { createServer } from 'node:http'
import { once } from 'node:events'
import { test, expect } from '@playwright/test'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { issue } from '../../apps/server/src/access.ts'
import { app } from '../../apps/server/src/app.ts'
import { ledger } from '../../packages/runner/src/ledger.ts'
test.use({ channel: 'msedge', trace: 'retain-on-failure' })
for (const [width, height] of [
  [1440, 900],
  [1024, 768],
  [768, 900],
])
  test('workbench ' + width, async ({ page }, info) => {
    const dir = mkdtempSync(join(tmpdir(), 'fpe-ui-')),
      root = join(dir, 'demo'),
      data = join(dir, 'data')
    mkdirSync(root)
    writeFileSync(
      join(root, 'demo.xpr'),
      '<Project><Option Name="Part" Val="test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="top"/><File Path="$PPRDIR/top.v"/></FileSet><FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet></Project>',
    )
    writeFileSync(
      join(root, 'clock.xdc'),
      'create_clock -period 8 [get_ports clk]',
    )
    const rtl = join(root, 'top.v'),
      before = 'module top; endmodule\n'
    writeFileSync(rtl, before)
    const q = ledger(data),
      id = 'a'.repeat(16)
    q.submit(id, 'arb3')
    q.cancel(id)
    q.db.close()
    mkdirSync(join(data, 'jobs', id), { recursive: true })
    writeFileSync(join(data, 'jobs', id, 'pos_sim.log'), 'sample job output')
    test.setTimeout(90000)
    let sent = ''
    const provider = createServer(async (req, res) => {
      req.setEncoding('utf8')
      for await (const block of req) sent += block
      const id = sent.match(/\[REF:[a-f0-9-]+\]/)?.[0]
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const [delta, finish_reason] of [
        [{ role: 'assistant' }, null],
        [
          {
            content:
              '时序建议 ' +
              id +
              '\n\x60\x60\x60verilog\n// proposal\nmodule top; endmodule\n\x60\x60\x60',
          },
          null,
        ],
        [{}, 'stop'],
      ])
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'chatcmpl-local',
              object: 'chat.completion.chunk',
              created: 1234567890,
              model: 'test',
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n',
        )
      res.end('data: [DONE]\n\n')
    })
    provider.listen(0, '127.0.0.1')
    await once(provider, 'listening')
    const api = app(':memory:', {
      dir: data,
      port: 0,
      projects: {},
      route: {
        model: 'test',
        endpoint:
          'http://127.0.0.1:' + (provider.address() as any).port + '/v1',
        key: 'fake',
      },
    })
    const click = (name: string) =>
      page.getByRole('button', { name, exact: true }).click({ timeout: 4000 })
    const ensureSidebar = async () => {
      if (!(await page.locator('aside.right-side').isVisible()))
        await click('展开工作台')
      await page.locator('aside.right-side').waitFor()
    }
    const activeTab = page.locator(
      'aside.right-side [role="tab"][aria-selected="true"]',
    )
    const openSection = async (name: string) => {
      await ensureSidebar()
      if ((await activeTab.textContent()) === name) return
      const tab = page.getByRole('tab', { name, exact: true })
      if (await tab.count()) await tab.first().click()
      else {
        await page.getByRole('tab', { name: '开始', exact: true }).click()
        await page
          .locator(`aside.right-side .start-item[aria-label="${name}"]`)
          .click()
      }
      await expect(activeTab).toHaveText(name)
    }
    const closeSidebar = async () => {
      await page.getByRole('button', { name: '收起侧栏', exact: true }).click()
      await expect(page.locator('aside.right-side')).toBeHidden()
    }
    try {
      await page.setViewportSize({ width, height })
      const url = await api.listen({ host: '127.0.0.1', port: 0 })
      await page.goto(url + '/#launch=' + issue(data))
      await expect(page).toHaveURL(url + '/')
      if (width < 960) await click('展开导航')
      await click('挂载工程')
      await page.getByLabel('工程根目录').fill(root)
      await click('查找 XPR')
      await page.getByLabel(/允许逐次/).check()
      await click('确认挂载工程')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await openSection('任务')
      await page.getByLabel('任务名称').fill('时钟约束复核')
      await page.getByLabel('目标与范围').fill('核对顶层、器件及主时钟')
      await click('保存草稿')
      await click('查看执行计划')
      await click('批准并执行')
      await page.getByPlaceholder('签收说明').fill('确认静态清单')
      await page.screenshot({ path: info.outputPath('review.png') })
      await click('确认签收')
      await expect(page.getByText('签收已记录')).toBeVisible()
      await click('导出复核清单')
      await expect(page.getByText(/已导出脱敏/)).toBeVisible()
      await openSection('编辑')
      await click('新建 Build 会话')
      // On narrow screens creating a session intentionally hides the overlay.
      if (width < 1280)
        await expect(page.locator('aside.right-side')).toBeHidden()
      await openSection('编辑')
      await click('top.v')
      await page.getByLabel('编辑源文件').fill('// changed\n' + before)
      await click('生成差异')
      await click('批准写入')
      await expect(page.getByText('已应用')).toBeVisible()
      expect(readFileSync(rtl, 'utf8')).toContain('changed')
      await page
        .getByRole('button', { name: /applied/ })
        .click({ timeout: 4000 })
      await click('预览单文件撤销')
      await click('批准写入')
      await expect.poll(() => readFileSync(rtl, 'utf8')).toBe(before)
      await openSection('知识库')
      await page.locator('input[type=file]').setInputFiles({
        name: 'design.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('clock coverage'),
      })
      await page.locator('input[name=local]').uncheck()
      await click('建立索引')
      await expect(page.getByText('已更新索引')).toBeVisible()
      await page.getByPlaceholder('搜索中英文资料').fill('coverage')
      await click('搜索知识库')
      await expect(page.getByText('clock coverage')).toBeVisible()
      await click('附加到下一轮')
      await closeSidebar()
      await page.locator('main textarea').fill('生成完整代码示例')
      await click('发送')
      await expect(page.getByText('预览代码建议')).toBeVisible({
        timeout: 22000,
      })
      expect(sent).toContain('clock coverage')
      expect(sent).not.toContain('create_clock -period')
      await page.locator('.assistant .inline-ref').click()
      await expect(page.locator('aside pre')).toContainText('clock coverage')
      await closeSidebar()
      await click('起草任务')
      await expect(page.getByLabel('目标与范围')).toHaveValue(/时序建议/)
      await closeSidebar()
      await click('预览代码建议')
      await expect(activeTab).toHaveText('编辑')
      await click('top.v')
      await page.getByText(/载入代码块 1/).click()
      await click('生成差异')
      await expect(page.locator('.ops pre')).toContainText('proposal')
      await click('拒绝')
      await expect(page.getByText('已拒绝')).toBeVisible()
      expect(readFileSync(rtl, 'utf8')).toBe(before)
      await page.reload()
      await openSection('作业')
      await expect(page.locator('.ops pre')).toContainText('sample job output')
      expect(
        await page
          .locator('.ops')
          .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      ).toBe(true)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.locator('aside.right-side')).toBeHidden()
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-550))
      throw e
    } finally {
      provider.close()
      provider.closeAllConnections()
      await api.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })
