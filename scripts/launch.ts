import { issue } from '../apps/server/src/access.ts'
const port = Number(process.env.FPE_PORT ?? 4181)
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw Error('invalid port')
console.log(
  'http://127.0.0.1:' +
    port +
    '/#launch=' +
    issue(process.env.FPE_DATA ?? 'D:/fpe-data'),
)
