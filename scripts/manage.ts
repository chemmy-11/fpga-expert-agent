import { openDatabase, info, mockPath } from '../packages/db/src/index.ts'
import { verify } from '../packages/runtime/src/index.ts'
function dshStatus() {
  try {
    return {
      version: '0.3.0-rc.1',
      digest: verify(),
      environmentKey: Boolean(process.env.OPENCODE_GO_API_KEY),
    }
  } catch {
    return {
      disabled: true,
      reason: '检查 Node 版本、runtime/dsh 依赖和模板摘要',
    }
  }
}
const migrate = process.argv[2] === 'migrate'
const db = openDatabase(migrate ? mockPath : ':memory:')
console.log({
  node: process.version,
  baseline: process.version === 'v24.24.0',
  ...info(db),
  database: migrate ? mockPath : 'memory',
  runtime: 'mock',
  dsh: dshStatus(),
  vivado: 'disabled',
  hardware: 'disabled',
})
db.close()
