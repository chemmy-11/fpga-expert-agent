# DEV-02 运行时接入记录

版本 1.0.0-dev.2。目标与后续验收以 [design.md](design.md) 第 5、7、18 节为准。

## 启动和边界

- 项目根目录运行 `./Start-DSH.ps1`，默认端口 4181。模拟入口 `./Start-Mock.ps1` 使用 4180 和独立数据库。启动说明见 [README](../README.md)。
- Go 入口使用 DeepSeek V4.1 Flash 1017 对应的模型 ID `deepseek-v4.1-flash`。密钥由设置中保存的自定义供应商凭据或进程环境变量提供。工作台主进程持有供应商凭据，SDK 只收到本轮本机转发令牌。浏览器不提供读取密钥或修改目的地址的接口。
- 真实对话发送给 OpenCode Go。新会话默认不附加工程。勾选时服务端重新读取预览对应工程，校验 SHA-256 后固定该段快照。会话后续请求和只读工具使用同一快照。已有会话不能撤回对方收到的历史。
- 请保护数据目录。SQLite、DSH 记录、配置文件及换模候选目录可能包含用户输入、模型输出和工程摘要。当前只支持单用户本机使用，未实现系统凭据库和完整 ACL 管理。

## 调用路径

1. `apps/server/src/app.ts` 校验本机来源、请求结构与幂等键。真实会话经 `live.ts` 写入回合、用户消息、快照引用与助手占位消息。事务提交后才启动 DSH，相同提交不会再次请求供应商。
2. `packages/runtime/src/index.ts` 使用 `runtime/dsh` 独立锁文件中的 0.3.0-rc.1。按模式和会话隔离 DSH_HOME。首次生成 sdk-preset，再声明 fpe-chat 或 fpe-build。启动检查 Node、SDK 模板指纹、插件版本。恢复还检查上一段配置指纹、会话头、预设以及工作目录。开发时修改桥代码也会使旧指纹失效，此时请新建会话。
3. 每轮启动专属 JSON-RPC 子进程，经 initialize、resume 或 working-directory/set、prompt、turn/end、wait、shutdown 收尾。首个回合开始超时为 60 秒，整轮 300 秒，含人工等待。停止只终止当前槽。异常或停止后保留历史，不重放请求。
4. `gateway.ts` 仅转发已配置路由，去除通用 MCP 发现工具，再核对模型与工具白名单。上游携带 x-opencode-session。只把公开 content 分片送到工作台，不显示推理字段。每约 100 ms 保存增量合并后的消息并发布 turn.delta，页面通过 SSE 游标和刷新消息恢复。最终内容以 SDK 完整助手消息为准。空回复阻止同轮重复外发。
5. `bridge.mjs` 只接受无参数 project_get。没有快照时返回不可用。工具拿不到挂载目录或任意文件接口。ask_user_question 可显示问题、选项和文本输入。仅可关联到受允许工具调用的审批进入待处理状态。计划与硬件授权未开放。
6. 正式入口仅配置一个 Go 模型。服务层允许显式配置同一供应商下的其他模型。切换时从已完成段复制配置和会话到独立目录，再验证恢复。失败保留候选段并恢复原路由，不重发失败提示。当前没有任意供应商设置页和跨供应商历史迁移。

## 验证记录

| 证据 | 已覆盖 | 限制 |
|---|---|---|
| npm run check | 类型检查及 7 项测试，包括真实 DSH 配合本地模拟供应商、受控工具、上下文隔离、越权清单拒绝、配置摘要错误、换模成功及空回复回退 | 两个模拟模型使用同一个本机端点 |
| npm run test:e2e | Edge 中 3 种模拟布局和 1 条 DSH 完整流程。覆盖合成 XPR、结构化提问、刷新恢复、流式分片、未勾选隔离及停止 | 不消耗订阅额度 |
| 本机真实 Go | Chat 调用 project_get 并识别无快照，下一轮恢复正确工具名并多次输出增量。Build 对虚构工程摘要作答 | 未向供应商发送真实工程快照 |
| 本机只读预览 | Project 13 和 Project 6 的顶层、器件和声明的 XDC 文件名 | 未解析 XDC 原文，未调用 Vivado、构建或板卡 |

## dev.3 异常处理补充

以上为 dev.2 的原始验收记录。dev.3 对 JSON-RPC 帧按 UTF-8 字节限长，按会话、回合号和递增序号过滤错序、迟到及重复事件。每轮独占进程，反向请求按当前进程去重。工具审批必须关联无参数的 project_get 调用。多选答案重复、选项越界、审批失效会拒绝处理。回合异常后已记录的决定标为未确认，服务重启将遗留待答请求置为过期，不重发。

