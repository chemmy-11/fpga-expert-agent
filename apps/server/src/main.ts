import { app } from './app.ts'
import { mockPath } from '../../../packages/db/src/index.ts'
if (!process.argv.includes('--mock')) throw Error('Only mock mode is available')
const server = app(mockPath)
const url = await server.listen({
  host: '127.0.0.1',
  port: Number(process.env.FPE_PORT ?? 4180),
})
console.log('FPGA Expert Agent · MOCK · ' + url)
process.once('SIGINT', () => void server.close())
process.once('SIGTERM', () => void server.close())
