import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { app } from '../../apps/server/src/app.ts'
test.use({ channel: 'msedge' })
test('real DSH, reload during SSE and stop', async ({ page }, info) => {
  test.setTimeout(60000)
  const dir = mkdtempSync(join(tmpdir(), 'fpe-browser-'))
  const seen: string[] = []
  const provider = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const bytes of req) body += bytes
    seen.push(body)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-browser',
            object: 'chat.completion.chunk',
            created: 1234567890,
            model: 'test',
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      )
    send({ role: 'assistant' })
    if (seen.length === 1) {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_approve',
            type: 'function',
            function: {
              name: 'ask_user_question',
              arguments: JSON.stringify({
                questions: [
                  {
                    id: 'scope',
                    question: '选择检查范围',
                    options: [{ label: '只看时钟' }, { label: '仅器件' }],
                  },
                ],
              }),
            },
          },
        ],
      })
      send({}, 'tool_calls')
      res.end('data: [DONE]\n\n')
      return
    }
    send({ content: '测试分片' })
    if (seen.length > 2) return
    setTimeout(() => {
      send({ content: '，已恢复' })
      send({}, 'stop')
      res.end('data: [DONE]\n\n')
    }, 2200)
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  mkdirSync(join(dir, 'project'))
  const prj13 = join(dir, 'project', 'prj13.xpr')
  writeFileSync(
    prj13,
    '<Project><Option Name="Part" Val="xc-test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="fixture_top"/></FileSet></Project>',
  )
  const api = app(':memory:', {
    dir: join(dir, 'private'),
    projects: { prj13 },
    route: {
      key: 'fake',
      model: 'test',
      endpoint: 'http://127.0.0.1:' + (provider.address() as any).port + '/v1',
    },
  })
  try {
    const url = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(url)
    await page.getByRole('checkbox').check()
    await page.getByText('预览发送内容').click()
    await expect(page.locator('pre')).toContainText('fixture_top')
    await page.screenshot({ path: info.outputPath('context.png') })
    await page.getByRole('button', { name: '收起侧栏' }).click()
    await page.locator('main textarea').fill('这个工程的顶层和器件是什么？')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByText('选择检查范围')).toBeVisible({ timeout: 18000 })
    await page.reload()
    const pending = (
      await (await page.request.get(url + '/api/v1/bootstrap')).json()
    ).data.requests[0]
    const invalid = () =>
      page.request.post(url + '/api/v1/approvals/' + pending.id, {
        headers: { 'x-fpe': 'local' },
        data: { answers: [{ id: 'scope', selected: ['未提供的选项'] }] },
      })
    expect((await invalid()).status()).toBe(409)
    await page.getByLabel('只看时钟').check()
    await page.getByRole('button', { name: '提交' }).click()
    await expect(page.locator('.assistant')).toContainText('测试分片', {
      timeout: 18000,
    })
    expect((await invalid()).status()).toBe(409)
    await page.reload()
    await expect(page.locator('.assistant')).toContainText('已恢复', {
      timeout: 10000,
    })
    expect(seen[0]).toContain('fixture_top')
    await page.getByRole('button', { name: '新会话' }).first().click()
    await page.locator('textarea').fill('只聊天')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.locator('.assistant')).toContainText('测试分片', {
      timeout: 18000,
    })
    expect(seen[1]).toContain('只看时钟')
    expect(seen[2]).not.toContain('fixture_top')
    await page.getByRole('button', { name: '停止回答' }).click()
    await expect(page.locator('.assistant')).toContainText('已停止')
  } finally {
    await page.close()
    await api.close()
    provider.close()
    provider.closeAllConnections()
    rmSync(dir, { force: true, recursive: true, maxRetries: 5 })
  }
})
