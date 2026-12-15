import {
  existsSync,
  readdirSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { digest, sha } from '../packages/runner/src/recipe.ts'
const src = '.data/ross-2026.11.1',
  local = 'D:/dsh-vivado/skills'
const commit = execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim()
if (
  commit !== 'ec5d8a8c96d09745639c2b4ce9917022b990a9a2' ||
  execFileSync('git', ['-C', src, 'status', '--porcelain', '--', 'skills'], {
    encoding: 'utf8',
  }).trim()
)
  throw Error('unverified upstream')
const policy: Record<string, string> = {
  'vivado-simulate-rtl': '2023.1 使用锁定的 arb3 配方，禁止上游自动执行',
  'vivado-revision-control': '只读核对 XPR、输入清单及路径变更',
  'vivado-rtl-lint': '保留旧版日志格式适配，不运行外部解析器',
  'vivado-rtl-elaboration-analysis': '保留跨盘路径处理，脚本执行关闭',
  'hw-ila-debug': '硬件关闭，禁止采集',
  'hw-vio-debug': '硬件关闭，禁止写入',
  'vivado-timing-methodology-checks':
    '使用本地 timing 校验器，未批准例外不放行',
  'vivado-ip-configurator': '2023.1 未验证，禁用',
  'amd-doc-search': '只允许公开词表，通过本地检索接口调用',
  'vivado-workflow-discipline': '经本机固定配方和计划审批执行',
}
function manifest(dir: string) {
  const files: Record<string, string> = {}
  if (!existsSync(dir)) return null
  for (const file of readdirSync(dir, {
    recursive: true,
    encoding: 'utf8',
  }).sort()) {
    const p = join(dir, file)
    if (lstatSync(p).isFile() && !/\.pyc$/i.test(p))
      files[file.replaceAll('\\', '/')] = digest(p)
  }
  const version =
    readFileSync(join(dir, 'SKILL.md'), 'utf8').match(
      /^\s*version:\s*["']?([\w.-]+)/m,
    )?.[1] ?? 'local'
  return { version, files }
}
const entries = Object.entries(policy).map(([name, mode]) => {
  const before = manifest(join(local, name)),
    after = manifest(join(src, 'skills', name))
  const changed = Array.from(
    new Set([
      ...Object.keys(before?.files ?? {}),
      ...Object.keys(after?.files ?? {}),
    ]),
  ).filter((k) => before?.files[k] !== after?.files[k])
  return { name, mode, before, after, changed }
})
const result = {
  tag: '2026.11.1',
  commit,
  source: 'https://github.com/Xilinx/ross-ai-assistant',
  local: 'dsh-vivado adapted 2026.9.1',
  entries,
}
const out = JSON.stringify(result, null, 2) + '\n'
mkdirSync('skills', { recursive: true })
if (process.argv.includes('--candidate'))
  writeFileSync('skills/candidate.json', out)
else if (existsSync('skills/lock.json')) {
  if (readFileSync('skills/lock.json', 'utf8') !== out)
    throw Error('skill content changed; use --candidate for manual review')
} else writeFileSync('skills/lock.json', out, { flag: 'wx' })
console.log(
  sha(out),
  entries.map((e) => [
    e.name,
    e.before?.version,
    e.after?.version,
    e.changed.length,
  ]),
)
