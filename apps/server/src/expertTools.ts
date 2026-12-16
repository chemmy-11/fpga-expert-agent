import type Database from 'better-sqlite3'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { amdTerms } from '../../../packages/contracts/src/index.ts'
import type { ToolCallResult } from '../../../packages/runtime/src/toolGateway.ts'
import { expertTools } from '../../../packages/runtime/src/gateway.ts'
import { amd } from './amd.ts'
import { bundles } from './skills.ts'
import { redact, scrub } from '../../../packages/runner/src/verify.ts'
import type { knowledge } from './kb.ts'
import type { workspace } from './workspace.ts'

export type ExpertToolContext = {
  db: Database.Database
  ws: ReturnType<typeof workspace>
  kb: ReturnType<typeof knowledge>
  dir: string
  projectId: string
  mode: 'chat' | 'build'
  rag?: (input: {
    term: (typeof amdTerms)[number]
    mode: 'local'
    onlineAllowed: boolean
  }) => Promise<{ cards: any[]; warnings: string[] }>
  mcp?: (
    tool: string,
    payload: Record<string, unknown>,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
}
const empty = z.strictObject({})
const ragInput = z.strictObject({ term: z.enum(amdTerms) })
const kbInput = z.strictObject({ query: z.string().trim().min(1).max(100) })
const skillInput = z.strictObject({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/),
})
const clean = (value: string) => redact(value).replace(/\s+/g, ' ').trim()
const limit = (value: string, max: number) =>
  value.length > max ? value.slice(0, max) + '…' : value

const result = (
  text: string,
  structured: Record<string, unknown>,
  isError = false,
): ToolCallResult => ({
  ...(isError ? { isError: true } : {}),
  content: [{ type: 'text', text: limit(text, 12_000) }],
  structuredContent: structured,
})

function mcpConfig() {
  return {
    python:
      process.env.FPE_VIVADO_MCP_PY ||
      'D:\\vivado-mcp\\venv\\Scripts\\python.exe',
    ctl: process.env.FPE_VIVADO_MCP_CTL || 'D:\\vivado-mcp\\mcp_ctl.py',
    cwd: process.env.FPE_VIVADO_MCP_CWD || 'D:\\FPGA',
  }
}

function runVivadoMcp(tool: string, payload: Record<string, unknown>) {
  const { python, ctl, cwd } = mcpConfig()
  if (!existsSync(python) || !existsSync(ctl)) {
    return Promise.resolve({
      code: -1,
      stdout: '',
      stderr: '未找到本机 Vivado MCP 运行环境（Python 或 mcp_ctl.py）。',
    })
  }
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve) => {
      let stdout = ''
      let stderr = ''
      let done = false
      const child = spawn(
        python,
        [ctl, 'call', tool, '--json', JSON.stringify(payload)],
        {
          cwd: existsSync(cwd) ? cwd : undefined,
          windowsHide: true,
          shell: false,
          env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONUNBUFFERED: '1',
          },
        },
      )
      const finish = (r: { code: number; stdout: string; stderr: string }) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(r)
      }
      const timer = setTimeout(() => {
        child.kill()
        finish({
          code: -2,
          stdout,
          stderr: stderr + '\nVivado MCP 工具执行超时（30 秒）',
        })
      }, 30_000)
      child.stdout.on('data', (chunk) => {
        if (stdout.length < 120_000)
          stdout += String(chunk).slice(0, 120_000 - stdout.length)
      })
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 40_000)
          stderr += String(chunk).slice(0, 40_000 - stderr.length)
      })
      child.on('error', (error) =>
        finish({ code: -1, stdout, stderr: stderr + '\n' + error.message }),
      )
      child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }))
    },
  )
}

