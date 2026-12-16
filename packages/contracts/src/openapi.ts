import { schemas } from './index.ts'
const response = (description: string, schema?: unknown) => ({
  description,
  ...(schema
    ? {
        content: {
          'application/json': {
            schema: { type: 'object', properties: { data: schema } },
          },
        },
      }
    : {}),
})
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name })
const objectId = (name: string) => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' },
})
function post(body: string, status: number) {
  return {
    parameters: ['Idempotency-Key', 'X-FPE', 'X-FPE-CSRF'].map((name) => ({
      in: 'header',
      name,
      required: true,
      schema:
        name === 'X-FPE'
          ? { type: 'string', enum: ['mock', 'local'] }
          : { type: 'string' },
    })),
    requestBody: {
      required: true,
      content: { 'application/json': { schema: ref(body) } },
    },
    responses: {
      [status]: response('已记录', {
        type: 'object',
        properties: { id: { type: 'string' }, sessionId: { type: 'string' } },
      }),
      400: response('入参错误'),
      403: response('非本机调用'),
      409: response('幂等冲突'),
    },
  }
}
function localPost(body: string, description = '本机操作结果') {
  const base = post(body, 200)
  return {
    parameters: base.parameters.filter(
      (parameter) => parameter.name !== 'Idempotency-Key',
    ),
    requestBody: { ...base.requestBody, required: false },
    responses: {
      200: response(description),
      400: response('入参错误'),
      403: response('非本机调用'),
      404: response('资源不存在'),
      409: response('操作进行中'),
    },
  }
}
export const openapi = {
  openapi: '3.1.0',
  info: { title: 'FPGA Expert Agent', version: '1.1.1' },
  servers: [{ url: '/api/v1' }],
  components: {
    schemas,
    securitySchemes: {
      localSession: {
        type: 'apiKey',
        in: 'cookie',
        name: 'fpe_4181',
        description: '随端口变化的本机会话',
      },
    },
  },
  security: [{ localSession: [] }],
  paths: {
    '/access': {
      get: {
        responses: {
          200: response('获取 CSRF 响应头'),
          401: response('授权过期'),
        },
      },
      post: {
        security: [],
        parameters: [
          {
            name: 'X-FPE',
            in: 'header',
            required: true,
            schema: { const: 'local' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['code'],
                properties: {
                  code: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                },
              },
            },
          },
        },
        responses: {
          200: response('一次性本机授权'),
          401: response('启动码已使用或过期'),
        },
      },
    },
    ...Object.fromEntries(
      Object.entries({
        '/tasks/{id}': '任务与历史轮次',
        '/tasks/{id}/plan': '审批摘要',
        '/runner': '执行队列',
        '/runner/{id}/log': '作业日志',
        '/runner/{id}/evidence': '收据核验',
        '/artifacts/{id}': '文本证据',
        '/changes/{id}': '差异记录',
        '/knowledge/{id}': '资料与检索',
        '/skills': '技能版本',
      }).map(([path, description]) => [
        path,
        {
          parameters: [
            ...(path.includes('{id}') ? [objectId('id')] : []),
            ...(['log', 'knowledge'].some((s) => path.includes(s))
              ? [
                  {
                    in: 'query',
                    name: path.endsWith('log') ? 'name' : 'q',
                    schema: { type: 'string' },
                  },
                ]
              : []),
          ],
          get: { responses: { 200: response(description) } },
        },
      ]),
    ),
    ...Object.fromEntries(
      Object.entries({
        '/tasks/{id}/manual': 'manualReview',
        '/skills/switch': 'skillSwitch',
        '/tasks': 'draft',
        '/tasks/{id}/revise': 'draft',
        '/tasks/{id}/start': 'digest',
        '/tasks/{id}/accept': 'review',
        '/runs/{id}/export': 'empty',
        '/runner/{id}/export': 'digest',
        '/runner/{id}/cancel': 'empty',
        '/changes/read': 'editRead',
        '/changes/propose': 'editInput',
        '/changes/{id}/apply': 'confirm',
        '/knowledge/upload': 'upload',
        '/knowledge/{id}/remove': 'projectRef',
        '/knowledge/{id}/rebuild': 'projectRef',
        '/docs/search': 'amdQuery',
      }).map(([path, body]) => [
        path,
        {
          parameters: [
            ...(path.includes('{id}') ? [objectId('id')] : []),
            {
              in: 'header',
              name: 'X-FPE-Action',
              required: true,
              schema: { type: 'string', const: 'user' },
            },
          ],
          post: {
            ...post(body, 200),
            responses: {
              ...post(body, 200).responses,
              200: response('本机操作结果'),
            },
          },
        },
      ]),
    ),
    '/regressions': {
      get: {
        parameters: [
          {
            in: 'query',
            name: 'project',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: response('回归摘要数组'),
          400: response('缺少或无效的 project 参数'),
        },
      },
      post: {
        ...post('regressionCreate', 200),
        parameters: [
          ...post('regressionCreate', 200).parameters,
          {
            in: 'header',
            name: 'X-FPE-Action',
            required: true,
            schema: { type: 'string', const: 'user' },
          },
        ],
        responses: {
          ...post('regressionCreate', 200).responses,
          200: response('创建的回归（data.id）'),
          404: response('工程或基线 Run 不存在'),
        },
      },
    },
    '/regressions/{id}': {
      parameters: [objectId('id')],
      get: {
        responses: {
          200: response('回归详情、候选比较与对照矩阵'),
          404: response('回归不存在'),
        },
      },
    },
    ...Object.fromEntries(
      Object.entries({
        '/regressions/{id}/candidates': [
          'regressionCandidate',
          '加入候选 Run（data.runId、data.label）',
        ],
        '/regressions/{id}/rerun': [
          'regressionRerun',
          '从基线快照创建并启动复跑任务（data.runId、data.taskId、data.label）',
        ],
        '/regressions/{id}/matrix': [
          'regressionMatrix',
          '保存或替换对照矩阵定义并返回矩阵观测',
        ],
      }).map(([path, [body, description]]) => [
        path,
        {
          parameters: [
            objectId('id'),
            {
              in: 'header',
              name: 'X-FPE-Action',
              required: true,
              schema: { type: 'string', const: 'user' },
            },
          ],
          post: {
            ...post(body, 200),
            responses: {
              ...post(body, 200).responses,
              200: response(description),
            },
          },
        },
      ]),
    ),
    '/rag-evals': {
      get: {
        responses: {
          200: response('最近最多 10 次本地 AMD RAG 评测完整结果'),
        },
      },
      post: {
        ...post('ragEval', 200),
        parameters: [
          ...post('ragEval', 200).parameters,
          {
            in: 'header',
            name: 'X-FPE-Action',
            required: true,
            schema: { type: 'string', const: 'user' },
          },
        ],
        responses: {
          ...post('ragEval', 200).responses,
          200: response('一次本地 AMD RAG 评测并已保存的结果'),
        },
      },
    },
    '/health': { get: { responses: { 200: response('本机状态') } } },
    '/bootstrap': {
      get: { responses: { 200: response('工作区快照', ref('snapshot')) } },
    },
    '/events': {
      get: {
        parameters: [
          {
            name: 'after',
            in: 'query',
            schema: { type: 'integer', minimum: 0 },
          },
        ],
        responses: {
          200: {
            description: '事件回放与实时通知',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
        },
      },
    },
    '/sessions': { post: post('createSession', 201) },
    '/sessions/{sid}/turns': {
      parameters: [objectId('sid')],
      post: post('question', 202),
      get: {
        responses: {
          200: response('会话消息', { type: 'array', items: ref('message') }),
        },
      },
    },
    '/projects': { post: post('mount', 200) },
    '/projects/discover': {
      post: {
        ...post('discover', 200),
        responses: { 200: response('本机 XPR 候选') },
      },
    },
    '/projects/{pid}/dependencies': {
      parameters: [objectId('pid')],
      post: post('dependency', 200),
    },
    '/projects/{pid}/preview': {
      parameters: [objectId('pid')],
      post: {
        ...post('previewRequest', 200),
        responses: { 200: response('只读上下文预览') },
      },
    },
    '/projects/{pid}/catalog': {
      parameters: [objectId('pid')],
      get: {
        responses: { 200: response('文件集、运行配置、路径状态及静态约束') },
      },
    },
    '/projects/{pid}/search': {
      parameters: [
        objectId('pid'),
        { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
      ],
      get: { responses: { 200: response('工程内原文匹配与行号') } },
    },
    '/projects/{pid}/source': {
      parameters: [objectId('pid')],
      post: {
        ...post('source', 200),
        responses: { 200: response('只读源码片段与文件摘要') },
      },
    },
    '/sessions/{sid}/context': {
      parameters: [objectId('sid')],
      get: { responses: { 200: response('后续回合固定与排除项') } },
    },
    '/turns/{tid}/context': {
      parameters: [objectId('tid')],
      get: { responses: { 200: response('不可变上下文清单') } },
    },
    '/projects/{pid}/context': {
      parameters: [objectId('pid')],
      get: { responses: { 200: response('XPR 元数据预览') } },
    },
    '/sessions/{sid}/stop': {
      parameters: [objectId('sid')],
      post: post('stop', 200),
    },
    '/approvals/{aid}': {
      parameters: [objectId('aid')],
      post: post('decision', 200),
    },
    '/citations/{id}': {
      parameters: [objectId('id')],
      get: { responses: { 200: response('引用快照', ref('citation')) } },
    },
    '/settings': {
      get: {
        responses: {
          200: response('模型供应商设置（不含密钥）', ref('modelSettings')),
        },
      },
    },
    '/settings/providers': {
      post: localPost('providerInput', '保存后的模型供应商设置'),
    },
    '/settings/providers/remove': {
      post: localPost('providerRemove', '删除后的模型供应商设置'),
    },
    '/settings/active': {
      post: localPost('providerActive', '切换后的模型供应商设置'),
    },
    '/system/pick-directory': {
      post: localPost('empty', '所选目录（取消为 null）'),
    },
  },
}