初次启动上限 60 秒，供应商每次等待响应数据上限 60 秒，单个反向问题上限 120 秒，整轮上限 300 秒。缺少流结束标记、空回复和连接中断不会标为完成。轮次失败不会将部分输出当成最终结论。

双端点回退测试使用两个独立本机模拟供应商。失败候选被隔离，原路由恢复，后续切换保留成功历史。生产仍仅启用一个 Go 路由，禁止携带历史切换到不同外部端点。完整工作台验证见 [DEV-03 记录](dev-03.md)。

## v1.0.1 补记：供应商设置

v1.0.1 新增设置入口与自定义 OpenAI Chat Completions 兼容供应商，前文“浏览器不提供修改目的地址的接口”“没有任意供应商设置页”的描述随之被取代。下面只记录本版的新增边界，不重写早期验收记录。

- **v1.1.1 起**：启动不再要求输入 API Key，也不在终端提示或阻塞等待。内置供应商已改为 **DeepSeek 官方**（见下节补记）；用户也可以在左下角“设置 → 模型供应商”中添加并启用自定义供应商。凭据保存在本机数据库，后续启动继续生效。离线启动继续关闭模型；`apps/server/src/dsh.ts` 中旧的启动读密钥代码已删除。
- 设置 API 只返回 `hasKey`，不返回 API Key；密钥写入本机应用数据库的 `settings` 表（`model.providers`），当前**未额外加密**，不进入浏览器存储、URL 或日志。界面与测试都不得回显密钥。
- 当前供应商用于**新建会话**：`live.create` 将 `providerId` 写入会话的路由快照；`begin()` 先按会话 `providerId` 解析，旧会话则按原模型与地址回退。显式 `question.model` 的旧路由行为保留。已有会话保持原供应商，不做跨供应商历史迁移，非回环端点之间的历史迁移仍被禁止。
- 自定义地址仅接受 http/https；除回环地址外必须使用 https，拒绝账号密码、查询参数、片段与 `/chat/completions` 后缀。设置、回复与路由失败的错误信息不打印密钥。
- 新增设置 API、运行时路由与目录选择接口的测试；本轮结果见 [v1.0.1 更新与验证记录](v1.0.1.md)。

## v1.1.1 补记：DeepSeek 官方内置、模型与思考深度

前文“Go 入口使用 `deepseek-v4.1-flash` / 对话发送给 OpenCode Go / 生产仅启用一个 Go 路由”等描述是 v1.0 阶段的历史实现；自 v1.1.1 起内置路由改由以下规则取代，历史验证记录不回改。

- **内置供应商**：`BUILTIN_PROVIDER_NAME = 'DeepSeek 官方'`，默认 endpoint 为 `https://api.deepseek.com/v1`，默认模型 `deepseek-flash`，第二个可选模型 `deepseek-v4-pro`。`apps/server/src/dsh.ts` 只读取 `DEEPSEEK_API_KEY`（不再读取或删除 `OPENCODE_GO_API_KEY`），并为真实工作台传入 `builtinModels: [...DEEPSEEK_MODELS]`。
- **密钥来源与优先级**：设置页“模型供应商”的内置 DeepSeek 官方卡片可设置、替换或清除本机保存的 Key（`POST /api/v1/settings/builtin-key`，存入 `settings` 表 `model.providers` 的 `builtinApiKey` 字段）；本机保存的非空 Key 优先于进程环境变量 `DEEPSEEK_API_KEY`，清除后回退到环境变量。两者均未配置时内置供应商 `ready=false`，不阻塞启动；错误信息不包含 Key，设置与 bootstrap 接口只返回 `hasKey`。本机存储目前未额外加密，与自定义供应商一致。
- **模型目录与档位**：启动提供 `builtinModels` 时，bootstrap/health 的快照含 `modelSelections`：内置两个模型的 `ready` 与可用的 `reasoningEfforts = ['off','low','high','max']`（默认 `high`），每个自定义供应商一个 `ready=true`、`reasoningEfforts=[]` 的选项。未提供 `builtinModels` 的旧/测试入口保持单模型兼容。
- **每会话选择**：`POST /api/v1/turns` 新增可选 `providerId`、`reasoningEffort`（`question` 契约），`GET /api/v1/sessions/:sid/model` 返回该会话最新模型、供应商与思考档位。`live.begin` 先按显式 `providerId + model` 解析路由，再兼容仅传 `model` 的旧调用；模型、供应商或 `reasoningEffort` 任一变化都会开启新的运行分支并保留历史，仅当旧段已结束或新会话未开始时允许切换。新会话在官方供应商可用且支持思考时默认记录 `reasoningEffort='high'`。自定义供应商收到 `reasoningEffort` 会返回 400“所选模型不支持调整思考深度”。
- **思考深度下发**：`packages/runtime/src/index.ts` 仅在调用方给出 `reasoningEffort` 时向 `llm-pi-ai` 的模型配置加入 `compat: { thinkingFormat: 'deepseek', supportsReasoningEffort: true }` 与 `reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' }`，并把档位传给 DSH `initialize`。回环上游单测验证 `max`/`low` 会发送 `thinking: { type: 'enabled' }` 与对应 `reasoning_effort`，`off` 发送 `thinking: { type: 'disabled' }` 且不带 `reasoning_effort`；未传档位的既有路径保持不变。`maxTokens` 在开启思考时初始化为 16384、否则 4096，不改变工具边界。
- **端点安全**：内置端点固定为官方 HTTPS 地址；自定义供应商仍受回环/HTTPS 校验与“已有会话不迁移到新非回环端点”的保护。切回内置官方或同一端点上的模型/档位切换，沿用原有分支与 profile 指纹校验。
- **测试**：`tests/unit/settings.test.ts` 覆盖官方目录、bootstrap 隐私、会话切换与非法档位；`tests/unit/runtime.test.ts` 覆盖真实 DSH/pi-ai 到本机回环上游的思考字段；`tests/e2e/v111.spec.ts` 覆盖设置页保存 Key、模型/档位下拉与请求字段、新会话默认值及终端计算样式。结果见 [v1.1.1 更新与验证记录](v1.1.1.md)。

