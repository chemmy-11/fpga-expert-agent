import { test, expect } from 'vitest'
import { join } from 'node:path'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  linkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { openDatabase } from '../../packages/db/src/index.ts'
import { seed } from '../../apps/server/src/mock.ts'
import { workspace } from '../../apps/server/src/workspace.ts'
import { assemble, verifyRefs } from '../../apps/server/src/manifest.ts'
import { parseXdc, parseXpr } from '../../apps/server/src/parsers.ts'

test('XML entities, properties, non-default design, dynamic Tcl and exact spans', () => {
  const x = parseXpr(
    '<Project>\n<FileSet Name="custom" Type="DesignSrcs"><Option Name="TopModule" Val="dut"/><File Path="a&amp;b.v"><Attr Name="UsedIn" Val="synthesis"/></File></FileSet><Run Id="s1" State="current" SrcSet="custom" ConstrsSet="foo"/></Project>',
  )
  expect(x.top).toBe('dut')
  expect(x.files[0].attrs.Path).toBe('a&b.v')
  expect(x.files[0].properties[0].attrs.Val).toBe('synthesis')
  expect(x.constraints).toBe('foo')
  expect(() => parseXpr('<!DOCTYPE Project><Project/>')).toThrow()
  expect(() => parseXpr('<Project>')).toThrow()
  const p = parseXdc(
    '# comment\ncreate_clock -name clk \\\n -period 8 [get_ports {clk[0]}]; set_property PACKAGE_PIN A2 [get_ports x] ;# no\nset x {a;b}\nif {$x} {\n exec forbidden\n}\nset y [',
  )
  expect(p.commands).toHaveLength(5)
  expect(p.commands[0]).toMatchObject({
    period: 8,
    clock: 'clk',
    start: 2,
    end: 3,
    kind: 'clock',
  })
  expect(p.commands[1].property).toBe('PACKAGE_PIN')
  expect(p.commands[3].dynamic).toBe(true)
  expect(p.issues).toHaveLength(1)
})
test('mount identity, overlap, links, local-only, source versions, exclusions and budget', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fpe-ws-'))
  const db = openDatabase(':memory:')
  try {
    const root = join(dir, 'design'),
      dep = join(dir, 'dep'),
      local = join(root, 'restricted')
    for (const path of [root, dep, local]) mkdirSync(path)
    writeFileSync(join(dep, 'ip.v'), 'IP')
    writeFileSync(join(local, 'hidden.v'), 'LOCAL')
    writeFileSync(join(root, 'a.v'), 'module sample;\nendmodule')
    linkSync(join(dep, 'ip.v'), join(root, 'alias.v'))
    symlinkSync(dep, join(root, 'jump'), 'junction')
    const files = [
      'a.v',
      'restricted/hidden.v',
      '../dep/ip.v',
      'alias.v',
      'jump/ip.v',
      '../outside.v',
      'a.v:stream',
    ]
    writeFileSync(
      join(root, 'top.xpr'),
      '<Project><FileSet Name="sources_1">' +
        files.map((path) => '<File Path="$PPRDIR/' + path + '"/>').join('') +
        '</FileSet></Project>',
    )
    seed(db)
    const ws = workspace(db, { dir: join(dir, 'private'), projects: {} })
    const pid = ws.create({
      root,
      xpr: 'top.xpr',
      name: 't',
      encoding: 'utf-8',
      localOnly: false,
    })
    expect(ws.catalog(pid).entries[3].state).toBe('未挂载')
    ws.attach(pid, { root: local, localOnly: true })
    ws.attach(pid, { root: dep, localOnly: false })
    const c = ws.catalog(pid)
    expect(c.entries[2].localOnly).toBe(true)
    expect(c.entries.slice(3).every((f) => f.state !== '可读')).toBe(true)
    rmSync(join(root, 'alias.v'))
    const after = ws.catalog(pid)
    expect(after.read(after.entries[3]).text).toBe('IP')
    for (const rel of [
      '../dep/ip.v',
      'D:/FPGA/a.v',
      '\\\\host\\file',
      'a.v:stream',
      'jump/ip.v',
      'NUL.v',
    ])
      expect(() => after.read({ mountId: pid, rel })).toThrow()
    const item = (n: number) => {
      const { mountId, rel, sha } = after.read(after.entries[n])
      return {
        mountId,
        rel,
        sha,
        start: 1,
        end: 1,
        pinned: true,
        exclude: false,
      }
    }
    const a = item(1),
      b = item(2)
    const make = (items: (typeof a)[], budget = 1024) =>
      assemble(ws, pid, 'turn', 'rtl', { items, budget, intent: 'auto' }, 0)
    expect(() => make([b])).toThrow(/本地/)
    expect(() => make([{ ...a, mountId: 'other' }])).toThrow()
    expect(() => make([a], 128)).toThrow(/预算/)
    expect(make([{ ...a, pinned: false }], 128).omitted[0].reason).toBe(
      '超出预算',
    )
    expect(make([a, { ...a, exclude: true }]).selected).toHaveLength(0)
    const m = make([a, a])
    expect(m.selected).toHaveLength(1)
    expect(verifyRefs('[REF:madeup]', m.selected)).toBe('[来源未核实]')
    writeFileSync(join(root, 'a.v'), 'changed')
    expect(() => make([a])).toThrow(/改变/)
    expect(m.selected[0].text).toBe('module sample;')
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
