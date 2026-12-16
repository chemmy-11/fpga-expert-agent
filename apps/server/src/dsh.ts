import { issue } from './access.ts'
import { app } from './app.ts'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { verify } from '../../../packages/runtime/src/index.ts'
import {
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_ENDPOINT,
  DEEPSEEK_MODELS,
} from './providers.ts'

verify()
const offline = process.argv.includes('--offline')
const key = offline ? '' : (process.env.DEEPSEEK_API_KEY ?? '')
delete process.env.DEEPSEEK_API_KEY
delete process.env.OPENCODE_GO_API_KEY
const dir = resolve(process.env.FPE_DATA ?? 'D:/fpe-data')
mkdirSync(join(dir, 'app'), { recursive: true })
const lock = new Database(join(dir, 'app/lock.sqlite'), { timeout: 0 })
lock.exec('BEGIN EXCLUSIVE')
const route = {
  key: key ?? '',
  model: DEEPSEEK_DEFAULT_MODEL,
  endpoint: DEEPSEEK_ENDPOINT,
}
const port = Number(process.env.FPE_PORT ?? 4181)
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw Error('invalid port')
const api = app(join(dir, 'app/workbench.sqlite'), {
  dir,
  route,
  builtinModels: [...DEEPSEEK_MODELS],
  port,
  offline,
})
api.addHook('onClose', async () => {
  lock.close()
})
const url = await api.listen({
  host: '127.0.0.1',
  port,
})
console.log('FPGA Expert Agent · DSH · ' + url + '/#launch=' + issue(dir))
if (!offline && !key)
  console.log(
    '未配置 DeepSeek 官方密钥：启动无需输入密钥；可在启动前设置环境变量 DEEPSEEK_API_KEY，或直接在工作台左下角“设置”中添加并选择自定义模型供应商（凭据会保存在本机数据库，后续启动继续生效）。',
  )
process.once('SIGINT', () => void api.close())
process.once('SIGTERM', () => void api.close())
