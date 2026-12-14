import { test, expect } from 'vitest'
import { gateway, projectTool } from '../../packages/runtime/src/gateway.ts'
import { inspectXpr } from '../../apps/server/src/context.ts'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
test('unapproved tools and foreign requests never reach provider', async () => {
  const proxy = await gateway(
    { model: 'm', endpoint: 'http://127.0.0.1:1', key: 'fake' },
    'session',
    new AbortController().signal,
    () => {},
  )
  try {
    for (const tool of ['pwsh', 'write_file', 'run_tcl', 'program_device']) {
      const req = {
        method: 'POST',
        body: JSON.stringify({
          model: 'm',
          stream: true,
          tools: [projectTool, tool].map((name) => ({ function: { name } })),
        }),
      }
      const url = proxy.url + '/chat/completions'
      expect((await fetch(url, req)).status).toBe(403)
      expect(
        (
          await fetch(url, {
            ...req,
            headers: { authorization: 'Bearer ' + proxy.token },
          })
        ).status,
      ).toBe(400)
    }
  } finally {
    proxy.close()
  }
})
test('XPR snapshot omits absolute paths, source content and IP top modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-xpr-'))
  try {
    const file = join(dir, 'top.xpr')
    writeFileSync(
      file,
      '<Project><Option Name="Part" Val="xc-test"/><FileSet Name="ip"><Option Name="TopModule" Val="private"/></FileSet><FileSet Name="sources_1"><Option Name="TopModule" Val="design"/></FileSet><File Path="D:/private/design.xdc"/></Project>',
    )
    const ref = inspectXpr(file)
    expect(ref.text).toContain('design.xdc')
    expect(ref.text).toContain('Top: design')
    expect(ref.text).not.toContain('private')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
