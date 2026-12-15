import { createHash } from 'node:crypto'
import {
  existsSync,
  statfsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  realpathSync,
  lstatSync,
  renameSync,
} from 'node:fs'
import { join, dirname, basename, resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { finished } from 'node:stream/promises'
import { hostname } from 'node:os'
export const sha = (data: Buffer | string) =>
  createHash('sha256').update(data).digest('hex')
export const digest = (path: string) => sha(readFileSync(path))
const lock: Record<string, string> = JSON.parse(
  readFileSync(new URL('../prj13.lock.json', import.meta.url), 'utf8'),
)
const bin = 'D:/Xilinx/Vivado/2023.1/bin'
const base = 'D:/FPGA/prj'
export type Recipe = 'arb3' | 'dcp'
export const recipeHash = sha(
  readFileSync(new URL('./recipe.ts', import.meta.url)),
)
export function inputs(recipe: Recipe) {
  if (recipe !== 'arb3' && recipe !== 'dcp') throw Error('unknown recipe')
  const files = Object.entries(lock).filter(([p]) =>
    recipe === 'arb3'
      ? /\/sim\/|\/rtl\/axi_arb_3to1\.v$/.test(p)
      : !p.includes('/sim/'),
  )
  if (
    (recipe === 'arb3' && files.length !== 3) ||
    (recipe === 'dcp' && files.length !== 55)
  )
    throw Error('invalid lock')
  return Object.fromEntries(files)
}
function checked(path: string, expected: string) {
  const p = resolve(path)
  if (
    realpathSync.native(p).toLowerCase() !== p.toLowerCase() ||
    !lstatSync(p).isFile()
  )
    throw Error('input path changed')
  const data = readFileSync(p)
  if (sha(data) !== expected) throw Error('input changed: ' + basename(path))
  return data
}
export function snapshotInputs(recipe: Recipe, cache: string) {
  mkdirSync(cache, { recursive: true })
  for (const [rel, h] of Object.entries(inputs(recipe))) {
    const bytes = checked(join(base, rel), h),
      p = join(cache, h)
    if (!existsSync(p)) writeFileSync(p, bytes, { flag: 'wx', flush: true })
    checked(p, h)
  }
  for (const [rel, h] of Object.entries(inputs(recipe)))
    checked(join(base, rel), h)
}
export function freeze(recipe: Recipe, dir: string, cache?: string) {
  const files = inputs(recipe)
  const work = resolve(dir, 'w').replaceAll('\\', '/')
  if (!/^[A-Za-z]:\/[a-zA-Z0-9_./-]+$/.test(work) || work.length > 80)
    throw Error('require short ASCII job path')
  mkdirSync(work, { recursive: true })
  if (realpathSync.native(work).toLowerCase() !== resolve(work).toLowerCase())
    throw Error('unsafe job directory')
  const original = (rel: string, h: string) =>
    checked(cache ? join(cache, h) : join(base, rel), h)
  const mapping: Record<string, string> = {}
  const diff: string[] = []
  for (const [rel, expected] of Object.entries(files)) {
    let data: Buffer = original(rel, expected)
    if (rel.endsWith('.tcl')) {
      let count = 0
      let t = data
        .toString('utf8')
        .replace(
          /^set (P|P9|P10|proj)\s+D:\/FPGA\/prj\/(project_\d+)\s*$/gm,
          (old, k, p) => {
            count++
            const line = 'set ' + k + ' ' + work + '/' + p
            diff.push(rel + '\n- ' + old.trim() + '\n+ ' + line)
            return line + '\n'
          },
        )
      if (
        count !== (rel.endsWith('create_project.tcl') ? 3 : 1) ||
        /^[^#\r\n]*[A-Za-z]:[\\/]FPGA/im.test(t)
      )
        throw Error('unresolved script root')
      if (rel.endsWith('build_impl.tcl')) {
        const anchor = 'report_clocks -file'
        if (t.split(anchor).length !== 2) throw Error('report anchor')
        const reports = [
          'report_drc -file $proj/out/drc.rpt',
          'report_cdc -details -file $proj/out/cdc.rpt',
          'check_timing -verbose -file $proj/out/check.rpt',
          'report_route_status -file $proj/out/route.rpt',
        ].join('\n')
        diff.push(rel + '\n+ ' + reports)
        t = t.replace(anchor, reports + '\n' + anchor)
      }
      data = Buffer.from(t)
    }
    if (recipe === 'arb3' && rel.endsWith('arb3_tb.sv')) {
      // Single outstanding transaction per channel. Detect misrouting before a blocked master can time out.
      const guard = `
 integer fpe_lane;
 always @(posedge clk) if (rst_n) begin
   for(fpe_lane=0;fpe_lane<3;fpe_lane=fpe_lane+1) begin
     if(bvalid[fpe_lane] && (aw_cnt[fpe_lane] <= b_cnt[fpe_lane])) begin
       $display("[FPE_ROUTE] B lane=%0d AW=%0d B=%0d",fpe_lane,aw_cnt[fpe_lane],b_cnt[fpe_lane]);
       $display("ARB3_TB: FAIL");
       $finish;
     end
     if(rvalid[fpe_lane] && (ar_cnt[fpe_lane] <= r_cnt[fpe_lane])) begin
       $display("[FPE_ROUTE] R lane=%0d AR=%0d R=%0d",fpe_lane,ar_cnt[fpe_lane],r_cnt[fpe_lane]);
       $display("ARB3_TB: FAIL");
       $finish;
     end
   end
 end
 `
      const raw = data.toString('utf8')
      if (raw.split('endmodule').length !== 2) throw Error('monitor anchor')
      data = Buffer.from(raw.replace('endmodule', () => guard + 'endmodule'))
      diff.push(rel + ' + ' + guard)
    }
    const path = join(work, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data, { flag: 'wx' })
    mapping[rel] = sha(data)
  }
  for (const [rel, expected] of Object.entries(files)) original(rel, expected)
  const manifest = {
    recipe,
    recipeHash,
    files,
    mapping,
    diff,
    tool: 'Vivado 2023.1',
    part: 'xcku060-ffva1156-2-i',
    board: recipe === 'dcp' ? 'A' : undefined,
  }
  writeFileSync(join(dir, 'inputs.json'), JSON.stringify(manifest, null, 2), {
    flag: 'wx',
  })
  return manifest
}
export function busy() {
  const output = execFileSync(
    'C:/Windows/System32/tasklist.exe',
    ['/FO', 'CSV', '/NH'],
    { windowsHide: true },
  ).toString()
  if (!/\.exe"/i.test(output)) throw Error('process list unavailable')
  return /^"(?:vivado(?:_lab)?|xsim(?:k)?|xelab|xvlog|xsct|hw_server|openocd)\.exe"/im.test(
    output,
  )
}
export function atomic(path: string, value: unknown) {
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2), { flush: true })
  renameSync(path + '.tmp', path)
}
export function checkpoint(parent: string, expected: string, dir: string) {
  const id = basename(parent)
  if (!/^[a-f0-9]{16}$/.test(id) || !/^[a-f0-9]{64}$/.test(expected))
    throw Error('invalid checkpoint identity')
  const json = (name: string) =>
    JSON.parse(readFileSync(join(parent, name), 'utf8'))
  const m = json('inputs.json'),
    steps = json('steps.json')
  if (
    m.recipe !== 'dcp' ||
    JSON.stringify(m.files) !== JSON.stringify(inputs('dcp')) ||
    json('checkpoint.json').sha !== expected ||
    json('owner.json').id !== id
  )
    throw Error('checkpoint identity mismatch')
  for (const rel of Object.keys(inputs('dcp')))
    checked(join(parent, 'w', rel), m.mapping[rel])
  const logs: Record<string, string> = {}
  for (const [i, name] of ['create_project', 'build_synth_only'].entries()) {
    const step = steps[i]
    if (step.name !== name || step.code !== 0)
      throw Error('invalid parent stage')
    const log = checked(join(parent, name + '.log'), step.hash)
    if (!log.includes(i ? 'SYNTH_ONLY_DONE' : 'CREATE_DONE:'))
      throw Error('incomplete parent stage')
    logs[name] = step.hash
    writeFileSync(join(dir, name + '.log'), log, { flag: 'wx' })
  }
  const rel = 'w/project_13/scripts/pre_impl_debug.dcp'
  writeFileSync(join(dir, rel), checked(join(parent, rel), expected), {
    flag: 'wx',
    flush: true,
  })
  atomic(join(dir, 'checkpoint.json'), {
    sha: expected,
    parent: id,
    logs,
    inputs: digest(join(parent, 'inputs.json')),
  })
}
export async function execute(
  dir: string,
  recipe: Recipe,
  report: (s: string) => void,
  cancel: () => boolean,
  cache?: string,
  resume?: { parent: string; sha: string },
) {
  const m = freeze(recipe, dir, cache),
    work = join(dir, 'w'),
    project = join(work, 'project_13')
  const env: NodeJS.ProcessEnv = {}
  for (const k of [
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'SystemDrive',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
    'PATHEXT',
    'OS',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'XILINXD_LICENSE_FILE',
    'LM_LICENSE_FILE',
    'USERNAME',
    'COMPUTERNAME',
  ])
    env[k] = process.env[k]
  const home = join(dir, 'home')
  mkdirSync(home)
  Object.assign(env, {
    TEMP: home,
    TMP: home,
    USERPROFILE: home,
    HOME: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XILINX_LOCAL_USER_DATA: home,
    PATH: 'C:\\Windows\\System32;C:\\Windows;' + bin,
    P13_BOARD: 'A',
    P12_SYNTH_JOBS: '2',
    P12_SKIP_XSA: '1',
  })
  const steps: any[] = []
  async function run(name: string, tool: string, args: string[], cwd: string) {
    if (cancel()) throw Error('cancelled')
    if (
      statfsSync(dir).bavail * statfsSync(dir).bsize <
      (recipe === 'dcp' ? 4e9 : 2e8)
    )
      throw Error('insufficient disk space')
    while (busy()) {
      report('blocked:' + name)
      await new Promise((resolve) => setTimeout(resolve, 5000))
      if (cancel()) throw Error('cancelled')
    }
    for (const [rel, expected] of Object.entries(m.mapping))
      checked(join(work, rel), expected)
    if (![tool, ...args].every((s) => /^[\w./:-]+$/.test(s)))
      throw Error('invalid recipe')
    report(name)
    const log = join(dir, name + '.log'),
      file = createWriteStream(log, { flags: 'wx' })
    const cmd = [bin + '/' + tool + '.bat', ...args].join(' ')
    const child = spawn(
      resolve('C:/Windows/System32/cmd.exe'),
      ['/d', '/c', join(bin, tool + '.bat'), ...args],
      { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const step = {
      name,
      commandSha: sha(cmd),
      pid: child.pid,
      time: new Date().toISOString(),
      command: cmd,
      host: hostname(),
      cwd,
      code: null as null | number,
      hash: '',
    }
    steps.push(step)
    atomic(join(dir, 'started.json'), steps)
    child.stdout.pipe(file, { end: false })
    child.stderr.pipe(file, { end: false })
    const [code] = await once(child, 'close')
    Object.assign(step, { ended: new Date().toISOString() })
    file.end()
    await finished(file)
    step.code = code
    step.hash = digest(log)
    atomic(join(dir, 'steps.json'), steps)
    const s = readFileSync(log, 'utf8')
    if (code !== 0 || /^\s*(?:ERROR:|FATAL:|\[ERROR\])/im.test(s))
      throw Error(name + ' failed, exit ' + code)
    if (cancel()) throw Error('cancelled')
    return s
  }
  if (recipe === 'arb3') {
    for (const tag of ['pos', 'neg']) {
      const cwd = join(dir, tag)
      mkdirSync(cwd)
      const dut =
        tag === 'pos' ? 'rtl/axi_arb_3to1.v' : 'sim/axi_arb_3to1_defect.v'
      await run(
        tag + '_compile',
        'xvlog',
        ['-sv', '../w/project_13/' + dut, '../w/project_13/sim/arb3_tb.sv'],
        cwd,
      )
      await run(
        tag + '_elab',
        'xelab',
        ['-debug', 'typical', 'arb3_tb', '-s', 'arb3_' + tag],
        cwd,
      )
      await run(tag + '_sim', 'xsim', ['arb3_' + tag, '-runall'], cwd)
    }
  } else {
    if (resume) checkpoint(join(dirname(dir), resume.parent), resume.sha, dir)
    for (const stage of resume
      ? ['build_impl']
      : ['create_project', 'build_synth_only', 'build_impl']) {
      if (stage === 'build_impl')
        checked(
          join(project, 'scripts/pre_impl_debug.dcp'),
          JSON.parse(readFileSync(join(dir, 'checkpoint.json'), 'utf8')).sha,
        )
      const s = await run(
        stage,
        'vivado',
        ['-mode', 'batch', '-notrace', '-source', 'scripts/' + stage + '.tcl'],
        project,
      )
      const marker =
        stage === 'create_project'
          ? 'CREATE_DONE:'
          : stage === 'build_synth_only'
            ? 'SYNTH_ONLY_DONE'
            : 'IMPL_BUILD_OK:'
      if (!s.includes(marker)) throw Error(stage + ' missing completion')
      if (stage === 'build_synth_only')
        atomic(join(dir, 'checkpoint.json'), {
          sha: digest(join(project, 'scripts/pre_impl_debug.dcp')),
        })
    }
  }
  return steps
}
