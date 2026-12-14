import { app } from './app.ts'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { verify } from '../../../packages/runtime/src/index.ts'

verify()
let key = process.env.OPENCODE_GO_API_KEY
delete process.env.OPENCODE_GO_API_KEY
if (!key && process.stdin.isTTY) {
  process.stdin.setRawMode(true)
  process.stdout.write('OpenCode Go API key (hidden): ')
  key = await new Promise<string>((resolve) => {
    let input = ''
    const read = (bytes: Buffer) => {
      for (const c of String(bytes)) {
        if (c === '\x03') process.exit(1)
        if (c === '\r' || c === '\n') {
          process.stdin.off('data', read)
          resolve(input.trim())
          return
        }
        if (c === '\x7f' || c === '\b') input = input.slice(0, -1)
        else input += c
      }
    }
    process.stdin.on('data', read)
  })
  process.stdin.setRawMode(false)
  process.stdin.pause()
  console.log()
}
if (!key) throw Error('OPENCODE_GO_API_KEY required')
const dir = resolve(process.env.FPE_DATA ?? 'D:/fpe-data')
mkdirSync(join(dir, 'app'), { recursive: true })
const lock = new Database(join(dir, 'app/lock.sqlite'), { timeout: 0 })
lock.exec('BEGIN EXCLUSIVE')
const route = {
  key,
  model: 'deepseek-v4.1-flash',
  endpoint: 'https://opencode.ai/inference/go/openai/v1',
}
const api = app(join(dir, 'app/workbench.sqlite'), { dir, route })
api.addHook('onClose', async () => {
  lock.close()
})
const url = await api.listen({
  host: '127.0.0.1',
  port: Number(process.env.FPE_PORT ?? 4181),
})
console.log('FPGA Expert Agent · DSH · ' + url)
process.once('SIGINT', () => void api.close())
process.once('SIGTERM', () => void api.close())
