import { test, expect } from '@playwright/test'
import { app } from '../../apps/server/src/app.ts'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
test.use({ channel: 'msedge' })
test('mount, select XDC, persist pin, verify historical source and compare', async ({
  page,
}, info) => {
  test.setTimeout(50000)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-browser-'))
  const root = join(dir, 'test')
  mkdirSync(root)
  const xdc = join(root, 'clock.xdc')
  writeFileSync(
    xdc,
    '# do not send\ncreate_clock -period 8 [get_ports ETH_RX]\nset x private',
  )
  writeFileSync(
    join(root, 'demo.xpr'),
    '<Project><FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet></Project>',
  )
  let input = ''
  const mock = createServer(async (req, res) => {
    req.setEncoding('utf8')
    for await (const data of req) input += data
    const content =
      '见 ' + input.match(/\[REF:[\w-]+\]/)?.[0] + ' [REF:missing]'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of [
      [{ role: 'assistant' }, null],
      [{ content }, null],
      [{}, 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-ex',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: 'test',
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    res.end('data: [DONE]\n\n')
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const api = app(':memory:', {
    dir: join(dir, 'private'),
    projects: {},
    route: {
      key: 'test',
      model: 'test',
      endpoint: 'http://127.0.0.1:' + (mock.address() as any).port + '/v1',
    },
  })
  try {
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url)
    const click = (name: string) =>
      page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
    await click('挂载工程')
    await page.getByLabel('工程根目录').fill(root)
    await page.getByLabel(/仅限本地/).uncheck()
    await click('查找 XPR')
    await click('确认挂载工程')
    await expect(page.locator('main header')).toContainText('demo.xpr')
    await click('XDC')
    await page
      .getByRole('button', { name: /create_clock/ })
      .click({ timeout: 5000 })
    await click('固定片段')
    await page.screenshot({ path: info.outputPath('explorer.png') })
    await click('关闭工程浏览器')
    await page.locator('textarea').fill('检查约束')
    await click('发送')
    await expect(page.locator('.assistant')).toContainText('来源未核实', {
      timeout: 18000,
    })
    expect(input).toContain('create_clock -period 8')
    expect(input).not.toContain('do not send')
    expect(input).not.toContain('set x private')
    await page.reload()
    await expect(page.getByText('上下文 · 1 个片段')).toBeVisible()
    writeFileSync(xdc, '# changed\ncreate_clock -period 4 [get_ports ETH_RX]')
    await page.locator('.inline-ref').click()
    await expect(page.locator('aside pre')).toContainText('period 8')
    await click('对比当前源码')
    await expect(page.locator('.reader')).toContainText('当前文件已更新')
    await expect(page.locator('.reader pre')).toContainText('period 4')
  } finally {
    await page.close()
    await api.close()
    mock.close()
    mock.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
