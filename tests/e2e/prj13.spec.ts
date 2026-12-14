import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../../apps/server/src/app.ts'
import { roots } from '../../apps/server/src/context.ts'
test.use({ channel: 'msedge' })
test('prj13 local XDC to session citation with loopback provider only', async ({
  page,
}) => {
  test.skip(!existsSync(roots.prj13), 'Local Project 13 unavailable')
  test.setTimeout(45000)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-local-'))
  let matched = false
  const server = createServer(async (req, res) => {
    req.setEncoding('utf8')
    let body = ''
    for await (const part of req) body += part
    const id = body.match(/\[REF:[a-f0-9-]+\]/)?.[0]
    matched =
      !!id &&
      body.includes('create_clock') &&
      body.includes('eth_rxc') &&
      !body.includes('CONFIG_VOLTAGE')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of [
      [{ role: 'assistant' }, null],
      [{ content: '本机测试引用 ' + id }, null],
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
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const api = app(':memory:', {
    dir,
    route: {
      key: 'loopback',
      model: 'test',
      endpoint: 'http://127.0.0.1:' + (server.address() as any).port + '/v1',
    },
  })
  try {
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url)
    await page.getByRole('button', { name: 'XDC', exact: true }).click()
    await page
      .getByRole('button', { name: /create_clock.*eth_rxc/ })
      .first()
      .click({ timeout: 6000 })
    await page.getByRole('button', { name: /附加 L/ }).click()
    await page.getByRole('button', { name: '关闭工程浏览器' }).click()
    await page.locator('textarea').fill('eth_rxc 时钟约束在哪里？')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await page.locator('.inline-ref').click({ timeout: 20000 })
    expect(matched).toBe(true)
    await expect(page.locator('aside pre')).toContainText('eth_rxc')
    await expect(page.locator('aside code')).toHaveText(/^[0-9a-f]{64}$/)
  } finally {
    await page.close()
    await api.close()
    server.close()
    server.closeAllConnections()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