## v1.1.1 最终发布补记：产品章程、专家工具网关与逐次审批

此前运行时只向模型提供 `ask_user_question` 与只读的 `project_get`；RAG、知识库、技能和 Vivado MCP 只是工作台面板能力。本节记录最终发布前补齐的模型侧受控工具面与审批链，历史段落不回改。完整实现与验证记录见 [v1.1.1 第 8 节](v1.1.1.md)。

- **Persona 来自产品章程**：`runTurn` 每轮读取根 `AGENTS.md`（FPGA Expert Agent 自己的作业章程），附上当前 Chat/Build 运行说明后作为 `persona` 前缀注入。章程声明工具结果为数据、逐次审批与只读红线；未修改 `runtime/dsh`。
- **临时工具网关**：每轮启动 `toolGateway`（随机令牌、仅回环、拒绝 Origin、限长），三个 MCP stdio 桥 `expert_project` / `expert_kb` / `expert_vivado` 把模型调用转发给服务端；工具白名单在 `gateway.ts`，参数由 `protocol.ts` 的 `toolArguments` 解析为普通对象并按严格 schema 校验，`bridge.mjs` 只暴露固定名称与基本类型。
- **MCP 工具面**：`expert_kb` 提供 `amd_doc_search`、`kb_search`、`skill_list`、`skill_read`；`expert_vivado` 提供无参的 `parse_xpr`、`xdc_lint`；`expert_project` 仍为无参 `project_get`。这些工具的 `tools/call` 都经网关回到服务端 `runExpertTool`：
  - RAG 仅允许 10 个固定公开术语，只访问本机服务并返回版本化卡片摘要；
  - 知识库只返回非 `localOnly` 命中并保留标题/定位；
  - 技能读取合并 Ross 本地适配元数据与 `skills/custom` 下的本机原创行动手册；
  - Vivado MCP 以 `spawn` 数组参数、`shell:false` 调用 `mcp_ctl.py` 的离线纯 Python 工具，30 秒超时并脱敏路径，工程 `localOnly` 时拒绝；`xdc_lint` 以退出码 0 且输出含 `PASS` 判为通过。
- **逐次审批落点**：`live.ts` 的 `callTool` 在执行前为本轮调用写入 `approvals` 临时审批行、`waits` 与 `toolTrace`（`approval` → `approved` → `running` → `done`/`error`，拒绝/中止为 `rejected`），复用既有 `/api/v1/approvals/:aid` 与界面审批表单，不自动批准。真实 DSH 用例中 DSH 未主动对自建 MCP 工具发出 `approval/request`，所以生产门禁放在服务端 `callTool`，而非只依赖 DSH 审批事件；运行时仍保留对 DSH 审批的反向请求转发以兼容其他工具。
- **轨迹契约与界面**：`packages/contracts` 新增 `toolTrace`、`message.tools` 与 `pending.toolArgs`；`apps/web/src/main.tsx` 展示工具轨迹和带参数的批准卡，技能面板显示行动手册全文；深浅主题样式同步补齐。
- **验证**：`tests/unit/runtime.test.ts` 真实 DSH 用例验证三个 MCP 工具面出现在工具清单、新工具经网关返回结果并回填模型、Persona 含作业章程；`tests/unit/expert-tools.test.ts` 覆盖工具策略；`tests/e2e/v111-workflow.spec.ts` 真实点击五次“允许一次”并断言五张轨迹卡。全量 14 个单测文件 113 项、17 项 E2E 通过。
