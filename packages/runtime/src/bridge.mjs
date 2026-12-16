import { createInterface } from 'node:readline'

// One stdio bridge process per MCP surface. expert_project reads only the
// approved snapshot. expert_kb / expert_vivado forward the fixed read-only
// tool schemas to the per-turn loopback gateway; the gateway revalidates names,
// arguments and session permissions before touching any server domain logic.
const surface = process.env.FPE_BRIDGE_SURFACE || 'expert_project'
const toolUrl = process.env.FPE_TOOL_URL || ''
const toolToken = process.env.FPE_TOOL_TOKEN || ''
const empty = { type: 'object', properties: {}, additionalProperties: false }
const projectTool = {
  name: 'project_get',
  description: 'Read the attached Vivado XPR snapshot. No paths or arguments.',
  inputSchema: empty,
}
const kbTools = [
  {
    name: 'amd_doc_search',
    description:
      'Search the local AMD/Xilinx Vivado 2023.1 RAG index with one fixed public tool term. Returns local doc cards with versions and links; never accesses the internet.',
    inputSchema: {
      type: 'object',
      properties: {
        term: {
          type: 'string',
          enum: [
            'report_timing_summary',
            'report_cdc',
            'report_drc',
            'create_clock',
            'set_input_delay',
            'UG903',
            'UG906',
            'UG949',
            'report_clocks',
            'check_timing',
          ],
        },
      },
      required: ['term'],
      additionalProperties: false,
    },
  },
  {
    name: 'kb_search',
    description:
      'Search the current project/personal knowledge base. Only non-local-only sources are returned, with title, locator and snippet.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1, maxLength: 100 } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'skill_list',
    description:
      'List the active locally adapted FPGA skills and the local read-only review playbook.',
    inputSchema: empty,
  },
  {
    name: 'skill_read',
    description:
      'Read one active skill by name. Local custom skills return their full read-only playbook; Ross skills return their local adaptation constraints and metadata.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', minLength: 2, maxLength: 80 } },
      required: ['name'],
      additionalProperties: false,
    },
  },
]
const vivadoTools = [
  {
    name: 'parse_xpr',
    description:
      'Offline read-only Vivado MCP parse of the current mounted project XPR. No arguments. Does not open a Vivado session.',
    inputSchema: empty,
  },
  {
    name: 'xdc_lint',
    description:
      'Read-only static XDC lint via the local Vivado MCP for readable constraints of the current mounted project. No arguments. Does not modify files or launch Vivado.',
    inputSchema: empty,
  },
]
const hostTool =
  surface === 'expert_kb'
    ? 'expert_kb'
    : surface === 'expert_project'
      ? 'expert_project'
      : 'expert_vivado'
const tools =
  surface === 'expert_kb'
    ? kbTools
    : surface === 'expert_vivado'
      ? vivadoTools
      : [projectTool]
const fullName = (name) => `mcp__${hostTool}__${name}`
const reply = (id, result) =>
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))

async function remote(name, args) {
  if (!toolUrl || !toolToken)
    return {
      isError: true,
      content: [{ type: 'text', text: '本轮工具网关不可用。' }],
    }
  try {
    const response = await fetch(toolUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(55000),
      headers: {
        Authorization: 'Bearer ' + toolToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: fullName(name), args }),
    })
    if (!response.ok) throw Error('HTTP ' + response.status)
    const data = await response.json()
    if (!data || !Array.isArray(data.content)) throw Error('bad result')
    return {
      ...(data.isError ? { isError: true } : {}),
      content: data.content,
      ...(data.structuredContent && typeof data.structuredContent === 'object'
        ? { structuredContent: data.structuredContent }
        : {}),
    }
  } catch {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: '本机工具调用失败或超时；未获得可引用的工具结果，请说明缺口。',
        },
      ],
    }
  }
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
      serverInfo: {
        name: surface,
        version: '1.1.1',
      },
    }
  if (method === 'ping') result = {}
  if (method === 'tools/list') result = { tools }
  if (method === 'tools/call') {
    if (
      params.name &&
      tools.some((tool) => tool.name === params.name) &&
      params.arguments &&
      typeof params.arguments === 'object' &&
      !Array.isArray(params.arguments)
    ) {
      result = await remote(params.name, params.arguments)
    } else {
      result = {
        isError: true,
        content: [{ type: 'text', text: '未知工具或无效参数。' }],
      }
    }
  }
  if (result !== undefined) reply(id, result)
  else
    console.log(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Unsupported' },
      }),
    )
}
