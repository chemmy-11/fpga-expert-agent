import type { Finding } from './verify.ts'
export function report(key: string, s: string): Finding {
  const file = 'w/project_13/out/' + key + '.rpt'
  const rows = s.split(/\r?\n/)
  const at = (r: RegExp) => rows.findIndex((x) => r.test(x)) + 1
  const entry = (
    verdict: Finding['verdict'],
    reason: string,
    line = 1,
  ): Finding => ({ key, file, line: line || 1, reason, verdict })
  const bad = at(/^\s*(?:ERROR:|FATAL:|\[ERROR\])/i)
  if (bad) return entry('fail', '报告包含执行错误', bad)
  if (s.trim().length < 100) return entry('insufficient', '缺少报告正文')
  if (
    /Tool Version\s*:/.test(s) &&
    (!/Vivado v\.?2023\.1 .*Build 3865809/.test(s) ||
      !/Design\s*:\s*aurora_mem_bridge\b/.test(s) ||
      !/Device\s*:\s*xcku060-ffva1156/.test(s) ||
      !/Design State\s*:\s*(?:Physopt postRoute|Routed)\b/i.test(s))
  )
    return entry('insufficient', '工具、设计、器件或阶段不符')
  if (key === 'route') {
    const count = (r: RegExp) => Number(s.match(r)?.[1])
    const n = count(/# of routable nets[. :]+(\d+)/i),
      r = count(/# of fully routed nets[. :]+(\d+)/i),
      e = count(/# of nets with routing errors[. :]+(\d+)/i)
    if (!(n > 0 && Number.isInteger(r) && Number.isInteger(e)))
      return entry('insufficient', '布线计数不完整')
    return entry(
      n === r && e === 0 ? 'pass' : 'fail',
      '完整布线 ' + r + ' / ' + n + '，路由错误 ' + e,
      at(/# of routable nets/i),
    )
  }
  if (key === 'check') {
    const counts = new Map<string, number>()
    for (const [, name, value] of s.matchAll(/checking (\w+) \((\d+)\)/g)) {
      if (counts.has(name) && counts.get(name) !== Number(value))
        return entry('insufficient', '约束检查计数矛盾')
      counts.set(name, Number(value))
    }
    const required =
      'no_clock constant_clock pulse_width_clock unconstrained_internal_endpoints no_input_delay no_output_delay multiple_clock generated_clocks loops partial_input_delay partial_output_delay latch_loops'.split(
        ' ',
      )
    if (required.some((k) => !counts.has(k)))
      return entry('insufficient', '缺少完整的 check_timing 检查')
    const gaps = [...counts].filter(([, n]) => n > 0)
    if (!gaps.length)
      return entry('pass', '12 项覆盖检查均为零', at(/checking no_clock/))
    const hard = gaps.some(
      ([k]) => !['no_input_delay', 'no_output_delay'].includes(k),
    )
    return entry(
      hard ? 'fail' : 'pending_manual',
      gaps.map(([k, n]) => k + ' ' + n).join('，') +
        '。核对每个端口的适用约束和例外',
      at(/checking \w+ \([1-9]/),
    )
  }
  if (key === 'rpt_impl_clocks') {
    if (!at(/Clock\s+Period\(ns\).*Waveform/))
      return entry('insufficient', '缺少时钟表')
    const clocks = [...s.matchAll(/^(\S+)\s+([\d.]+)\s+\{/gm)]
    for (const [name, period] of Object.entries({
      eth_rxc: 8,
      gt_refclk: 6.4,
      init_clk: 10,
    })) {
      const clock = clocks.filter((m) => m[1] === name)
      if (clock.length !== 1)
        return entry('insufficient', '未找到唯一主时钟 ' + name)
      if (Number(clock[0][2]) !== period)
        return entry('fail', name + ' 周期不匹配')
    }
    return entry(
      'pass',
      '核对 3 个 XDC 主时钟，时钟表共 ' + clocks.length + ' 行',
      at(/^eth_rxc\s/),
    )
  }
  if (key === 'rpt_impl_util') {
    const cells = [
      ...s.matchAll(
        /^\|\s*(CLB LUTs|CLB Registers|Block RAM Tile|DSPs)\s*\|\s*([\d.]+)\s*\|[^\r\n]+\|\s*([\d.]+)\s*\|\s*$/gm,
      ),
    ]
    const used = new Map(cells.map((m) => [m[1], m[2]]))
    if (used.size !== 4) return entry('insufficient', '资源表缺项')
    return entry(
      cells.some((c) => Number(c[3]) > 100) ? 'fail' : 'pass',
      [...used].map((c) => c.join(' ')).join('，'),
      at(/\| CLB LUTs/),
    )
  }
  if (key === 'drc' || key === 'cdc') {
    const fatal = at(
      /^\s*(?:\|\s*)?(?:\S+\s*\|\s*)?(?:Critical(?: Warning)?|Error)\s*(?:\||:)|^\s*(?:CRITICAL WARNING|ERROR):/i,
    )
    if (fatal) return entry('fail', '存在未经匹配的严重项', fatal)
    if (
      key === 'cdc' &&
      (!/report_cdc\s+.*-details/.test(s) || !/\bCDC-\d+\b|0 CDC/i.test(s))
    )
      return entry('insufficient', '缺少 CDC 详细实例或零问题证明')
    if (key === 'drc' && !/DRC.*(?:Violations|checks)|Violations.*DRC/i.test(s))
      return entry('insufficient', '缺少 DRC 检查范围')
    return entry(
      'pending_manual',
      '核对完整实例、范围与例外。未核实前禁止签收',
      at(/(?:violations|CDC-\d+)/i),
    )
  }
  return entry('insufficient', '未知判据')
}
