import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { parseXpr } from './parsers.ts'
import { hash } from './mock.ts'
export const roots: Record<string, string> = {
  prj13: 'D:/FPGA/prj/project_13/vivado/prj13.xpr',
  prj6: 'D:/FPGA/prj/project_6/prj/project_6.xpr',
}
export function inspectXpr(path: string) {
  const file = resolve(path)
  const stat = lstatSync(file)
  if (
    !stat.isFile() ||
    stat.size > 8_000_000 ||
    realpathSync.native(file) !== file
  )
    throw Error('路径不可用')
  const xml = readFileSync(file, 'utf8')
  return summary(file, parseXpr(xml))
}
export function summary(file: string, parsed: ReturnType<typeof parseXpr>) {
  const { part, top } = parsed
  const constraints = parsed.files
    .map((f) => basename(f.attrs.Path))
    .filter((name) => /^[\w.-]+\.xdc$/i.test(name))
    .slice(0, 20)
  const text = [
    'XPR: ' + basename(file),
    'Top: ' + (top ?? 'unknown'),
    'Part: ' + (part ?? 'unknown'),
    'XDC (declared): ' + (constraints.join(', ') || 'unknown'),
  ].join('\n')
  return {
    title: basename(file),
    locator: 'XPR · ' + (parsed.design ?? '未知源集') + ' / Part / XDC 文件名',
    text,
    sha: hash(text),
  }
}
