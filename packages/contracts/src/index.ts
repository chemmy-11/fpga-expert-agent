import { z } from 'zod'

export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
export const mode = z.enum(['chat', 'build'])
export const reasoningEffort = z.enum(['off', 'low', 'high', 'max'])
export type ReasoningEffort = z.infer<typeof reasoningEffort>
export const createSession = z.strictObject({
  projectId: id,
  mode,
  snapshotSha: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
})
export const decision = z.strictObject({
  outcome: z.enum(['allowed-once', 'rejected', 'cancelled']).optional(),
  answers: z
    .array(
      z.object({
        id: z.string(),
        selected: z.array(z.string()),
        custom: z.string().max(2000).optional(),
      }),
    )
    .optional(),
})
export const pending = z.object({
  id,
  sessionId: id,
  tool: z.string().optional(),
  toolArgs: z.record(z.string(), z.unknown()).optional(),
  questions: z
    .array(
      z.object({
        id: z.string(),
        question: z.string(),
        multiSelect: z.boolean().optional(),
        options: z.array(z.object({ label: z.string() })).optional(),
      }),
    )
    .optional(),
})
export const mount = z.strictObject({
  name: z.string().trim().min(1).max(80),
  root: z.string().min(1).max(512),
  xpr: z.string().min(1).max(512),
  encoding: z.enum(['utf-8', 'gbk']).default('utf-8'),
  editable: z.boolean().optional(),
  localOnly: z.boolean().default(true),
})
export const dependency = z.strictObject({
  root: z.string().min(1).max(512),
  localOnly: z.boolean().default(true),
})
export const locationRef = z.strictObject({
  mountId: id,
  rel: z.string().min(1).max(512),
})
export const selection = locationRef.extend({
  start: z.number().int().positive(),
  end: z.number().int().positive(),
  sha: z.string().regex(/^[0-9a-f]{64}$/),
  pinned: z.boolean().default(false),
  exclude: z.boolean().default(false),
})
export const contextPlan = z.strictObject({
  knowledge: z.array(id).max(8).optional(),
  items: z.array(selection).max(32),
  budget: z.number().int().min(128).max(16000).default(6000),
  intent: z.enum(['auto', 'xdc', 'rtl', 'sim']).default('auto'),
  summary: z.boolean().optional(),
})
export const previewRequest = z.strictObject({
  context: contextPlan,
  text: z.string().max(4000),
  sessionId: id.optional(),
  include: z.boolean(),
})
export type Selection = z.infer<typeof selection>
export type ContextPlan = z.infer<typeof contextPlan>
export const question = z.strictObject({
  text: z.string().trim().min(1).max(4000),
  context: contextPlan.optional(),
  model: z.string().min(1).max(120).optional(),
  providerId: z.string().min(1).max(80).optional(),
  reasoningEffort: reasoningEffort.optional(),
})
export const providerInput = z.strictObject({
  id: z.string().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(60),
  endpoint: z.string().trim().min(1).max(300),
  model: z.string().trim().min(1).max(120),
  apiKey: z.string().max(500).optional(),
})
export const providerRemove = z.strictObject({
  id: z.string().min(1).max(80),
})
export const providerActive = providerRemove
export const builtinKeyInput = z.strictObject({
  apiKey: z.string().max(500).optional(),
})
export const modelProvider = z.object({
  id: z.string(),
  name: z.string(),
  endpoint: z.string(),
  model: z.string(),
  builtin: z.boolean(),
  hasKey: z.boolean(),
  ready: z.boolean(),
  active: z.boolean(),
})
export const modelSettings = z.object({
  offline: z.boolean(),
  activeId: z.string(),
  providers: z.array(modelProvider),
})
export const modelChoice = z.object({
  id: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  model: z.string(),
  label: z.string(),
  ready: z.boolean(),
  reasoningEfforts: z.array(reasoningEffort),
  defaultReasoningEffort: reasoningEffort.optional(),
})
export const sessionModel = z.object({
  providerId: z.string(),
  model: z.string(),
  reasoningEffort: reasoningEffort.optional(),
})
export type ProviderInput = z.infer<typeof providerInput>
export type ModelProvider = z.infer<typeof modelProvider>
export type ModelSettings = z.infer<typeof modelSettings>
export type ModelChoice = z.infer<typeof modelChoice>
export type SessionModel = z.infer<typeof sessionModel>
export const citation = z.object({
  id,
  title: z.string(),
  locator: z.string(),
  text: z.string(),
  sha: z.string(),
  sourceId: id.optional(),
  fileSha: z.string().optional(),
  mountId: id.optional(),
  rel: z.string().optional(),
  start: z.number().optional(),
  end: z.number().optional(),
  pinned: z.boolean().optional(),
})
export const toolTrace = z.object({
  id: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
  status: z.enum([
    'approval',
    'approved',
    'running',
    'done',
    'error',
    'rejected',
  ]),
  summary: z.string().optional(),
  detail: z.record(z.string(), z.unknown()).optional(),
})
export const message = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  ref: citation.optional(),
  refs: z.array(citation).optional(),
  manifest: z
    .object({
      budget: z.number(),
      estimate: z.number(),
      omitted: z.array(z.object({ id: z.string(), reason: z.string() })),
    })
    .optional(),
  streaming: z.boolean().optional(),
  turnId: id.optional(),
  tools: z.array(toolTrace).optional(),
})
export const session = z.object({
  id,
  projectId: id,
  mode,
  title: z.string(),
  attached: z.boolean().optional(),
  updatedAt: z.string(),
})
export const snapshot = z.object({
  cursor: z.number(),
  projects: z.array(z.object({ id, name: z.string() })),
  sessions: z.array(session),
  mock: z.boolean(),
  model: z.string().optional(),
  provider: z.string().optional(),
  providerId: z.string().optional(),
  modelReady: z.boolean().optional(),
  modelSelections: z.array(modelChoice).optional(),
  requests: z.array(pending).optional(),
})
export type Snapshot = z.infer<typeof snapshot>
export type Session = z.infer<typeof session>
export type Message = z.infer<typeof message>
export type ToolTrace = z.infer<typeof toolTrace>
export type Citation = z.infer<typeof citation>
export const events = z.enum([
  'project.changed',
  'session.created',
  'turn.message',
  'turn.delta',
  'turn.finished',
  'approval.changed',
])
export const recipe = z.enum(['diag', 'arb3', 'dcp', 'board'])
export const draft = z.strictObject({
  projectId: id,
  title: z.string().trim().min(1).max(120),
  goal: z.string().trim().min(1).max(2000),
  recipe,
})
export const regressionAllowed = z.enum([
  'input',
  'tool',
  'recipe',
  'criteria',
  'rules',
  'skills',
  'board',
  'budget',
])
export const regressionCreate = z.strictObject({
  projectId: id,
  title: z.string().trim().min(1).max(120),
  baselineRunId: id,
  allowed: z.array(regressionAllowed).max(8),
  checks: z.array(z.string().trim().min(1).max(120)).min(1).max(256).optional(),
})
export const regressionCandidate = z.strictObject({
  runId: id,
  label: z.string().trim().min(1).max(120).optional(),
})
export const regressionRerun = z.strictObject({
  label: z.string().trim().min(1).max(120).optional(),
})
export const regressionMatrix = z.strictObject({
  rowLabel: z.string().trim().min(1).max(120),
  colLabel: z.string().trim().min(1).max(120),
  rows: z
    .array(
      z.strictObject({
        key: id,
        label: z.string().trim().min(1).max(120),
      }),
    )
    .min(1)
    .max(8),
  cols: z
    .array(
      z.strictObject({
        key: id,
        label: z.string().trim().min(1).max(120),
      }),
    )
    .min(1)
    .max(8),
  cells: z
    .array(
      z.strictObject({
        row: id,
        col: id,
        runId: id.optional(),
        note: z.string().trim().max(2000).optional(),
      }),
    )
    .max(64),
})
export const editInput = z.strictObject({
  projectId: id,
  sessionId: id,
  file: locationRef,
  expected: z.string().regex(/^[a-f0-9]{64}$/),
  text: z.string().max(500000).optional(),
  undoOf: id.optional(),
})
export const upload = z.strictObject({
  projectId: id,
  scope: z.enum(['personal', 'project']),
  name: z
    .string()
    .max(150)
    .regex(/^[^\\/:*?"<>|\x00-\x1f]+\.(pdf|md|txt)$/i),
  content: z.string().min(1).max(16000000),
  localOnly: z.boolean().default(true),
})
export const amdTerms = [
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
] as const
export const amdQuery = z.strictObject({
  term: z.enum(amdTerms),
  mode: z.enum(['local', 'online', 'hybrid']),
  onlineAllowed: z.boolean(),
})
export const ragEval = z.strictObject({
  terms: z.array(z.enum(amdTerms)).min(1).max(amdTerms.length).optional(),
})
export const review = z.strictObject({
  run: id,
  eval: id,
  review: id,
  version: z.number().int().positive(),
  note: z.string().trim().min(1).max(500),
})
export const confirm = z.strictObject({ digest: id, allow: z.boolean() })
export const editRead = editInput.pick({
  projectId: true,
  sessionId: true,
  file: true,
})
export const manualReview = review.extend({ key: id, pass: z.boolean() })
export const skillSwitch = z.strictObject({
  expected: id,
  next: id,
  rollback: z.boolean(),
})
export const schemas = Object.fromEntries(
  Object.entries({
    editRead,
    manualReview,
    skillSwitch,
    draft,
    regressionAllowed,
    regressionCreate,
    regressionCandidate,
    regressionRerun,
    regressionMatrix,
    editInput,
    upload,
    amdQuery,
    ragEval,
    review,
    confirm,
    empty: z.strictObject({}),
    digest: z.strictObject({ digest: id }),
    projectRef: z.strictObject({ projectId: id }),
    previewRequest,
    providerInput,
    providerRemove,
    providerActive,
    builtinKeyInput,
    modelProvider,
    modelSettings,
    modelChoice,
    sessionModel,
    discover: z.strictObject({ root: mount.shape.root }),
    source: locationRef.extend({
      start: z.number().int().positive().default(1),
      end: z.number().int().positive().optional(),
    }),
    mount,
    dependency,
    locationRef,
    contextPlan,
    stop: z.strictObject({ turnId: id }),
    decision,
    createSession,
    question,
    citation,
    message,
    toolTrace,
    session,
    snapshot,
  }).map(([key, v]) => [key, z.toJSONSchema(v)]),
)
