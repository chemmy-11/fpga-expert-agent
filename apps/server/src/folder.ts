import { spawn } from 'node:child_process'
import { WorkspaceError } from './workspace.ts'

export type PickDirectory = () => Promise<string | null | undefined>

export const PICK_DIRECTORY_TIMEOUT_MS = 5 * 60 * 1000

const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  'Add-Type -AssemblyName System.Windows.Forms',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$dialog.Description = '选择 FPGA 工程根目录'",
  '$dialog.ShowNewFolderButton = $true',
  'try {',
  '  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {',
  '    $bytes = [System.Text.Encoding]::UTF8.GetBytes($dialog.SelectedPath)',
  '    $stdout = [Console]::OpenStandardOutput()',
  '    $stdout.Write($bytes, 0, $bytes.Length)',
  '    $stdout.Flush()',
  '  }',
  '} finally {',
  '  $dialog.Dispose()',
  '}',
].join('\n')

let dialogOpen = false

function openDialog(): Promise<string | null> {
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          encoded,
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    } catch {
      reject(
        new WorkspaceError('无法启动系统文件夹选择窗口，请手动填写工程根目录'),
      )
      return
    }
    const out: Buffer[] = []
    let settled = false
    const finish = (action: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      action()
    }
    const timer = setTimeout(() => {
      if (settled) return
      try {
        child.kill()
      } catch {}
      finish(() =>
        reject(
          new WorkspaceError(
            '系统文件夹选择窗口等待超时，请重试或手动填写工程根目录',
            504,
          ),
        ),
      )
    }, PICK_DIRECTORY_TIMEOUT_MS)
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
    // Drain progress/CLIXML noise from PowerShell; the exit code is the signal.
    child.stderr?.resume()
    child.once('error', () =>
      finish(() =>
        reject(
          new WorkspaceError(
            '无法启动系统文件夹选择窗口，请手动填写工程根目录',
          ),
        ),
      ),
    )
    child.once('close', (code) => {
      // Windows PowerShell may emit benign CLIXML progress records on stderr
      // when its first module loads. A zero exit is a completed dialog
      // (including the normal Cancel path); only a non-zero exit is failure.
      if (code !== 0)
        return finish(() =>
          reject(
            new WorkspaceError(
              '系统文件夹选择窗口异常退出，请重试或手动填写工程根目录',
            ),
          ),
        )
      const output = Buffer.concat(out)
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .replace(/[\r\n]+$/, '')
      finish(() => resolve(output.length > 0 ? output : null))
    })
  })
}

export async function pickDirectoryDialog(): Promise<string | null> {
  if (process.platform !== 'win32')
    throw new WorkspaceError(
      '仅 Windows 支持系统文件夹选择，请手动填写工程根目录',
    )
  if (dialogOpen)
    throw new WorkspaceError('文件夹选择窗口已打开，请先完成当前选择', 409)
  dialogOpen = true
  try {
    return await openDialog()
  } finally {
    dialogOpen = false
  }
}

export function createDirectoryPicker(injected?: PickDirectory): PickDirectory {
  let busy = false
  return async () => {
    if (busy)
      throw new WorkspaceError('文件夹选择窗口已打开，请先完成当前选择', 409)
    busy = true
    try {
      const result = await (injected ?? pickDirectoryDialog)()
      return result ?? null
    } finally {
      busy = false
    }
  }
}
