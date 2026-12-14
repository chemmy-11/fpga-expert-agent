import { createInterface } from 'node:readline'
// The process receives only the already approved, immutable snapshot.
const tool = {
  name: 'project_get',
  description: 'Read the attached Vivado XPR snapshot. No paths or arguments.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}
for await (const line of createInterface({ input: process.stdin })) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    continue
  }
  const { id, method, params } = msg
  if (id === undefined) continue
  let result
  if (method === 'initialize')
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'expert_project', version: '1.0.0' },
    }
  if (method === 'ping') result = {}
  if (method === 'tools/list') result = { tools: [tool] }
  if (method === 'tools/call') {
    const ok =
      params.name === tool.name &&
      Object.keys(params.arguments ?? {}).length === 0 &&
      process.env.FPE_SNAPSHOT
    result = {
      isError: !ok,
      content: [
        {
          type: 'text',
          text: ok
            ? process.env.FPE_SNAPSHOT
            : 'No approved snapshot or invalid request',
        },
      ],
    }
  }
  console.log(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      ...(result
        ? { result }
        : { error: { code: -32601, message: 'Unsupported' } }),
    }),
  )
}
