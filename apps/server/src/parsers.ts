import { SaxesParser } from 'saxes'
type Attributes = Record<string, string>
type Entry = { line: number; attrs: Attributes }
type FileEntry = Entry & { properties: Entry[] }
type FileSet = Entry & { files: FileEntry[]; options: Entry[] }
export function parseXpr(xml: string) {
  const sets: FileSet[] = [],
    runs: Entry[] = [],
    options: Entry[] = []
  const elements: (Entry & { name: string; parent?: number; text?: string })[] =
    []
  const parents: number[] = []
  const outside: FileEntry[] = []
  const project: Attributes = {}
  let set: FileSet | undefined,
    file: FileEntry | undefined,
    depth = 0,
    version = ''
  const p = new SaxesParser()
  p.on('doctype', () => {
    throw Error('DTD')
  })
  p.on('comment', (s) => {
    version ||= s.match(/Product Version:\s*Vivado\s+v([\d.]+)/)?.[1] ?? ''
  })
  let line = 1
  p.on('opentagstart', () => {
    line = p.line
  })
  p.on('opentag', (tag) => {
    if (++depth > 128 || (depth === 1 && tag.name !== 'Project'))
      throw Error('XML')
    const attrs = tag.attributes
    const row = { attrs, line }
    if (elements.length >= 100000) throw Error('XML too large')
    parents.push(
      elements.push({ ...row, name: tag.name, parent: parents.at(-1) }) - 1,
    )
    switch (tag.name) {
      case 'Project':
        Object.assign(project, attrs)
        break
      case 'Run':
        runs.push(row)
        break
      case 'FileSet':
        set = { ...row, files: [], options: [] }
        sets.push(set)
        break
      case 'File':
        if (attrs.Path) {
          file = { ...row, properties: [] }
          ;(set?.files ?? outside).push(file)
        }
        break
      case 'Attr':
        file?.properties.push(row)
        break
      case 'Option':
        if (file) file.properties.push(row)
        else (set?.options ?? options).push(row)
        break
    }
  })
  const content = (s: string) => {
    const n = parents.at(-1)
    if (n !== undefined && s.trim())
      elements[n].text = (elements[n].text ?? '') + s
  }
  p.on('text', content)
  p.on('cdata', content)
  p.on('closetag', (tag) => {
    parents.pop()
    depth--
    if (tag.name === 'File') file = undefined
    if (tag.name === 'FileSet') set = undefined
  })
  p.write(xml).close()
  const current = runs.find(
    (r) => r.attrs.State === 'current' && r.attrs.SrcSet,
  )?.attrs
  const design =
    sets.find((s) => s.attrs.Name === (current?.SrcSet ?? 'sources_1')) ??
    sets.find((s) => s.attrs.Type === 'DesignSrcs')
  const part = options.find((o) => o.attrs.Name === 'Part')
  const top = design?.options.find((o) => o.attrs.Name === 'TopModule')
  const files = sets.flatMap((s) =>
    s.files.map((f) => ({ ...f, set: s.attrs.Name })),
  )
  files.push(...outside.map((f) => ({ ...f, set: '' })))
  return {
    elements,
    project,
    version,
    part: part?.attrs.Val ?? current?.Part,
    partLine: part?.line,
    top: top?.attrs.Val,
    topLine: top?.line,
    design: design?.attrs.Name,
    constraints:
      current?.ConstrsSet ??
      sets.find((s) => s.attrs.Type === 'Constrs')?.attrs.Name,
    sets,
    runs,
    options,
    files,
  }
}

// Lexical Tcl command boundaries. Substitutions are preserved as data.
export function parseXdc(source: string) {
  const commands: Array<{
    words: string[]
    name: string
    start: number
    end: number
    raw: string
    kind: string
    dynamic: boolean
    period?: number
    clock?: string
    targets: string[]
    property?: string
    value?: string
  }> = []
  const issues: string[] = []
  const s = source.replace(/\r\n?/g, '\n')
  let start = 0,
    line = 1,
    first = 1,
    comment = false
  const stack: string[] = []
  const words: string[] = []
  let word = -1
  function finish(i: number) {
    if (word !== -1) {
      words.push(s.slice(word, i).replace(/\\\n\s*/g, ' '))
      word = -1
    }
  }
  function emit(end: number) {
    finish(end)
    const tokens = words.splice(0)
    const raw = s.slice(start, end).trim()
    if (!raw || comment) return
    const flat = raw.replace(/\\\n\s*/g, ' ')
    const name = flat.split(/\s+/, 1)[0]
    const kind = /^create_(generated_)?clock$/.test(name)
      ? 'clock'
      : name === 'set_property'
        ? 'property'
        : /^set_(input|output)_delay$/.test(name)
          ? 'io'
          : /^set_(false_path|multicycle_path|max_delay|min_delay|clock_groups|bus_skew|disable_timing)$/.test(
                name,
              )
            ? 'exception'
            : /^set_(clock_|data_check|case_analysis)/.test(name)
              ? 'timing'
              : 'other'
    const period = flat.match(/\s-period\s+([\d.]+)(?:\s|$)/)?.[1]
    const clock = flat.match(/\s-name\s+(\{[^}]*\}|"[^"]*"|\S+)/)?.[1]
    const prop = flat.match(
      /^set_property\s+(?:-quiet\s+)?(\S+)\s+(\{[^}]*\}|"[^"]*"|\S+)/,
    )
    const targets = Array.from(
      flat.matchAll(/\[(?:get_\w+|current_design)\b(?:[^\[\]]|\[[^\]]*\])*\]/g),
      (m) => m[0],
    )
    const dynamic =
      kind === 'other' ||
      /\$|\[(?!get_\w+\b|current_design\b)/.test(flat) ||
      !!stack.length
    commands.push({
      words: tokens,
      name,
      start: first,
      end: line,
      raw,
      kind,
      dynamic,
      targets,
      clock,
      period: period ? Number(period) : undefined,
      property: prop?.[1],
      value: prop?.[2],
    })
  }
  for (let i = 0; i < s.length; i++) {
    const ch = s[i],
      close = stack.at(-1)
    if (!close && !comment) {
      if (/\s/.test(ch) || ch === ';') finish(i)
      else if (word === -1 && !(ch === '\\' && s[i + 1] === '\n')) word = i
    }
    if (ch === '\\' && i + 1 < s.length) {
      if (s[++i] === '\n') line++
      continue
    }
    if (!comment) {
      if (!close && ch === '#' && !s.slice(start, i).trim()) comment = true
      else if (ch === close) stack.pop()
      else if (close === '}') {
        if (ch === '{') stack.push('}')
      } else if (ch === '[') stack.push(']')
      else if (close !== '"' && ch === '"') stack.push('"')
      else if (
        close !== '"' &&
        ch === '{' &&
        (i === start || /\s/.test(s[i - 1]))
      )
        stack.push('}')
      else if (!close && (ch === ']' || ch === '}'))
        issues.push('L' + line + ' 括号不匹配')
    }
    if (!stack.length && (ch === '\n' || (!comment && ch === ';'))) {
      emit(i)
      start = i + 1
      comment = false
    }
    if (ch === '\n') line++
    if (start === i + 1) first = line
  }
  if (stack.length) issues.push('L' + first + ' 命令未闭合')
  emit(s.length)
  return { commands, issues }
}