async function amdDocSearch(
  ctx: ExpertToolContext,
  term: (typeof amdTerms)[number],
) {
  const started = Date.now()
  let cards: any[] = []
  let warnings: string[] = []
  try {
    const output = await (ctx.rag
      ? ctx.rag({ term, mode: 'local', onlineAllowed: false })
      : amd({ term, mode: 'local', onlineAllowed: false }))
    cards = Array.isArray(output.cards) ? output.cards : []
    warnings = output.warnings
  } catch (error: any) {
    return result(
      '本地 AMD RAG 调用失败：' + clean(String(error?.message ?? error)),
      {
        kind: 'rag',
        summary: '本地 AMD RAG 调用失败，未获得文档证据',
        term,
        total: 0,
        exact: 0,
        warnings: ['DOC_LOCAL_UNAVAILABLE'],
        durationMs: Date.now() - started,
        cards: [],
      },
      true,
    )
  }
  const exact = cards.filter((card) => card.exact === true).length
  if (!cards.length) {
    const unavailable = warnings.includes('DOC_LOCAL_UNAVAILABLE')
    return result(
      unavailable
        ? '本地 AMD RAG 不可用：无法从本机 127.0.0.1:8080 获得结果，未获得可引用的文档证据。请确认本地 RAG 服务已启动，不能把此结果当成已查证。'
        : '本地 AMD RAG 未返回匹配卡片。',
      {
        kind: 'rag',
        summary: unavailable
          ? '本地 RAG 不可用，未返回文档'
          : '本地 RAG 未返回匹配文档',
        term,
        total: 0,
        exact: 0,
        warnings,
        durationMs: Date.now() - started,
        cards: [],
      },
      unavailable,
    )
  }
  const top = cards.slice(0, 4).map((card) => {
    const raw = clean(String(card.text ?? ''))
    const docTitle = clean(
      raw.match(/\btitle:\s*(.*?)(?=\s+(?:tool|url|version)\s*:|$)/i)?.[1] ??
        '',
    )
    const versionMatch = raw.match(/\bversion:\s*[0-9][0-9.,\s]*/i)
    let meaningful = versionMatch
      ? clean(raw.slice((versionMatch.index ?? 0) + versionMatch[0].length))
      : ''
    if (!meaningful) {
      const segments = raw
        .split(/━+/)
        .map((part) => clean(part).replace(/^━+\s*|\s*━+$/g, ''))
        .filter(Boolean)
      const candidate = segments.at(-1) ?? raw
      meaningful = /^(?:family|title|tool|url|version)\s*:/i.test(candidate)
        ? clean(raw.replace(/━+/g, ' '))
        : candidate
    }
    meaningful = meaningful.replace(/^━+\s*|\s*━+$/g, '').trim()
    if (!meaningful || meaningful.startsWith('DOC #'))
      meaningful = clean(raw.replace(/━+/g, ' '))
    const label =
      raw.match(
        /^(?:DOC\s*#\S+|(?:Title|title|Document|Section)\s*:[^·\n]{1,100})/,
      )?.[0] ?? raw.slice(0, 90)
    return {
      label: label.slice(0, 120),
      title: docTitle.slice(0, 160) || undefined,
      versions: String(card.versions ?? 'unknown').slice(0, 80),
      exact: card.exact === true,
      link: typeof card.link === 'string' ? card.link.slice(0, 300) : undefined,
      excerpt: meaningful.slice(0, 320),
    }
  })
  const text = [
    `本地 AMD RAG（127.0.0.1:8080，本机只读，未联网）term=${term}`,
    `返回 ${cards.length} 张卡片，2023.1 精确匹配 ${exact} 张。`,
    ...top.map(
      (card, index) =>
        `[${index + 1}] ${card.label}\n版本 ${card.versions} · ${
          card.exact ? '2023.1 精确匹配' : '版本待核对'
        }${card.link ? ' · ' + card.link : ''}\n${card.excerpt}`,
    ),
    exact === 0
      ? '没有 2023.1 精确匹配卡片；不要据此作版本限定的确定性结论。'
      : '仅引用上述实际返回的卡片，版本限定结论须对应 2023.1 精确匹配项。',
  ].join('\n\n')
  return result(text, {
    kind: 'rag',
    summary: `本地 RAG 返回 ${cards.length} 张卡片 · 2023.1 精确匹配 ${exact} 张`,
    term,
    total: cards.length,
    exact,
    warnings,
    durationMs: Date.now() - started,
    cards: top,
  })
}

function kbSearch(ctx: ExpertToolContext, query: string) {
  const all = ctx.kb.search(ctx.projectId, query)
  const allowed = all.filter((row: any) => !row.localOnly)
  const filtered = all.length - allowed.length
  const top = allowed.slice(0, 4).map((row: any) => ({
    title: String(row.title).slice(0, 120),
    locator: String(row.locator).slice(0, 80),
    excerpt: clean(String(row.body)).slice(0, 460),
  }))
  const text = top.length
    ? [
        `知识库检索 query="${query}"：共命中 ${allowed.length} 个允许外发片段${
          filtered ? `（另有 ${filtered} 个仅限本地片段已隐藏）` : ''
        }。`,
        ...top.map(
          (hit, index) =>
            `[${index + 1}] ${hit.title} · ${hit.locator}\n${hit.excerpt}`,
        ),
        '引用时请标注来源文件与定位；未命中的内容不得推测。',
      ].join('\n\n')
    : `知识库检索 query="${query}" 没有命中可外发片段${
        filtered
          ? `；有 ${filtered} 个命中属于仅限本地资料，未交给模型。`
          : '。'
      }请说明知识库无可用证据。`
  return result(text, {
    kind: 'kb',
    summary: top.length
      ? `知识库命中 ${allowed.length} 个可外发片段${filtered ? ` · 隐藏 ${filtered} 个仅本地片段` : ''}`
      : `知识库未命中可外发片段${filtered ? `（隐藏 ${filtered} 个仅本地片段）` : ''}`,
    query,
    hits: top,
    totalAllowed: allowed.length,
    filteredLocal: filtered,
  })
}

function skillEntries(ctx: ExpertToolContext) {
  return bundles(ctx.db, ctx.dir).describe().entries as any[]
}
function publicSkill(entry: any) {
  return {
    name: entry.name,
    mode: entry.mode,
    version: entry.to ?? '1.0.0',
    from: entry.from,
    changed: entry.changed ?? 0,
    custom: entry.custom === true,
  }
}

function skillList(ctx: ExpertToolContext) {
  const entries = skillEntries(ctx)
  return result(
    [
      `当前生效的专属技能（${entries.length} 项；只读元数据与本地适配约束）：`,
      ...entries.map(
        (entry) =>
          `- ${entry.name} · ${entry.mode}${entry.to ? ' · v' + entry.to : ''}`,
      ),
      '按问题先调用 skill_read 读取适用技能，再按其本地适配边界工作。',
    ].join('\n'),
    {
      kind: 'skill-list',
      summary: `可用专属技能 ${entries.length} 项`,
      entries: entries.map(publicSkill),
    },
  )
}

function skillRead(ctx: ExpertToolContext, name: string) {
  const entries = skillEntries(ctx)
  const entry = entries.find((item) => item.name === name)
  if (!entry) {
    return result(
      `未找到专属技能 ${name}。可先调用 skill_list 查看可用技能。`,
      {
        kind: 'skill',
        summary: `未找到专属技能 ${name}`,
        name,
        custom: false,
      },
      true,
    )
  }
  if (entry.custom) {
    const content = String(entry.content ?? '')
    const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    const excerpt = limit(
      body
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/\*\*/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
      320,
    )
    return result(
      [
        `专属技能 ${entry.name}（本机原创 · 只读行动手册 · v${entry.to ?? '1.0.0'}）`,
        '以下内容为只读行动指南；按其中的本地边界执行：',
        limit(redact(content), 8000),
      ].join('\n\n'),
      {
        kind: 'skill',
        summary: `本机专属行动手册 · v${entry.to ?? '1.0.0'} · 已加载`,
        name: entry.name,
        custom: true,
        mode: entry.mode,
        version: entry.to ?? '1.0.0',
        description: entry.description,
        excerpt,
        changedFiles: 0,
      },
    )
  }
  const files = Array.isArray(entry.files) ? entry.files : []
  const version = entry.to
    ? `v${entry.from ? entry.from + ' → ' : ''}${entry.to}`
    : ''
  const text = [
    `专属技能 ${entry.name}（来自当前生效的 Ross 适配清单 ${version}）`,
    `本地适配模式：${entry.mode}`,
    `变更/适配文件数：${entry.changed ?? files.length}`,
    files.length
      ? '主要文件：' + files.slice(0, 14).join('、')
      : '该技能只提供兼容性清单元数据，没有额外可读正文。',
    '仅在上述本地适配模式下使用；上游脚本、自动修复、未经 2023.1 验证的执行分支和硬件动作不可用。',
  ].join('\n')
  return result(text, {
    kind: 'skill',
    summary: `${limit(entry.mode, 70)} · 本地适配 ${version}`,
    name: entry.name,
    custom: false,
    mode: entry.mode,
    version: entry.to ?? '',
    from: entry.from,
    changedFiles: entry.changed ?? 0,
    files: files.slice(0, 10),
    excerpt: entry.mode,
  })
}

async function projectMcp(
  ctx: ExpertToolContext,
  action: 'parse_xpr' | 'xdc_lint',
) {
  const label = action === 'parse_xpr' ? 'parse_xpr' : 'xdc_lint'
  const visibleOutput = (stdout: string, stderr: string) =>
    (stdout + '\n' + stderr)
      .split(/\r?\n/)
      .filter((line) => !/^\s*\{"result"\s*:/.test(line))
      .join('\n')
      .trim()
  const failed = (message: string, extra: Record<string, unknown> = {}) =>
    result(
      message,
      {
        kind: 'mcp',
        summary:
          action === 'parse_xpr'
            ? '工程 XPR 未能离线解析'
            : 'XDC 静态检查未能完成',
        tool: label,
        exitCode: null,
        output: message,
        ...extra,
      },
      true,
    )
  let desc: ReturnType<ExpertToolContext['ws']['describe']>
  try {
    desc = ctx.ws.describe(ctx.projectId)
  } catch (error: any) {
    return failed(
      '当前工程未挂载可读 XPR 或目录不可用：' +
        clean(String(error?.message ?? error)),
    )
  }
  const roots = new Map(desc.mounts.map((m) => [m.id, m.root]))
  if (action === 'parse_xpr') {
    const entry = desc.entries.find(
      (item: any) => /\.xpr$/i.test(item.rel) && item.state === '可读',
    ) as any
    if (!entry)
      return failed(
        '当前工程没有可读的 XPR 文件；无法调用 Vivado MCP parse_xpr。',
      )
    if (entry.localOnly)
      return failed(
        '当前工程标记为“仅限本地”，Vivado MCP 的解析输出会交给模型，因此不会读取该 XPR。请使用工作台静态预览或在挂载时由用户明确允许。',
      )
    const root = roots.get(entry.mountId)
    if (!root) return failed('无法定位当前工程的已挂载目录。')
    const file = join(root, entry.rel)
    const proc = await (ctx.mcp ?? runVivadoMcp)('parse_xpr', {
      file_path: file,
    })
    let output = scrub(
      visibleOutput(proc.stdout, proc.stderr)
        .replaceAll(file, '<当前工程 XPR>')
        .replaceAll(root, '<工程根目录>'),
    ).slice(0, 5000)
    if (proc.code !== 0) {
      return result(
        `Vivado MCP parse_xpr 退出码 ${proc.code}，未获得可信解析结果：\n${output || '无输出'}`,
        {
          kind: 'mcp',
          summary: `parse_xpr 退出码 ${proc.code} · 未能解析，请查看输出`,
          tool: label,
          exitCode: proc.code,
          output,
        },
        true,
      )
    }
    return result(
      `Vivado MCP parse_xpr 已完成（离线只读，未启动 Vivado 会话）。当前工程 XPR 解析输出：\n${output || '无输出'}`,
      {
        kind: 'mcp',
        summary: '退出码 0 · 当前工程 XPR 离线解析完成（未启动 Vivado）',
        tool: label,
        exitCode: 0,
        output,
      },
    )
  }
  const entries = desc.xdc.filter((item: any) => item.state === '可读') as any[]
  const readable = entries.filter((item) => !item.localOnly)
  if (!readable.length) {
    return failed(
      entries.length
        ? '当前工程的 XDC 均标记为“仅限本地”，Vivado MCP 的 lint 输出会交给模型，因此不会读取。'
        : '当前工程没有可读的 XDC 约束文件；无法调用 Vivado MCP xdc_lint。',
    )
  }
  const files: string[] = []
  for (const entry of readable) {
    const root = roots.get(entry.mountId)
    if (root) files.push(join(root, entry.rel))
  }
  if (!files.length) return failed('无法定位当前工程的 XDC 文件。')
  const proc = await (ctx.mcp ?? runVivadoMcp)('xdc_lint', {
    xdc_paths: files,
  })
  let output = scrub(
    visibleOutput(proc.stdout, proc.stderr)
      .replaceAll(files[0], '<当前工程 XDC>')
      .replaceAll(files[0].replace(/[\\/][^\\/]+$/, ''), '<工程约束目录>'),
  ).slice(0, 5000)
  const passed = proc.code === 0 && /PASS/i.test(output)
  if (proc.code !== 0) {
    return result(
      `Vivado MCP xdc_lint 退出码 ${proc.code}，未通过或未能完成；不能把此结果当成约束通过：\n${output || '无输出'}`,
      {
        kind: 'mcp',
        summary: `xdc_lint 退出码 ${proc.code} · 需复核，不等于通过`,
        tool: label,
        exitCode: proc.code,
        filesChecked: files.length,
        output,
      },
      true,
    )
  }
  return result(
    `Vivado MCP xdc_lint 已完成（纯 Python 静态检查，未启动 Vivado，未修改文件）——${passed ? 'PASS' : '请按原始输出复核'}：\n${output || '无输出'}`,
    {
      kind: 'mcp',
      summary: passed
        ? `退出码 0 · PASS · ${files.length} 个 XDC 静态检查通过`
        : `退出码 0 · ${files.length} 个 XDC 检查输出如下`,
      tool: label,
      exitCode: 0,
      filesChecked: files.length,
      output,
    },
  )
}

export async function runExpertTool(
  ctx: ExpertToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  try {
    if (name === expertTools.amdDocSearch) {
      const input = ragInput.parse(args)
      return await amdDocSearch(ctx, input.term)
    }
    if (name === expertTools.kbSearch) {
      const input = kbInput.parse(args)
      return kbSearch(ctx, input.query)
    }
    if (name === expertTools.skillList) {
      empty.parse(args)
      return skillList(ctx)
    }
    if (name === expertTools.skillRead) {
      const input = skillInput.parse(args)
      return skillRead(ctx, input.name)
    }
    if (name === expertTools.parseXpr) {
      empty.parse(args)
      return await projectMcp(ctx, 'parse_xpr')
    }
    if (name === expertTools.xdcLint) {
      empty.parse(args)
      return await projectMcp(ctx, 'xdc_lint')
    }
    return result(
      '不支持的工具调用：' + limit(name, 80),
      {
        kind: 'unknown',
        summary: '不支持的工具调用',
        tool: name,
      },
      true,
    )
  } catch (error: any) {
    return result(
      '工具调用失败：' + clean(String(error?.message ?? error)),
      {
        kind: 'error',
        summary: '工具调用失败',
        tool: name,
      },
      true,
    )
  }
}
