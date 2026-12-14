# FPGA Expert Agent 详细技术设计

**v1.0 开发基线 · 2026-12-14 · 设计待实现**

面向单机 Windows + Vivado 的本地 Web 工作台。工程师可以自由提问、直接修改当前工作区，也可以把一次需要验收的工作交给任务卡。首版最重要的保证是 **每次写入有范围、每个长作业能找回、每条验收结论能回到产生它的输入和证据**。

产品范围见 [新版开题报告](../FPGA-Expert-Agent开题报告.md)。[接口验证清单](p0-checklist.md) 与 [既有验证记录](p0-results.md) 保留原始编号，只作为预研证据。下文的模块、接口、表和测试是待实现的开发契约。除明确标为“已观察”的行为外，不能据此声称产品已通过验收。

**开发入口**　先读 §1–3 和 §18，按 §12 建库，按 §13 建共享协议与 mock。前端依照 §14 并行开发。第一个可用结果应允许工程师打开真实项目、提问、执行只读检查，并从回答跳转到原始证据。工作台、运行时和作业进程应能分别测试。

| 需要查的内容 | 定位 |
|---|---|
| 交付边界与进程职责 | [01 范围](#s01) · [02 架构](#s02) · [03 工程骨架](#s03) |
| 从会话到修改 | [04 工作区](#s04) · [05 运行时](#s05) · [06 任务](#s06) |
| 送给模型的材料 | [07 上下文](#s07) · [08 知识库与技能](#s08) |
| 实际执行与签收 | [09 作业](#s09) · [10 验证器](#s10) · [11 证据](#s11) |
| 持久化与交互 | [12 数据库](#s12) · [13 API 与 MCP](#s13) · [14 UI](#s14) |
| 风险、验收和实施 | [15 权限](#s15) · [16 恢复](#s16) · [17 验收](#s17) · [18 开发顺序](#s18) · [19 后续版本](#s19) |

<a id="s01"></a>

## 01　范围与产品行为

### 1.1 首版交付

| 工作方式 | 用户能做什么 | 默认边界 |
|---|---|---|
| Chat | 询问方案、读授权目录及文档、引用官方资料、维护个人知识卡、起草任务 | 不能写工程、运行项目脚本、启动构建或接触板卡 |
| Build 自由会话 | 只读诊断、修改 RTL/XDC/脚本、运行仿真与构建、申请板级操作 | 无需先建卡。写入与运行受计划约束，作业有记录，不产生正式任务签收 |
| Build 任务卡 | 用诊断、构建或上板模板定义目标，多次尝试，查看证据与签收 | 计划、判据、产物和人工决定分开保存。模型无签收权 |

只读诊断不要求计划审批。涉及写入或执行时，用户一次审阅允许的根目录、文件范围、操作类型、预算和预期输出。批准后自动执行范围内的步骤。扩大范围时只说明变化并重新确认。硬件授权另行管理，同一有效授权内不反复弹窗。文中并发数、超时、配额、样例向量数量和界面尺寸均为可调整的首版设计初值。

**明确排除**　首版不做跨机投递、成组跨版本回归、自动技能演化、自研通用模型循环、自动选模、多 Agent 并行、远程公网访问或 GitHub 写操作。不要求 Docker、Ross 离线库、第二台电脑或 DSH Desktop。应用只绑定本机，不做多用户账号系统。Web UI 仅暗色。

### 1.2 不可破坏的条件

1. 模型输出、计划批准、SDK 返回收据、进程退出和任务验收分别有自己的状态。任何一个都不能代替下一个。
2. 一个工程同一时刻只有一个写入者。一个主机同一时刻仅一个受管作业持有 Vivado 资源。硬件操作还需锁定物理目标。
3. 受控请求由服务端从会话绑定推导工程与权限。自由会话、MCP、前端按钮走同一套规则。
4. 每个作业读取冻结的执行输入。历史结果仅能证明其输入版本。更换输入、策略或判据需要重新评估可复用性。
5. 不确定作业是否已经启动时，先对账。不得重复启动、不自动重烧、不终止不属于本系统的进程。
6. 必需项有缺证、失败、待确认或证据失效时，服务端拒绝签收。用户可搁置、终止或另作尝试。

### 1.3 现状与开发假设

| 来源 | 已观察 | 开发前仍需证明 |
|---|---|---|
| 本地预研 | DSH `0.3.0-rc.1`、Node `24.24.0`，模拟请求下两套 profile 可启动，支持问答、审批、恢复和两条模型路由 | 自建预设、真实供应商、工具隔离、取消与换模不串会话 |
| 本地任务 MCP | `task_get` 返回固定任务对象 | 数据库写入、权限与重复提交 |
| 本机 Vivado MCP | 曾枚举 32 个工具并离线解析 `prj13.xpr` | 启动时按实际 schema 探测，不能把工具数量当能力断言 |
| 本机脚本 | `prj13` 使用跨工程 IP、检查点和独立 Tcl 步骤 | 路径重定位、完整输入闭包、真实仿真/实现、独立进程与板级验收 |
| AMD 文档 | 在线搜索可返回多版本结果 | 目标版本复核、本地端点连通性、离线包资源占用 |

<a id="s02"></a>

## 02　系统架构和进程所有权

```mermaid
flowchart TB
    UI["React 工作台"] -->|REST / SSE| API["Fastify 应用服务"]
    API --> RT["AgentRuntime 适配器"]
    RT --> Chat["DSH Chat"]
    RT --> Build["DSH Build"]
    Chat --> Bridge["限定角色的 MCP 客户端桥"]
    Build --> Bridge
    Bridge --> Gate["领域服务与授权检查"]
    API --> Gate
    Gate --> KB["上下文、知识库与技能"]
    Gate --> DB[("SQLite 与证据文件库")]
    Gate --> Broker["独立作业服务"]
    Broker --> Batch["隔离构建进程与离线工具"]
    Broker --> HW["受控板卡执行器"]
    Broker --> Verify["产物接收与独立验证"]
    Verify --> DB
```

| 进程 | 持有 | 退出时的行为 |
|---|---|---|
| 浏览器 | 当前视图、草稿、最后事件游标 | 关闭不停止会话或作业，未答审批留在服务端 |
| `apps/server` | 唯一业务库写入者、授权策略、运行时管理、事件、验收 | 重启时从持久化状态和独立作业日志恢复，失效的 SDK 请求提示重提 |
| DSH | 某个模式下的一段 SDK 会话、对应模型路由、允许的工具 | 没有作业所有权。退出后会话可恢复，失效的工具通道撤销 |
| MCP 桥 | 本进程的短期会话能力和限定工具列表 | 不直接访问数据库或硬件，只持有当前授权范围内的凭据 |
| `apps/runner` | 独立启动的本机作业服务，持有作业账本、机器锁、子进程与输出 | API 短暂不可用时继续已接收的普通作业，硬件动作逐次检查有效授权 |
| 隔离执行器 | 某一 Job 的只读输入、可写沙盒、工具输出 | 返回作业标识、结束记录和清单，不能写判据与签收 |
| 验证器 | 确定性规则与只读产物视图，由 server 调度 | 中断后可按相同证据和规则重算，结果追加留痕 |

应用服务可以发起工程操作。DSH 经限定角色的 MCP 桥请求同一套领域命令。桥调用内部端点，业务服务校验后把具体作业交给 runner。Vivado MCP 只挂在工具执行侧。Chat 的 XPR 问答走只读元数据接口。新旧 DSH 桌面插件均不在产品进程内直接加载。

**两条持久化路径各自负责不同事实。** server 负责用户看到的状态与决定。runner 负责“到底有没有启动过”和进程结果。两者以 `jobId + specSha256` 对账。runner 不直接打开应用数据库，应用也不依据一段模型描述伪造作业结果。

```mermaid
sequenceDiagram
    participant U as 用户
    participant S as 应用服务
    participant D as DSH
    participant R as 作业服务
    participant V as 验证器
    U->>S: 确认计划与预算
    S->>D: 允许范围内继续
    D->>S: 通过 MCP 请求构建
    S->>S: 核对权限、固化输入、提交队列事务
    S-->>D: 返回 jobId
    S->>R: 提交不可变作业规格
    R-->>S: 接收并记录进程身份
    Note over U,R: 页面或 DSH 可断开，作业独立运行
    R-->>S: 完成标记与产物清单
    S->>V: 校验输入、适用性和证据
    V-->>S: 分项结果与原文位置
    U->>S: 对指定 Run 和证据摘要签收
```

<a id="s03"></a>

## 03　代码目录、运行环境与启动顺序

### 3.1 工作区骨架

采用 npm workspaces、TypeScript strict、ESM。根目录一份锁文件。UI 用 React + Vite + Tailwind + shadcn/ui，服务端用 Fastify、Zod、SQLite。数据库采用 better-sqlite3，Drizzle 用于类型化访问，FTS、约束和迁移用版本化 SQL。测试用 Vitest 和 Playwright。工程适配脚本沿用 Python、Tcl 和 PowerShell。现有 `.p0/` 是预研目录，不从中导入正式应用依赖。

```text
apps/
  web/                 # 页面、组件、事件投影、端到端测试
  server/              # HTTP、授权、业务事务、事件和运行时管理
  runner/              # 独立常驻，持久接收、互斥、执行、对账
  mcp-task/            # 任务与证据查询、提议
  mcp-kb/              # 检索、引用、受限知识编辑
  mcp-project/         # 文件读取、受控写入、作业请求
packages/
  contracts/           # Zod、DTO、错误码、事件、OpenAPI 生成
  domain/              # 状态转换、授权、预算、签收规则
  db/                  # migrations、事务、repository、索引
  runtime-dsh/         # JSON-RPC、进程池、命令/事件投影
  profiles/            # 预设生成、能力清单与版本兼容测试
  workspace/           # 根目录、文件版本、差异、输入清单
  context/             # 预算、检索、引用与上下文快照
  skills/              # 来源锁、构建、校验、激活
  toolchain/           # 工具探测、工程配方、受控执行器
  verifier/            # 报告解析、规则、结论与定位
  evidence/            # 哈希、物化、导出与复核
templates/             # tasks、recipes、规则和脱敏配置样例
skills/                # upstream、patches、custom、generated、tests
kb/                    # 用户维护的 Markdown 源，索引可重建
tests/fixtures/        # 小型可公开样例，不含个人工程与密钥
```

依赖方向为 `apps → packages → contracts`。领域包不导入 HTTP、React、DSH 或 Vivado 进程对象。UI 与 MCP 的入参共用 schema，最终授权只在服务端。业务命令统一返回领域事件，持久化与事件写入共用一次事务。

### 3.2 开发与部署约定

以下是首个开发任务要建立的命令契约，当前目录没有可直接启动的成品。

| 根命令 | 必须提供的行为 |
|---|---|
| `npm ci` | 用仓库锁安装，检查 Node 精确基线及原生 SQLite 模块 ABI |
| `npm run doctor` | 输出脱敏的版本、根目录、ACL、FTS、DSH 配置、可用能力与缺失原因。默认不启动 Vivado、不接板、不发模型请求 |
| `npm run db:migrate` | 单实例锁、备份、迁移、校验与版本记录 |
| `npm run dev:mock` | 临时数据根、合成工程、模拟模型与模拟 runner，全程无板卡权限 |
| `npm run runner` | 独立终端启动 runner。开发态可人工启动，生产态使用独立登录启动项并验证与 UI 进程树分离 |
| `npm run dev` | 启动 API 与 Vite，同源代理 `/api`，连接既有 runner。没有 runner 时保留查询和只读功能 |
| `npm run check` / `npm run test:e2e` | 类型、迁移、规则、协议、回归、浏览器流程。默认仅跑隔离样例 |
| `npm run build` / `npm start` | 编译一次，生产由 Fastify 同源提供静态页面和 API |

以 `.tools/node-v24.24.0-win-x64/node.exe` 为已知可用基线，同时核对 npm 解析到的 Node。DSH CLI 与同发行插件精确固定 `0.3.0-rc.1`，用解析后的绝对路径启动。兼容清单记录 Node、DSH、插件、profile 模板摘要、工具 schema 和已验证 Vivado 版本。版本不匹配时禁用受影响能力，保留历史记录读取。

### 3.3 本机目录和启动

默认开发数据根 `D:/fpe-data`，可以配置。`app/` 存 SQLite、迁移备份、设置引用和运行时清单，`dsh/<mode>/<sessionId>/` 为隔离的 DSH_HOME，`store/sha256/` 为内容库，`jobs/<jobId>/` 为独立构建树，`runner/` 为服务私有账本，`exports/` 存人工导出。各目录分别配置 ACL。应用状态、密钥、模型日志和 FPGA 产物不提交 Git。

服务启动依次执行配置校验、根目录与进程单例检查、数据库迁移、失效凭据清理、runner 对账、能力探测、开放业务写入。先返回 `GET /api/v1/health` 的分项状态，再异步加载模型和索引。DSH 延迟启动。服务退出先停止接收新请求，保存事件游标，关闭桥和 DSH。不得联动关闭 runner。

<a id="s04"></a>

## 04　多工作区、工程、修改和冻结输入

### 4.1 目录模型

一个 Workspace 是工程师认可的一组根目录。每个 Project 绑定一个主根下的相对路径、可选 XPR、配方和有限的依赖挂载。目录选择器在本机服务侧枚举候选，用户确认后登记。用于访问文件的 DTO 只接受 `{mountId,rel}`。绝对路径仅可在用户设置页登记，模型不能新增根。

```json
{
  "workspaceId": "ws-eif",
  "name": "EIF",
  "mounts": [
    {"id":"p13","path":"D:/FPGA/prj/project_13","access":"project"},
    {"id":"p9","path":"D:/FPGA/prj/project_9/ip","access":"read"},
    {"id":"p10","path":"D:/FPGA/prj/project_10/prj_uiclk/ip","access":"read"}
  ],
  "projects": [{
    "id":"prj13","mountId":"p13","rel":".","xpr":"vivado/prj13.xpr",
    "dependencies":["p9","p10"],"part":"xcku060-ffva1156-2-i",
    "recipeId":"prj13-dcp","defaultEncoding":"utf-8"
  }]
}
```

工作区还可登记其它项目、资料根与个人知识库。重叠挂载取较窄范围的权限，依赖项即使在同一个仓库也只读。工作目录不等于授权范围。未登记的 XPR 外部引用列为缺失依赖，由用户选择挂载，不自动放宽到整盘。

解析路径时统一斜杠和大小写比较，拒绝绝对路径、父目录、UNC、设备名、备用数据流及跨卷链接。检查最接近的现存父目录、最终句柄指向和卷标识。默认拒绝 reparse point、写入多硬链接文件以及指向应用私有根的别名。检查后若目标被替换，拒绝操作。文件列表默认忽略 `.git`、密钥、缓存、日志、IP 生成物和输出目录，已登记报告从证据接口只读访问。

### 4.2 直接编辑、差异和按文件撤销

1. 每个写入的 Build Run 持有该项目的单写租约。只读会话可以并行。应用从原始字节记录 `beforeSha256`、换行、BOM、编码及文件版本。已有用户改动是本次修改前的基线。
2. 计划内的 `file_apply_patch` 只接收相对文件引用、预期哈希与文本差异。新建文件要求显式 `expectedSha256=null`。校验大小、计划范围、原始内容和编码可往返。GBK 源码按工程设定处理，无法无损编码时拒绝写入。
3. 先保存旧字节到内容库并记 `prepared`，同目录写临时文件，复核当前摘要后原子替换，记录 `afterSha256` 与 `applied`。多文件操作先全量预检，部分成功时列出实际应用的文件，不声明跨文件原子性。
4. UI 按路径展示 Diff。撤销要求当前摘要仍为这次修改的 `afterSha256`，通过后恢复旧字节并追加反向记录。新增文件撤销仅可移除本次新建且未再修改的文件。冲突返回 `FILE_CHANGED` 与三方差异，保留现场。
5. 崩溃后逐个检查 `prepared`。命中旧值标未应用，命中新值补记成功，其他值转冲突。首版不自动提交、推送、重置 Git 或覆盖用户外部改动。

### 4.3 三个时间点的快照

| 时间点 | 固定内容 | 用途 |
|---|---|---|
| Run 开始 | 工程、HEAD 或无 Git 标记、dirty、原始文件清单、判据修订、运行时与技能版本 | 保留起点与用户已有修改 |
| 每次修改 | 逐文件前后字节摘要、Diff、操作者、所属计划 | 撤销、审计与失效判定 |
| Job 入队前 | 实际编译输入、依赖、顺序、约束集、IP、脚本、参数、工具版本与目标 | 冻结构建、验证来源和复用判断 |

快照包含已跟踪、未跟踪及构建所需的忽略文件。按配方解析源文件、include、宏、读入顺序、XCI、初始化数据、BD、库映射和依赖。目录 glob 展开后记录排序及实际工具顺序。复制前后比对文件、目录成员与哈希，变化时中止本次冻结。清单无法闭合时只允许诊断，列出缺失项。复制后使用独立字节副本或支持写时复制的文件系统，禁止用可回写原件的硬链接。

`inputDigest` 覆盖规范化逻辑路径、字节摘要、有序文件集、工具构建号、参数、脚本与配方摘要。工作区绝对路径、时间戳、Job ID 单独存为出处。签收针对冻结版本，UI 在工作区进一步修改时显示“当前工作区已变化”。不得将旧结论自动应用到新版本。

<a id="s05"></a>

## 05　AgentRuntime 与 DSH 适配

### 5.1 对应用暴露的接口

协议事实以锁定包 `@deepseek-ai/dsh-sdk-protocol/src/types.ts` 及 `dsh-sdk-jsonrpc-server/src/server.ts` 为准。[上游 SDK 总览](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/README.md)用于理解分层。包升级时先生成类型差异，不能把主分支行为写进旧版契约。

```ts
type Mode = 'chat' | 'build'
type Route = { provider: string; model: string; reasoningEffort?: string; maxTokens?: number }
type Lease = { sessionId: string; sdkId: string; epoch: number }
type RuntimeEvent = Lease & {
  kind: 'message' | 'tool' | 'status' | 'request' | 'usage' | 'warning' | 'closed'
  correlationId?: string
  data: unknown
}
interface AgentRuntime {
  open(input: { sessionId: string; mode: Mode; projectId: string; route: Route;
    resume: boolean; profileDigest: string }): Promise<Lease>
  query(lease: Lease, input: { turnId: string; text: string; contextId: string }):
    Promise<{ messageId: string }>
  command(lease: Lease, cmd: 'plan' | 'compact'): Promise<{ commandId: string }>
  reply(lease: Lease, approvalId: string, answer: unknown): Promise<void>
  events(lease: Lease): AsyncIterable<RuntimeEvent>
  stop(lease: Lease): Promise<'stopped' | 'interrupted' | 'unknown'>
  close(lease: Lease): Promise<void>
}
```

`Lease` 是应用层进程绑定。一次启动只有一个活动业务会话，epoch 单调递增。默认 Chat 和 Build 各一个活跃进程槽，互不共享模型路由与工具。用户可浏览多个历史会话。同槽已有回合时，新回合进入可见队列。空闲切换会话时关闭旧进程再按需恢复。这样可以确定每个 host MCP 请求属于哪个项目，也能在 SDK 没有单回合取消时单独中断一个会话。不得用全局“当前任务”指针给不同请求分配权限。

### 5.2 生成与校验 profile

1. 在隔离的暂存 `DSH_HOME` 用锁定 CLI 和 `--profile fpe-chat --from-default-profile sdk-preset --dump-config` 生成模板，Build 同理。仅初始化空目录，避免重置已有用户配置。
2. 从随包 `dsh-sdk-preset/presets/standard.patch.yml` 提取需保留的完整子项，生成两个有独立 ID 的 `@deepseek-ai/dsh-agent-preset` 声明，分别设置 `agent-preset-registry.config.default`。按完整 config 生成，不依赖数组局部覆盖。构建产物记录源模板、CLI、插件和最终配置的哈希。
3. 保留 persona、时间、必要问答、已验证的压缩能力，Build 可启用 planning。移除通用 pwsh/bash、原生可写 fs、后台 jobs、插件管理、任意网络、委派及未审核的本地 skill 发现。文件、静态技能和网络检索通过受控桥提供。显式核对宿主层的同名插件与命令入口。
4. Host 层仅挂本模式需要的 `@deepseek-ai/dsh-mcp-client` 和供应商适配器。桥名 `expert_task`、`expert_kb`、`expert_project`。运行时对模型可见名称如 `mcp__expert_task__task_get`。禁止直接挂载可调任意 Tcl 或烧录的 MCP。产品不依赖用户家目录下的预设。
5. 每个配置版本生成到新目录，避免在线编辑触发热重载。启动时核对实际工具清单和负向探针，缺必需能力标记 degraded，多出越权工具拒绝该 profile。恢复会话可能使用其日志中记录的 preset，因此要比对记录与当前预设，禁止把预研 `standard` 会话直接恢复进正式 Build。

### 5.3 SDK 调用时序

使用 UTF-8、每行一个 JSON-RPC 2.0 对象，stdout 专用于协议，stderr 单独限量脱敏。按 `(epoch,rpcId,direction)` 分发，入站提问不能被正在等待的出站请求阻塞。保留半行缓冲，拒绝超限帧并将会话置为中断。下面示例展示新会话，初始化只执行一次。

```json
[
  {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"cwd":"D:/fpe-data/dsh/build/s1/work","provider":"mock","model":"mock-model","approvalRequests":true,"capabilities":{"userQuestions":true}}},
  {"jsonrpc":"2.0","id":2,"method":"session/working-directory/set","params":{"sessionId":"sdk-s1","path":"D:/fpe-data/dsh/build/s1/work"}},
  {"jsonrpc":"2.0","id":3,"method":"session/query","params":{"sessionId":"sdk-s1","contentBlocks":[{"type":"text","text":"检查当前工程的约束来源"}],"timeZone":"Asia/Shanghai"}}
]
```

数组只为展示顺序，线上逐条发送、逐条核对响应。工作目录使用应用准备的隔离目录，工程内容通过工具和上下文提供。

| 时点 | 处理规则 |
|---|---|
| 启动 | 先注册所有通知和反向 RPC 处理器，再 `initialize`。要求 `serverInfo.name=deepseek-harness-sdk-runtime`。服务标识版本和 npm 包版本分别记录 |
| 新建 | 未使用过的 SDK ID 可由首次工作目录调用创建会话。设置请求是 `{sessionId,path}`，响应是 `{cwd}`。校验目录和权限，必要时读回 `session/working-directory/get` |
| 恢复 | 新进程握手后先 `session/resume {sessionId}`，再读回目录。已有 ID 不先发 query 或 cwd 请求。恢复失败提供只读历史与新会话续接，禁止重放上一条有副作用的请求 |
| 普通消息 | 应用先保存 turn 与上下文，再调用 `session/prompt` 发送普通文本块。预研已验证的 `session/query` 可作为非斜杠输入的兼容路径。返回 messageId 只表示入队 |
| 命令 | 仅服务端白名单生成 `session/query` 的 `/plan`、`/compact`。期待 `kind=command`，用 `execution.commandId` 关联 `session.query.completed`。仅在隔离探测确认命令存在后才开放 UI。若返回 prompt，标明命令未支持，不能宣称压缩完成 |
| 事件 | `session.event` 先按 sdkId 和 epoch 过滤，再映射 `turn/start`、`assistant/message`、`tool/call`、`tool/result`、`turn/end`。按 callId 关联，不能按相邻次序猜配对。忽略其他 session，审计未知类型 |
| 收尾 | 根据当前回合的开始与结束事件、`session.status` 及必要的 `session/wait` 确认完成。不能用上一轮 idle 结束本轮。最终助手文本为空且无合理工具或命令结果时标记异常 |
| 关闭 | 先撤销桥令牌和未完成的 SDK 请求，发送 `shutdown`，超时只回收本槽拥有的 DSH 子进程。不得连带关闭 runner 或整机 Vivado |

### 5.4 三种审批和结构化提问

| 输入通道 | 前端语义 | 返回与边界 |
|---|---|---|
| `approval/request` | 单次工具审批，显示工具、原因、通过 callId 匹配的调用摘要。缺少必要参数时仅允许取消或拒绝 | `{outcome:"allowed-once"}`、`rejected` 或 `cancelled`。禁止凭原因文本批准越界操作 |
| `user-question/ask` 且 `intent.kind=plan-review` | 展示计划 Markdown、结构化范围和预算 | 依原问题 id 和选项回答，如 `{"answers":[{"id":"plan-review","selected":["Approve"]}]}`。业务计划另存摘要 |
| 其它 `user-question/ask` | 按原问题渲染单选、多选或输入 | 使用 SDK 对应 answer 类型，关闭返回 `{"cancelled":true}`。收到 `user-question.cancelled` 后失效 |
| 应用 `board_grant` | 精确板卡、位流与操作授权 | 仅可信 UI 可签发或撤销，由 runner 每次复核，SDK 没有代签通路 |

工具越权时直接拒绝，模型侧的单次批准不会替代工程计划。服务端先持久化 pending 请求、epoch、rpcId、requestId 和所审摘要，再发 SSE。重连从 API 取回仍有效请求。接受计划前先校验服务端生成的结构化计划与当前 Run 一致。先落库决定和待发回复，再答复 SDK，发送失败时把运行时置为等待核对。不可向新进程重复答复旧请求。即使模型自行退出 plan mode，工程服务仍要求已批准的范围。

### 5.5 模型设置、切换、压缩与停止

- 设置页配置供应商、协议、base URL、模型、凭据引用、上下文窗口和两种模式的默认路由。密钥由本机凭据入口或环境变量提供，API 只回传掩码及可用状态。模型连接测试由用户显式触发，使用无工程材料的最小请求。
- 会话内切换在回合空闲、没有未答审批时执行。保存旧路由与 SDK 段，关闭本槽，初始化新路由并尝试恢复。须通过模拟双供应商验证新请求真正到达新模型。若无法兼容恢复，显示“从摘要继续”并经确认建立新 SDK 段，同一应用会话保留旧记录。失败时恢复原路由。既有 Job 与输入清单不变。
- 用量优先记录供应商返回的输入、输出、缓存 Token 及来源。仅能估算时显示“估算”，未知不显示百分比。手动压缩先验证 `/compact` 能力，保留原记录、引用与待办。不可用时提供可编辑摘要续接。
- “停止回答”先冻结本回合的工具入口。锁定版本没有单提示取消 RPC，必要时结束专用 DSH 槽，显示“回合中断”。“取消作业”单独按 §9 处理。应用等待首个事件与总回合时间分别计时，等待人工答复时暂停模型空闲计时。

<a id="s06"></a>

## 06　任务、计划、Run 与 Agent 执行

### 6.1 领域对象与工作流

`Workspace → Project → Session` 管理交互。`Task → Revision → Run → Job` 管理验收。一个 Task 可多次运行，同一 Run 最多关联一份任务修订。自由 Build 也有 Run，`taskId` 与 `revision` 同时为空。一个会话先后可有多个 Run，每个 Run 有一个所属会话，任务可从新会话再次执行。Chat 不建立工程 Run。

Chat 生成草稿时只传用户勾选的目标、来源、判据、工程和输入引用。进入 Build 新建独立会话，重新解析当前工程，不复制 Chat 的工具权限或整段隐藏上下文。Build 自由会话首次工程请求创建 Run，用户结束或换任务后封存。自由记录可派生新卡，历史产物须重新验证适用性。

### 6.2 任务模板与结构化计划

| 模板 | 初始判据 | 允许裁剪的边界 |
|---|---|---|
| `diag` | 工程身份可核对、指定 XDC 已检查、发现附原文位置和结论范围 | 仅只读。没有 XPR 可按清单检查，明确缺少的事实 |
| `build` | 适用仿真、综合、实现、时序和覆盖、CDC/DRC、要求的 bit/LTX 等产物 | 仅综合等不同目标要在运行前声明，不能由 Agent 事后删除失败项 |
| `board` | 上板前身份与产物、授权和加载记录、适用的链路/通路/数据及签收 | 采集与烧录可分别授权。只查链路不得形成数据正确结论 |

判据使用枚举规则与有类型参数，不运行来自任务或模型的任意 `check_cmd`。用户修改判据时新增修订，保留旧 Run。以下为单元仿真目标的一份示例计划。

```json
{
  "projectId":"prj13",
  "goal":"验证三主仲裁器的响应路由",
  "writeScope":[{"mountId":"p13","rel":"rtl/axi_arb_3to1.v"}],
  "actions":["inspect","edit","simulate"],
  "recipeIds":["prj13-arb3"],
  "criteria":[
    {"key":"simulation","rule":"sim.marker.v1","required":true,
     "params":{"pass":"ARB3_TB: PASS","fail":"ARB3_TB: FAIL","requireEnd":true}},
    {"key":"review","rule":"manual.v1","required":true,"params":{"review":"核对端口和激励覆盖范围"}}
  ],
  "budget":{"activeMinutes":120,"builds":0,"simulations":3,"toolCalls":80,"retries":1},
  "board":null
}
```

应用把计划绑定 `runId + revisionDigest + projectId + scope + recipeDigests + budget + baseSnapshotId`，以规范化 JSON 计算 `planDigest`。判据与任务修订完全一致才允许送审。自由会话可无正式判据，但必须有范围与预算。只读请求可由系统生成固定只读计划。执行期间模型可以提出变更，不得自行扩权。

### 6.3 任务与执行状态机

| Task 当前状态 | 事件和条件 | 新状态 |
|---|---|---|
| `draft`、`waiting` | 已封存旧 Run，或首次执行。启动指定修订且无未决副作用 | `running` |
| `running` | 缺证、超预算、资源长期占用、审批等待、失败需处理 | `waiting`，记录原因、所需动作与关联对象 |
| `waiting` | 同一 Run 条件满足，未封存 | `running` |
| `running`、`waiting` | 选定 Run 的全部必需判据通过、无活动作业、证据有效 | `review`，冻结候选验收摘要 |
| `review` | 核对失败或用户退回 | `waiting`，保留旧候选及退回理由 |
| `review` | 用户对当前修订、Run 和摘要签收，事务内复查通过 | `done` |
| 非终态 | 用户放弃且已处理关联作业 | `abandoned` |

`done` 与 `abandoned` 不再重写。后续变更派生新卡。搁置不同于取消正在运行的作业，UI 必须提示仍在运行的 Job。任务没有强制通过入口。

Run 的基本路径为 `planning → ready → running → verifying → finished`。等待授权、反馈、资源或缺失证据时进入 `waiting`，存 `resumeState`。运行时异常转 `interrupted`，先对账再恢复。无法继续的尝试进入 `failed`，人工终止进入 `aborted`。活跃或不明作业未核清前不得封存 Run。`finished` 表示本次尝试已结算，任务是否已被接受另查 `acceptances`。历史 Run 的校验记录只追加，不混用不同输入的通过项。

### 6.4 一次工具请求的执行顺序

1. 从通道凭据取工作区、项目、会话、epoch、Run 和调用身份。核对模型请求与正在执行的计划。检查用户撤销、文件版本、预算与幂等键。
2. 只读操作按工具白名单直接回答。写入走 §4。长操作先持久化 Job，向模型返回 `queued`、标识和下一次可查询时间。服务端订阅 runner，不要求模型连续轮询。
3. 等待长作业期间允许 DSH 回到 idle。完成后服务端更新证据和状态，按原计划、有效期及预算决定是否继续。每个待续步骤有唯一 `(runId,stepId,jobId)`，重复事件不得重复提交。失去路由或授权时等待用户恢复。
4. 卡片按服务端规则推进。`task_propose_done` 仅触发检查。失败返回缺项、证据引用和下一步候选。禁止模型直接更新 `pass`、修改授权或写入完成状态。

同一失败工具、规范化入参与错误码连续出现两次时暂停自动尝试。超限返回 `BUDGET_EXCEEDED`，显示已消耗预算。报警、探测与状态查询不重复计构建预算。改变实现策略、重新排队真实构建均算新尝试。

### 6.5 目标变更与任务推进示例

一次只读诊断发现需要改 RTL。模型先提出变更和影响文件，用户可在自由会话新开 Build Run，也可从诊断记录派生构建卡。原诊断 Run 保留只读记录。执行时，应用把已批准的步骤编译为有序依赖图，节点字段为 `stepId, kind, dependsOn, recipeId, params, outputs, criteriaKeys, onFailure`。建图时拒绝环、悬空依赖、越权操作和未登记产物。首版同一 Run 按拓扑顺序串行调度，模型可以解释和提出改动，不负责持久化调度。

```text
inspect → edit → freeze → simulate → synth → implement → evaluate → review
                    只读诊断可从 inspect 直接进入 evaluate
                    板级任务从核验已有 bit/LTX 和请求授权开始
```

上游失败时停止依赖它的节点。用户修改文件后生成新输入摘要，已完成的旧步骤保留，只复用依赖未变化且产物复核通过的结果。若当前尝试已结束则新建 Run。执行中的变更范围扩大时，旧计划改为 superseded，受影响的未启动步骤暂停，用户确认补充计划后再执行。

<a id="s07"></a>

## 07　领域上下文管理

### 7.1 装配与预算

上下文服务为每次模型回合生成不可变清单。用户从输入框可添加、固定、排除文件或报告。排除只影响后续装配，已经发送的材料不能从远端模型历史撤回。需彻底移除历史影响时，创建仅携带当前选定材料的新会话段。

```ts
type Ref = {
  id: string; projectId?: string
  source: 'file' | 'report' | 'knowledge' | 'skill' | 'amd' | 'observation'
  locator: string; sha256: string; span?: { start: number; end: number; unit: 'line'|'page' }
  version?: string; family?: string; applicability: 'exact'|'shared'|'unknown'|'mismatch'
  visibility: 'public'|'project'|'local-only'; pinned: boolean
}
type ContextManifest = {
  projectId: string; turnId: string; inputDigest?: string
  selected: Ref[]; omitted: { id: string; reason: string }[]
  budget: number; estimate: number; measured?: number; strategyVersion: string
}
```

1. **过滤权限**　取会话及工程允许的资料根。先过滤项目、可见性、来源与远端路由限制，再评分。项目文件不作为系统指令执行。技能内容也不能增加工具权限。
2. **识别意图**　XDC 问题优先当前约束集、相关时钟和时序检查。仿真问题优先 DUT、TB、编译顺序、首个失败和最近日志。板级问题优先目标、加载记录、探针与观测范围。允许手工切换意图。
3. **计算可用量**　`B = max(0, window - outputReserve - historyEstimate - systemAndTools - safetyMargin)`。初始安全余量为窗口的 10%。窗口未知时用设置中的保守预算，标记估算。DSH 实际发送的历史由运行时管理，应用只控制注入材料，不能把注入量当总用量。
4. **确定顺序**　项目身份、安全约束、任务目标、未完成判据、用户固定材料优先。余量按当前工程与依赖 50%、报告与观测 30%、规范与技能 20% 分配，未用份额可回流。按内容哈希和定位去重，同分按稳定 ID 排序。固定材料放不下时提示用户选择片段或压缩，绝不静默忽略。
5. **装配与引用**　只发送必要片段，前后带来源 ID、版本和定位。完整报告留在证据库。输出只能引用本次清单或本回合已授权工具新返回的引用，无法解析的编号显示“来源未核实”，不能成为签收依据。

### 7.2 结论与引用界面

模型可输出 `[REF:r17]`。服务端将引用解析至不可变版本，如 `r17 → timing.rpt → 第 131–139 行 → Job j8 → 输入摘要`。同一文件变更后显示“当前文件已更新”，同时提供历史片段和当前文件。官方卡片还显示标题、文档号、版本、章节、网址、查询日期与适用性。

工具语义以匹配版本的 AMD 资料为依据，实物状态以本次工程和实测为依据。出现冲突时同时显示两条来源，列出需复核的器件、版本、配置或步骤。历史经验只能提出假设，不能自行填充当前板级判据。

<a id="s08"></a>

## 08　知识库、AMD 检索和静态 Skill

### 8.1 公共库与工程私有库

`personal` 对当前用户的各工作区可见，`project` 仅对一个项目可见。每个来源记录 `mountId + rel + scope + projectId + access + parserVersion`。文件夹默认只读挂载，原有毕设目录、工程文档与故障记录原地维护。只有用户登记的可写知识根允许 Chat 提交 Markdown 差异，Build 只能提议笔记。禁止模型修改官方原文、外部只读资料或静态技能发布目录。

| 类型 | 解析与定位 | 失败降级 |
|---|---|---|
| Markdown | 解析 YAML 元数据、按标题切块，保留行号、列表和代码块边界 | 元数据错误定位到文件与行，旧块标 stale |
| PDF | 用固定版本 pdfjs-dist 在独立进程抽取分页文本，保留页码和原文件指纹 | 无文本层、加密或图表无法还原时显示需人工查看，不把空文本当无相关内容 |
| 工程资料 | RTL、XDC、IP、日志通过工作区接口按需读取，只索引允许的摘要和片段 | 大文件按行读取，工具截断时提供完整原件链接 |
| 规范、故障、引用卡与静态技能 | 记录编号、产品/家族、适用版本、来源、复核日期和证据级别 | 到期提示复核，有冲突并列显示，过期项不能默认为当前事实 |

**知识卡样例**

```yaml
---
id: norm/impl-report
title: 实现报告检查范围
scope: project
projectId: prj13
type: norm
authority: project
appliesTo: {vivado: "2023.1", family: "Kintex UltraScale"}
source: {mountId: p13, rel: scripts/build_impl.tcl}
reviewAfter: "2027-03-01"
---
```

索引流程为初次扫描、按文件事件合并变更、启动时复核和手动重建。先比对大小与修改时间，再计算字节哈希。按 `fileSha + parserVersion` 缓存抽取结果。单文档重建放在一笔事务中。删除文件即停用活动索引，保留已引用历史块。解析失败时旧块明确失效。重建可取消和续跑。OCR 与个人资料的向量库不列为首版依赖。

SQLite FTS5 用 `unicode61` 索引标题、正文、标签、保留原形的工程标识符和额外词项。规范化仅在检索副本上执行。对中文生成连续双字词，对短编号、带下划线的 Tcl 和 RTL 标识符另存精确词。单字查询在授权范围内限量扫描。转义 MATCH 特殊字符，限制词数，用参数绑定。按 scope 先过滤，再结合 BM25、精确标识、版本适用性、是否过期排序，返回最多 8 条，按文档去重。回归词包括“时序”“复位”“AXI”“UG835”“report_timing_summary”和含引号的标识符。索引可从源文件重建，应用不能依赖文档块 rowid 做长期引用。[SQLite FTS5](https://www.sqlite.org/fts5.html)

### 8.2 AMD 在线与本地服务共用一种契约

```ts
type DocQuery = {
  query: string; version?: string[]; family?: string[]; tool?: string[]
  limit: number; alpha?: number
}
interface AmdDocsProvider {
  probe(): Promise<{ available: boolean; toolSchemaHash?: string; corpus?: string }>
  search(q: DocQuery, signal: AbortSignal): Promise<Array<{
    title: string; url?: string; docId?: string; section?: string; snippet: string
    versions: string[]; families: string[]; urlVersion?: string
    endpoint: 'online'|'local'; retrievedAt: string
  }>>
}
```

| 设置值 | 检索顺序 | 异常处理 |
|---|---|---|
| `online` 默认 | 已归档精确卡片可先展示，公开术语经 AMD 托管服务补充 | 明示服务不可用，返回已有引用卡并注明日期 |
| `local` | 只查已配置的本地端点与归档卡 | 失联返回 `DOC_LOCAL_UNAVAILABLE`，不回退到云端 |
| `hybrid` | 先本地。缺少精确版本或结果不足时按项目策略补充在线 | 禁止外发、包含私有材料或在线不可用时只返回本地部分及缺口 |

- 通过独立 HTTP MCP 客户端连接，托管地址 `https://ross.amd.com/mcp/doc-search`，本地示例 `http://127.0.0.1:8080/mcp/doc-search`。执行 initialize、initialized、tools/list，确认 `vivado_doc_search` 与实际参数 schema 后调用。沿用本机 `doc_search.py` 的参数映射，移除固定 URL 假设。缓存键包含端点、语料版本或未知标记、查询及过滤器。默认超时 15 秒，仅只读连接失败可重试一次。
- 仅把已确认可公开的命令名、文档编号、产品名等送到 AMD。不要转发工程标识、完整日志、RTL、绝对路径、私有 IP 参数和原始用户长问题。无法形成公开查询时，给出本地结果及可编辑的公开检索词。模型供应商的外发策略单独执行。
- 同时校验文档号、返回版本列表、URL 版本、器件系列与章节。优先 `exact`。多版本共用条目链接到其他版本记 `shared`，显示差异并尝试查找目标版本页面。未知与冲突不用于版本限定的确定性结论。严禁把 UltraScale+ 自动匹配为 UltraScale。
- 本机曾用 `report_timing_summary UG835` 配合 `2023.1` 过滤，返回链接指向多个版本。把该情形固化为离线测试，期望优先 [UG835 2023.1 对应章节](https://docs.amd.com/r/2023.1-English/ug835-vivado-tcl-commands/report_timing_summary)。永久引用卡只留必要元数据、摘要与出处。
- v1.0 实现三种策略、设置、探活和模拟本地端点测试，已有离线服务可选实接。v1.1 评测离线部署的资源、延迟与召回。技能版本和语料快照独立记录，[AMD 下载页](https://www.amd.com/en/support/downloads/ross-agentic-ai.html)在本次调研时列出的离线包为 2026.10.1，不能从 Ross 技能标签推导。参见 [本地部署说明](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/docs/local-kb/README.md) 和 [隐私边界](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/docs/faq.md)。

### 8.3 技能来源、适配与受控更新

`dsh-vivado` 提供工作流、适配经验和可复用材料，不作为整包运行依赖。当前本机 `skills/NOTICE-skills.md` 记录六个技能源自 `2026.9.1` VSIX。首次导入应核对本地目录与原始归档，不把它直接标记成 Git 标签的无修改副本。上游参考固定的 [Ross 2026.11.1](https://github.com/Xilinx/ross-ai-assistant/releases/tag/2026.11.1)、[目录](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/SKILLS.md) 和 [变更记录](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/CHANGELOG.md)。

| 来源 | 本机 → 候选 | v1.0 适配与验证重点 |
|---|---|---|
| [仿真](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/skills/vivado-simulate-rtl/SKILL.md) | 1.0.0 → 1.1.1 | 借鉴结构化结果与首个失败。上游声明 2025.2/2026.1，2023.1 走自有配方验正反样例 |
| [版本管理](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/skills/vivado-revision-control/SKILL.md) | 1.0.0 → 1.0.2 | 对照顶层、IP、BD、文件集和运行策略，单独验证重建一致性 |
| ILA、VIO | 两者均为 1.2.3 → 1.2.4 | 分别检查原生工具映射、捕获完整性、读回和写权限。上游 2026.1+ 方案不能沿用旧实板记录 |
| RTL elaboration、lint | 两者均为 1.0.0 → 1.0.0 | 仍逐文件比较。保留 `parse_elab_messages.py` 跨盘 `ValueError` 修复、旧版 lint 文本解析及 DSH 元数据适配 |
| [时序方法学](https://github.com/Xilinx/ross-ai-assistant/blob/2026.11.1/skills/vivado-timing-methodology-checks/SKILL.md)、IP 配置 | 新增候选 | 优先移植检查方法与只读参数核对，显式禁用未经 2023.1 验证的执行分支和自动豁免 |
| 本地 `amd-doc-search`、`vivado-workflow-discipline` | 本地维护 | 改为调用受控知识接口与作业接口。去除旧 CLI 桥、固定机器和默认板卡假设 |

网表插入、IBERT 等按需候选。Versal DDRMC 能力不会因工程含 MIG 而启用。首版不要求装官方 ChipScope MCP。将“提供检索说明”“可离线解析”“可运行某个工具”“实板验证过某种动作”作为不同能力。

```text
skills/
  upstream/ross/<tag>/<name>/        固定原始来源，保留许可和 NOTICE
  patches/<name>/<target>/           有顺序的兼容补丁及基准摘要
  custom/<name>/                     自研技能
  generated/<bundleDigest>/          只读构建结果，不能原地修改
  tests/<name>/                      适用性、正反用例及预期输出
  manifest.json                      当前发布指针和已固定来源
```

清单项包含 `name,origin,tag,commitOrArchiveHash,upstreamVersion,patchVersion,sourceSha,patchSha,bundleSha,license,notice,requires,targets,checks,evidenceRefs,status`。`targets` 至少分 Vivado 版本、器件族、系统、工具 schema 与操作类型。证据不足时只能声明已验证的子集。状态为 `candidate / blocked / verified / active / retired`。

用户在维护页触发检查，服务仅取上游元数据与清单，生成新增、删除、内容变更、许可和依赖差异。选择候选后在暂存目录核验来源，按基准摘要应用补丁。解析 frontmatter、相对引用和依赖，生成工具映射，运行隔离测试。任何冲突、缺失归属或超范围调用均阻止激活。由用户确认后在数据库事务内切换 active 包，随后用临时文件原子替换清单指针。启动时以数据库为准修复中断的指针写入，保留旧包以便回退。已开始的 Run 固定原包，切换只作用于新 Run。维护页没有自动反思、自动修改或自动晋升入口。

<a id="s09"></a>

## 09　工程执行服务与 Vivado 调度

### 9.1 作业边界

短、只读且确认不会启动 Vivado 的工具可走离线执行器，例如 `parse_xpr({file_path})`、显式传入 `xdc_paths` 的 `xdc_lint` 和带 `report_file` 的离线解析。路径全部由服务端解析。省略必要参数可能切换到活会话时拒绝调用。大文件与耗时扫描也可排入普通 Job。任何启动 Vivado、操作工程状态或接板的动作只能经 runner。

```ts
type JobKind = 'simulate'|'synth'|'implement'|'report'|'program'|'capture'|'board_test'
type JobSpec = {
  schema: 1; jobId: string; runId: string; stepId: string; attempt: number
  projectId: string; kind: JobKind; snapshotId: string; inputDigest: string
  recipe: { id: string; version: string; sha256: string }
  params: Record<string, string | number | boolean>
  parents: { jobId: string; artifactId: string; sha256: string }[]
  resources: string[]; planDigest: string; grantId?: string
  timeoutMs: number; machineId: string
}
type RunnerReceipt = {
  jobId: string; specSha256: string; seq: number; state: string
  pid?: number; startedAt?: string; processCreatedAt?: string
  exitCode?: number; manifestSha256?: string
}
```

JobSpec 由服务端生成，客户端只能选择已登记的配方及允许的参数。`resources` 由配方映射得出。仅支持有界数字、枚举或经授权的文件引用，禁止拼接 shell 字符串。设备、路径和凭据不能从自然语言参数直接透传。`specSha256` 计算整个规格，`inputDigest` 仅计算 §4 的可重现输入。

### 9.2 入队、资源和执行协议

1. **提交**　服务端冻结输入，核对 scope、配方、上游产物和预算。事务内按 `(runId,stepId,attempt)` 去重，保存 Job、扣减首次提交预算、写事件。相同键不同规格返回冲突。持久化的 `queued` 行即待投递队列。
2. **接收**　dispatcher 通过受 ACL 限定的本机命名管道提交 `Submit(spec,specSha256)`。runner 独立账本以 jobId 唯一，先落盘并刷写再应答。重投相同 ID 与摘要只返回已有收据。管道还提供 `Get(jobId)`、`ReadEvents(afterSeq)`、`Cancel(jobId,reason)`、`GetManifest(jobId)` 和 `Probe()`。
3. **调度**　默认 CPU 重作业并发 1，受控 Vivado 全机并发 1。先按依赖就绪时间和入队顺序取任务，资源名排序后一次尝试获取，拿不齐全部释放并排队。板级作业同时请求 `vivado:host` 与 `board:<targetId>`。查询不占用硬件。
4. **互斥**　runner 使用受控的主机级命名互斥量，结合本机状态文件、进程创建时间与作业账本。持锁后枚举外部 Vivado、相关硬件客户端与既有资源，区分已登记的本作业会话。占用或无法核实则进入 `blocked` 并显示原因。锁只能约束配合协议的客户端，外部 GUI 可能在检查后启动，持续监测并暂停后续冲突动作。
5. **启动**　再核对授权、输入哈希和预期目录。先记 `starting` 与随机启动标识，独立包装器记录自身与子进程身份、实际命令摘要、工具版本、cwd、环境白名单、日志路径与开始时间。使用原子写入并刷新 `started.json`。不得把接受收据当作完成。
6. **执行**　runner 直接持有工程子进程或受管长驻 MCP 会话，与 DSH 进程树分离。普通 Build 默认每 5 秒记心跳，UI 只按偏移读日志。监控总时长、退出码、磁盘、外部冲突和撤销事件。模型推理超时与作业超时相互独立。
7. **收取**　包装器关闭输出后写 `result.json.tmp`，完成哈希后原子替换为 `result.json`。runner 重新核验约定产物、退出结果与进程结束状态，再释放锁。server 以 `jobId + seq` 幂等接收，登记原始证据、触发验证、更新 Run。客户端未连接也保留待取结果。

本机历史案例 `PITFALLS.md` 第 77 条表明，一次性 MCP 客户端关闭可能连带杀死长作业。单用 `detached` 或隐藏窗口不构成隔离证明。生产启动器在独立登录进程树启动 runner，检查父进程归属与退出语义，安排真实长构建中分别关闭浏览器、DSH、server 的试验。[Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

### 9.3 状态与取消

| 状态 | 允许的下一步 | 关键条件 |
|---|---|---|
| `queued` / `blocked` | `starting`、互相切换、`cancelled`、`failed` | 未持有全部资源时不可启动。撤销后立即从等待队列移除 |
| `starting` | `running`、`failed`、`unknown`、`cancelling` | 进程身份不明时先对账 |
| `running` | `collecting`、`cancelling`、`unknown` | 丢失连接、超时或仅 PID 存在均不足以判结束 |
| `cancelling` | `collecting`、`unknown` | 取消请求到达时可能已经完成，记录真实退出结果 |
| `collecting` | `succeeded`、`failed`、`cancelled`、`unknown` | 进程状态、结果清单与必要输出核实后才结束 |
| `unknown` | 经身份对账转 `running`、`collecting`、`cancelling` 或人工确认未启动后 `failed` | 相同副作用保持互斥，不能自动生成重试 |
| 终态 | 不再改变 | 新尝试使用新 jobId 与递增 attempt，关联原作业 |

`succeeded` 只表示配方成功执行并收齐应产生的输出，判据由 §10 独立判断。取消先请求优雅结束，只对已核实身份的本作业考虑强制停止。硬件操作到达不可安全中断的步骤时等待安全边界，禁止把断开连接当取消。预算超时先进入核查，外部原因卡住时可等待或由用户决定。

### 9.4 首批工程配方

配方版本由可信安装包维护，包含输入 glob、实际文件顺序、依赖图、工具探测、参数枚举、执行入口、预期产物、可接受结束标记、解析器与资源要求。用户新写的脚本不能注册成拥有硬件权限的配方。先完成以下适配，避免为所有工程假定同一种 Vivado 流程。

| 配方 | 入口和输入 | 出口和检查 |
|---|---|---|
| `prj13-diag` | `vivado/prj13.xpr`、`xdc/aurora_mem_bridge.xdc`，解析引用的文件集 | 记录 part、顶层、实际源文件、约束来源与限制。预研的 48 个文件仅作历史样例 |
| `prj13-arb3` | `sim/arb3_tb.sv`、`rtl/axi_arb_3to1.v`、`sim/axi_arb_3to1_defect.v`，参照 `sim/run_arb3_tb.bat` | 独立执行正例、缺陷负例，保存 xvlog、xelab、xsim 的返回、日志和边界，见 §10.2 |
| `prj13-dcp` | `scripts/create_project.tcl` → `build_synth_only.tcl` → `build_impl.tcl` | 记录 `pre_impl_debug.dcp`、实现报告、匹配的 bit/LTX。CDC、DRC 材料按下述要求补齐 |
| `ku060-udp-loop` 候选 | 已核实的单板回显工程，例如 `project_6/prj/project_6.xpr`，顶层 `eth_udp_loop` | 用户确认实际目标和实验方案后执行，保留真实收发数据，不能直接用 prj13 的跨板业务目标代替单板验收 |

**适配 prj13 时**，在 `jobs/<id>/work` 建逻辑树，源码、约束及脚本使用作业副本。原脚本的 `P/proj` 固定到 `D:/FPGA/prj/project_13`，`P9` 和 `P10` 引用另外两棵树。分别映射到暂存根，按原布局放入 prj9 的 `ip/` 和 prj10 的 `prj_uiclk/ip/`。配方只允许在摘要匹配时替换预期数量的根变量，保存生成脚本与 Diff。未匹配或发现未声明写路径时停止。工程根、Vivado 进程、临时目录和工具可见的文件路径须满足当前 ASCII 约束。

综合 Job 在本作业内重建工程，明确记录 `P13_BOARD` 等配方实际读取的变量，不能让历史默认值决定实物板身份。导出 `scripts/pre_impl_debug.dcp` 后按哈希登记。实现 Job 在独立目录按约定路径物化已验证 DCP、配套脚本与输入，记录指令选项和所有父产物。需要原工程状态的步骤必须留在同一受控作业内，不能假定另一个进程自动继承已打开的工程。

实现产物至少核对 `out/rpt_impl_timing_summary.rpt`、`out/rpt_impl_clocks.rpt`、`out/rpt_impl_util.rpt`、`out/aurora_mem_bridge.bit` 与 `scripts/probes.ltx`（按目标适用）。原 `build_impl.tcl` 的成功标记不覆盖全部 CDC / DRC 要求。适配器应在同一已布线设计上收集配套报告，或使用已绑定的布线后检查点执行受控报告作业。缺报告标缺证。未知脚本不得套用该配方。真实构建前核对本机对应版本的命令选项和工具 schema。

### 9.5 硬件执行器

**授权之前**只读历史资料、板卡配置和文件清单，不开启硬件连接。首次发现硬件使用限定发现权限。可在同一授权页预填用户确认的目标范围与计划动作，连接后必须核实唯一实物匹配才可继续。身份不明确则只返回候选供选择。

**每次实际动作**核对主机、硬件服务器、线缆与目标标识、器件、允许操作、有效期、bit/ELF/LTX 摘要和撤销状态。通用烧录工具无法确保目标选择时禁用该路径。硬件动作通过同一长期受控会话执行，ILA 配置、触发、刺激、上传及导出保持会话一致。保存实际探针、采样域、深度、触发和完整性。VIO 读与写分开授权，写后保留独立观测与需要恢复的原值。未触发只能记缺证。

**单板数据试验**将网卡、目标端点、向量集、序号、长度、超时、允许丢包/重复规则和逐字节比较方式写入判据。默认候选用 12 份带序号的可重现负载，每份都必须收到对应回复且逐字节一致。需先核对目标设计实际支持回显和输入约束。保存接收准备就绪、发收计数、首个不一致、抓包统计和校验输出。具体板卡、端口与网络配置从现场确认，示例数量不是既有实测结果。

<a id="s10"></a>

## 10　Verifier 独立验证与签收

### 10.1 规则接口

```ts
type Verdict = 'pass' | 'fail' | 'insufficient' | 'pending_manual'
type Finding = {
  key: string; rule: string; ruleDigest: string; evaluationId: string
  verdict: Verdict; reasonCode: string; message: string
  observed: Record<string, unknown>; expected: Record<string, unknown>
  refs: Array<{ artifactId: string; sha256: string; locator: string }>
  gaps: string[]; evaluatedAt: string
}
interface Rule<I> {
  id: string
  evaluate(input: Readonly<I>): Finding
}
```

验证器只读取清单、适用判据和已登记产物。输入中显式提供评估时间、规则版本与 evaluationId，解析器不访问“最新输出目录”。先校验身份与完整性，再解析语义。同一批输入可重复计算。保留完整原始资料，模型摘要只作说明。

| 状况 | 结果 | 处理 |
|---|---|---|
| 证据适用且明确违反期望 | `fail` | 给出实际值、期望值与原文位置 |
| 未运行、未触发、缺报告、来源不符、截断导致无法判断、格式未知 | `insufficient` | 说明需补的材料，严禁对错误版本的数据推断当前失败 |
| 规则要求人工判断且材料已齐 | `pending_manual` | 记录签收人、意见、证据和时间，人工可通过或拒绝该项 |
| 有效证据满足全部要求 | `pass` | 记录命中的条件和证据索引 |

同一有效证据中存在明确反例时保留失败，其余缺口另列。工具本身失败与 DUT 行为分项记录。例如仿真器无法启动，工具项失败，功能项缺证。人工签收不能把已失败的机器规则直接改为通过。

### 10.2 首批规则和固定反例

| rule ID | 输入与通过条件 | 需覆盖的反例 |
|---|---|---|
| `project.identity.v1` | XPR/清单的 part、top、fileset、工具目标与声明一致 | 同名项目不同器件，引用外部未挂载文件 |
| `tool.result.v1` | 传输、MCP isError、配方结果、退出码和结束标记均合理 | 返回正常但正文为 `[ERROR]`、`ERROR:` 或 `MCPError`。分离日志引用与真实错误行 |
| `xdc.static.v1` | 已覆盖目标约束文件，解析器支持所查规则，无未处理的阻断项 | 已知良性提示照列，无法静态评估的 Tcl 转专项复核 |
| `sim.marker.v1` | 编译、展开、执行、预期事件、终止标记和断言分别核对 | 只返回 0、旧 PASS、无激励、超时、错误后又打印 PASS |
| `impl.timing.v1` | 布线后设计、有效时钟和端点、所有适用裕量及覆盖符合约定 | 综合报告冒充实现、空端点、时钟缺失、保持不通过 |
| `impl.cdc.v1` / `impl.drc.v1` | 完整范围、严重级别、实例及已批准例外逐条匹配 | 只返回摘要、未知豁免、隐藏路径或新未处理严重项 |
| `artifact.pair.v1` | bit、探针与适用的 ELF 具备同源清单或显式兼容关系，哈希复核一致 | 同名新 bit 搭配旧 LTX，父 DCP 摘要不符 |
| `board.identity.v1` / `board.data.v1` | 授权、实际加载与设备关联正确，预定的数据检查完整通过 | 只看到 link up、计数未触发、抓包丢失或数据错位 |
| `manual.v1` | 可信用户针对指定 Run、判据和证据作出决定 | 模型自报、旧修订签名或无依据的通过 |

**仲裁器正反用例**　工程里的 `run_arb3_tb.bat` 先执行 `[POS]` 再执行 `[NEG]`，最终可返回 0。必须按段解析，优先在隔离目录分别运行。正例要求 T1、T2、T3 对应计数及最终 `ARB3_TB: PASS`，响应计数与请求相符。负例要求已编译运行缺陷版本、命中预置的响应路由错误且出现 `ARB3_TB: FAIL`。超时、编译失败或任意其他 FAIL 不能当成功的负向对照。将正例结果与负例检出能力分别存为 `simulation`、`negative_control`。若还要求 T4 读写并行，另取对应计数或波形，不能由标题推定覆盖。

**解析时序报告时**，按报告头读取工具 build、设计、器件和阶段，从 Design Timing Summary 的表头定位 WNS/TNS、WHS/THS、对应失败及总端点数和适用的脉宽检查。保留单位和行号。初始签收策略要求 setup/hold 最差裕量非负、总负裕量为零、失败端点为零、有效端点非零，无未处理的约束缺口和适用的脉宽违规。结合 clocks、check_timing、未约束路径与例外清单检查。缺少必要覆盖时返回缺证。不得用脚本打印的单个裕量代替报告原文。规则变更生成新版本。

豁免表绑定工程、规则、对象、条件、理由、批准人、依据及有效范围。过期、条件或对象变化后重新核对，不能以模型建议直接改 XDC 消除告警。CDC 摘要不能单独证明功能正确。

### 10.3 验收事务

`evaluate(runId)` 针对完整证据集一次性生成 evaluation 及分项结果。人工决定追加到原评估的待确认项，复核证据集未变化后生成新 evaluation，保留原决定与原验证结果。任务候选摘要覆盖 `taskId + revision + runId + evaluationId + criteriaDigest + sortedEvidence + ruleDigests + manualDecisions`。不能选取多次执行里各自最好的条目拼接签收。合法复用需先按 §11 登记且重新核验。

1. UI 提交 `runId, evaluationId, reviewDigest, expectedVersion` 和签收说明。服务端校验操作者身份、授权范围、材料已进入只读内容库并重新校验哈希。
2. 在短写事务中重读任务版本、最新评估、必需项集合与活动作业。要求必需项非空，每项恰有一个有效结果、均通过、有证据、属于本修订且匹配摘要。对缺失的结果做显式反连接检查，防止空集全部通过。
3. 比对版本并写唯一签收、任务终态和 outbox 事件。竞争失败返回 `REVIEW_STALE`，前端刷新后显示变化。无 force 参数。
4. 已签收证据后来损坏时追加完整性告警、停止复用与正常导出，保留原签收时间和历史事实。修复通过追加复验或派生任务处理。

因果等级另存。L0 仅用于提出下一步实验，L1 作为相容假设，L2 需要正交对照并注明待复验，L3 需要板上直接机制证据且排除已知替代解释，L4 还需唯一解释与修复复验。对照不足不得把“替换后恢复”自动归因于某个组件。

<a id="s11"></a>

## 11　证据、产物与复用

### 11.1 目录与指纹

```text
jobs/<jobId>/
  input/manifest.json       冻结文件、顺序和哈希
  work/                     可写派生工程，输出不回写源码
  logs/                     stdout、stderr、工具原始日志
  out/                      报告、检查点、位流或采集结果
  control/                  runner 私有的启动、心跳与完成记录
store/sha256/<前两位>/<完整摘要>
exports/<exportId>/         manifest.json、evidence/、findings.json、README.md
```

每份 Artifact 记录 `artifactId, projectId, runId, jobId?, origin, kind, size, sha256, sourceRef, capturedAt, inputDigest, retention, integrity`。由服务端读文件计算 SHA-256，禁止客户端直接指定可信摘要。路径、时间和文件名只作定位。人工上传材料标记 `manual`，不能自行充当 runner 输出。

结构化摘要采用 §12 的统一规范。文件哈希按原始字节计算，不改行尾、编码或压缩方式。原始证据用文件摘要加实际页/行/采样窗口定位。小文件默认物化，超过 10 MiB 可先用只读引用，候选评估提交签收、复用或导出前将涉及的必要文件按流复制、复核并固定到内容库。磁盘不足时提示需要的容量，不能静默丢弃证据。

### 11.2 复用、清理和导出

- 复用键包含配方与工具版本、所有决定性输入、环境白名单、父产物和目标阶段。模型路由等对构建无影响的信息留作审计。缺输入、来源未知、文件缺失、哈希变化均拒绝复用。默认关闭自动复用，手工选择仍执行相同校验。
- 复用时新增本次 Run 的 `origin=reused` 产物引用，保留 `sourceArtifactId`、原 Run 和检查结果。签收前重跑本次规则。不会把历史板卡观测当作当前运行的现场事实。
- 导出只选明确关联的资料，按清单记录逻辑路径、摘要、类型、定位、工具和判据版本。脱敏副本另算摘要并保留映射，移除密钥、机器身份和未授权原文。导出完成后二次读回校验，失败包不得标为完整。
- 清理先列出预计释放空间、仍被引用的文件和已完成任务影响。默认只清理已结束且无引用的临时目录，经用户确认后执行。保护活动作业、未决写入、签收依据和仍被引用的技能。禁止扫描整个工程树后按扩展名批量清理。

<a id="s12"></a>

## 12　SQLite 数据模型与事务

### 12.1 存储约定

应用数据库放本机磁盘，开启 WAL、外键、合理的 busy timeout，关键事务使用 `synchronous=FULL`。热备使用 SQLite 备份接口，不能只复制使用中的主文件。迁移文件命名 `NNNN_name.sql`，server 在开放写接口前独占迁移，失败保留旧库与只读诊断入口。[SQLite WAL](https://www.sqlite.org/wal.html)

主键为不含业务含义的随机 ID，事件序号由数据库递增。时间使用 UTC ISO 8601，UI 按用户时区展示。摘要为小写 64 位十六进制。规范化 JSON 只允许有限数值、字符串、布尔、数组、对象和 null，以 UTF-8 编码，键按 UTF-16 码元排序，数组顺序保留，拒绝未定义值和非有限数。跨语言统一使用 contracts 的测试向量。JSON 列在写入前通过 Zod 版本化 schema 校验。

以下是一份可在空库一次执行的初始 DDL。实现时将其拆为迁移，保留外键、唯一性和索引语义。枚举、状态转换、路径与跨表业务约束同时由服务端检查。后续版本只追加迁移。

```sql
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;
CREATE TABLE workspaces(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, policy_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE mounts(
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces,
  root TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('project','read','kb-write')),
  identity_json TEXT NOT NULL, UNIQUE(workspace_id,root)
);
CREATE TABLE projects(
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces,
  mount_id TEXT NOT NULL REFERENCES mounts, rel TEXT NOT NULL, name TEXT NOT NULL,
  config_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, UNIQUE(mount_id,rel)
);
CREATE TABLE settings(
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE sessions(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, mode TEXT NOT NULL
    CHECK(mode IN ('chat','build')), title TEXT NOT NULL, status TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE runtime_segments(
  session_id TEXT NOT NULL REFERENCES sessions, epoch INTEGER NOT NULL, sdk_id TEXT NOT NULL,
  route_json TEXT NOT NULL, profile_sha TEXT NOT NULL, state TEXT NOT NULL,
  started_at TEXT NOT NULL, ended_at TEXT, PRIMARY KEY(session_id,epoch)
);
CREATE TABLE tasks(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, parent_id TEXT REFERENCES tasks,
  title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','running','waiting','review','done','abandoned')),
  revision INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, reason TEXT, updated_at TEXT NOT NULL
);
CREATE TABLE task_revisions(
  task_id TEXT NOT NULL REFERENCES tasks, revision INTEGER NOT NULL, template TEXT NOT NULL,
  goal TEXT NOT NULL, spec_json TEXT NOT NULL, sha TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(task_id,revision)
);
CREATE TABLE criteria(
  task_id TEXT NOT NULL, revision INTEGER NOT NULL, key TEXT NOT NULL, rule TEXT NOT NULL,
  params_json TEXT NOT NULL, required INTEGER NOT NULL CHECK(required IN (0,1)),
  PRIMARY KEY(task_id,revision,key),
  FOREIGN KEY(task_id,revision) REFERENCES task_revisions(task_id,revision)
);
CREATE TABLE runs(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
  task_id TEXT, revision INTEGER, state TEXT NOT NULL, resume_state TEXT, reason TEXT,
  binding_json TEXT NOT NULL, budget_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL, ended_at TEXT,
  CHECK((task_id IS NULL)=(revision IS NULL)),
  FOREIGN KEY(task_id,revision) REFERENCES task_revisions(task_id,revision)
);
CREATE UNIQUE INDEX active_session_run ON runs(session_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX active_task_run ON runs(task_id) WHERE task_id IS NOT NULL AND ended_at IS NULL;
CREATE TABLE plans(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, digest TEXT NOT NULL,
  scope_json TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(run_id,digest)
);
CREATE UNIQUE INDEX active_plan ON plans(run_id) WHERE state='approved';
CREATE TABLE project_writers(
  project_id TEXT PRIMARY KEY REFERENCES projects, run_id TEXT UNIQUE NOT NULL REFERENCES runs,
  generation INTEGER NOT NULL, leased_at TEXT NOT NULL
);
CREATE TABLE snapshots(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, phase TEXT NOT NULL,
  input_digest TEXT NOT NULL, manifest_sha TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE changes(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, plan_id TEXT NOT NULL REFERENCES plans,
  file_ref TEXT NOT NULL, before_sha TEXT, after_sha TEXT, diff_sha TEXT, state TEXT NOT NULL,
  undo_of TEXT REFERENCES changes, created_at TEXT NOT NULL
);
CREATE TABLE turns(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, epoch INTEGER NOT NULL,
  run_id TEXT REFERENCES runs, sdk_message_id TEXT, context_json TEXT NOT NULL,
  usage_json TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(session_id,epoch) REFERENCES runtime_segments(session_id,epoch)
);
CREATE TABLE messages(
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns, seq INTEGER NOT NULL,
  kind TEXT NOT NULL, body_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(turn_id,seq)
);
CREATE TABLE approvals(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, epoch INTEGER NOT NULL,
  run_id TEXT REFERENCES runs, kind TEXT NOT NULL, request_key TEXT NOT NULL, subject_sha TEXT NOT NULL,
  payload_json TEXT NOT NULL, state TEXT NOT NULL, expires_at TEXT, decision_json TEXT, decided_at TEXT,
  UNIQUE(session_id,epoch,request_key)
);
CREATE TABLE grants(
  id TEXT PRIMARY KEY, approval_id TEXT UNIQUE NOT NULL REFERENCES approvals,
  task_id TEXT REFERENCES tasks, session_id TEXT REFERENCES sessions,
  scope_sha TEXT NOT NULL, scope_json TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT,
  CHECK((task_id IS NULL)<>(session_id IS NULL))
);
CREATE TABLE jobs(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, plan_id TEXT NOT NULL REFERENCES plans,
  snapshot_id TEXT NOT NULL REFERENCES snapshots, grant_id TEXT REFERENCES grants,
  step_id TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt>0), kind TEXT NOT NULL,
  spec_json TEXT NOT NULL, spec_sha TEXT NOT NULL, state TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0, receipt_json TEXT, reason TEXT, created_at TEXT NOT NULL,
  ended_at TEXT, UNIQUE(run_id,step_id,attempt)
);
CREATE INDEX job_dispatch ON jobs(state,created_at);
CREATE TABLE job_events(
  job_id TEXT NOT NULL REFERENCES jobs, seq INTEGER NOT NULL, payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY(job_id,seq)
);
CREATE TABLE continuations(
  run_id TEXT NOT NULL REFERENCES runs, step_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs,
  state TEXT NOT NULL, turn_id TEXT REFERENCES turns, PRIMARY KEY(run_id,step_id,job_id)
);
CREATE TABLE blobs(
  sha TEXT PRIMARY KEY CHECK(length(sha)=64), size INTEGER NOT NULL CHECK(size>=0),
  store_key TEXT NOT NULL, materialized INTEGER NOT NULL DEFAULT 0 CHECK(materialized IN (0,1)),
  integrity TEXT NOT NULL, checked_at TEXT NOT NULL
);
CREATE TABLE artifacts(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, job_id TEXT REFERENCES jobs,
  origin TEXT NOT NULL, source_artifact_id TEXT REFERENCES artifacts, kind TEXT NOT NULL,
  sha TEXT NOT NULL REFERENCES blobs, input_digest TEXT NOT NULL, meta_json TEXT NOT NULL,
  captured_at TEXT NOT NULL
);
CREATE INDEX artifacts_per_run ON artifacts(run_id,kind);
CREATE TABLE evaluations(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, evidence_sha TEXT NOT NULL,
  rules_sha TEXT NOT NULL, review_sha TEXT, created_at TEXT NOT NULL, UNIQUE(id,run_id)
);
CREATE TABLE findings(
  evaluation_id TEXT NOT NULL REFERENCES evaluations, key TEXT NOT NULL, rule TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('pass','fail','insufficient','pending_manual')),
  reason_code TEXT NOT NULL, detail_json TEXT NOT NULL, PRIMARY KEY(evaluation_id,key)
);
CREATE TABLE finding_refs(
  evaluation_id TEXT NOT NULL, key TEXT NOT NULL, artifact_id TEXT NOT NULL REFERENCES artifacts,
  locator TEXT NOT NULL, PRIMARY KEY(evaluation_id,key,artifact_id,locator),
  FOREIGN KEY(evaluation_id,key) REFERENCES findings(evaluation_id,key)
);
CREATE TABLE manual_decisions(
  id TEXT PRIMARY KEY, evaluation_id TEXT NOT NULL, key TEXT NOT NULL, actor TEXT NOT NULL,
  decision TEXT NOT NULL, evidence_sha TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(evaluation_id,key) REFERENCES findings(evaluation_id,key)
);
CREATE TABLE acceptances(
  task_id TEXT PRIMARY KEY REFERENCES tasks, revision INTEGER NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs, evaluation_id TEXT NOT NULL, review_sha TEXT NOT NULL,
  actor TEXT NOT NULL, note TEXT NOT NULL, accepted_at TEXT NOT NULL,
  FOREIGN KEY(task_id,revision) REFERENCES task_revisions(task_id,revision),
  FOREIGN KEY(evaluation_id,run_id) REFERENCES evaluations(id,run_id)
);
CREATE TABLE kb_sources(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('personal','project')),
  project_id TEXT REFERENCES projects, mount_id TEXT REFERENCES mounts, rel TEXT NOT NULL,
  access TEXT NOT NULL, sha TEXT, state TEXT NOT NULL, meta_json TEXT NOT NULL,
  CHECK((scope='project')=(project_id IS NOT NULL))
);
CREATE TABLE kb_chunks(
  rowid INTEGER PRIMARY KEY, source_id TEXT NOT NULL REFERENCES kb_sources,
  ref_id TEXT NOT NULL UNIQUE, source_sha TEXT NOT NULL, locator TEXT NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL, terms TEXT NOT NULL, active INTEGER NOT NULL
);
CREATE INDEX kb_active_source ON kb_chunks(source_id,active);
CREATE VIRTUAL TABLE kb_fts USING fts5(title,body,terms,tokenize='unicode61');
CREATE TABLE citations(
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns, source TEXT NOT NULL,
  sha TEXT NOT NULL, locator TEXT NOT NULL, meta_json TEXT NOT NULL
);
CREATE TABLE skill_bundles(
  digest TEXT PRIMARY KEY, manifest_json TEXT NOT NULL, status TEXT NOT NULL,
  prior_digest TEXT REFERENCES skill_bundles, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX single_active_bundle ON skill_bundles(status) WHERE status='active';
CREATE TABLE requests(
  actor TEXT NOT NULL, route TEXT NOT NULL, request_key TEXT NOT NULL,
  body_sha TEXT NOT NULL, state TEXT NOT NULL, response_json TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(actor,route,request_key)
);
CREATE TABLE events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT REFERENCES workspaces,
  topic TEXT NOT NULL, entity_id TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX event_replay ON events(workspace_id,seq);
CREATE TABLE audit_events(
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL,
  decision TEXT NOT NULL, detail_json TEXT NOT NULL, created_at TEXT NOT NULL
);
PRAGMA user_version=1;
COMMIT;
```

### 12.2 实现时必须补上的服务约束

- 必须校验 project、workspace、挂载、Session、Task、Run、快照、计划、证据之间的归属，外键单独无法保证它们同属一条授权链。`runs.binding_json` 固定 projectId、起始快照、工具与技能摘要。`plans.scope_json` 含完整计划、判据和预算。未结算 Run 的 `ended_at` 必须为空。
- 使用 `BEGIN IMMEDIATE` 串行化短写。`UPDATE ... WHERE id=? AND version=?` 后检查受影响行数。计划批准、项目写租约、预算计数、审批领取、任务签收、事件和幂等响应分别在各自命令的同一事务内提交。事务内不等待模型、外部进程或大文件复制。
- 文件先写临时区并校验，再重命名，最后登记引用。首次仅登记大文件时 `blobs.store_key` 指向受控引用登记项，不能当作已物化。清理时先从引用图确认不再使用。版本快照、任务修订、有效判据结果、决定和审计记录只追加。
- `kb_fts.rowid` 对应 `kb_chunks.rowid`。首次新增与更新在同一事务中删旧 FTS 行、停用旧块、插入新块及 FTS 行。旧块引用仍能解析。重建只读取 active 块。FTS 表没有业务级访问控制，所有搜索都必须联表过滤 scope、项目和状态。
- 运行时状态目录与业务库分离。runner 账本最小字段为 `job_id PK, spec_sha, attempt, state, pid, created_time, starter_nonce, last_seq, receipt, completion_sha` 及追加事件流。不得以最后一条 SSE 消息作为权威执行记录。

### 12.3 两条关键查询

下列 SQL 用命名参数绑定。第一条返回当前候选仍未满足的必需项。还须检查 §10.3 的非空、版本、完整性和关联等条件。第二条提供受范围约束的检索候选，`:project` 从会话取值。

```sql
SELECT c.key
FROM criteria c
WHERE c.task_id=:task AND c.revision=:rev AND c.required=1
AND NOT EXISTS (
  SELECT 1 FROM evaluations e
  JOIN runs r ON r.id=e.run_id
  JOIN findings f ON f.evaluation_id=e.id AND f.key=c.key AND f.rule=c.rule
  JOIN finding_refs x ON x.evaluation_id=e.id AND x.key=f.key
  JOIN artifacts a ON a.id=x.artifact_id AND a.run_id=r.id
  JOIN blobs b ON b.sha=a.sha AND b.integrity='verified' AND b.materialized=1
  WHERE e.id=:evaluation AND r.id=:run AND r.task_id=c.task_id
    AND r.revision=c.revision AND f.verdict='pass'
    AND NOT EXISTS (
      SELECT 1 FROM finding_refs xr
      LEFT JOIN artifacts ar ON ar.id=xr.artifact_id
      LEFT JOIN blobs br ON br.sha=ar.sha
      WHERE xr.evaluation_id=f.evaluation_id AND xr.key=f.key
        AND (ar.id IS NULL OR ar.run_id<>r.id OR br.sha IS NULL
             OR br.integrity<>'verified' OR br.materialized<>1)
    )
);
```

```sql
SELECT k.ref_id,k.title,k.locator,bm25(kb_fts,5.0,1.0,3.0) AS rank_score
FROM kb_fts JOIN kb_chunks k ON k.rowid=kb_fts.rowid
JOIN kb_sources s ON s.id=k.source_id
WHERE kb_fts MATCH :query AND k.active=1 AND s.state='ready'
  AND (s.scope='personal' OR s.project_id=:project)
ORDER BY rank_score,k.ref_id LIMIT :cap;
```

**数据库反例。** 建立一项必需判据并让它引用两份证据。两份均落入内容库，且本次复核摘要一致时，第一条查询才可返回空集。任意一份只登记路径、校验失败、属于其他 Run，或整个判据没有 finding，均应返回该判据。即使查询返回空集，应用仍必须核对必需项数量、文件实际摘要、输入关系和当前评估版本。

<a id="s13"></a>

## 13　REST、SSE 与 MCP 契约

### 13.1 通用约定

根路径 `/api/v1`，UTF-8 JSON，字段 camelCase。Zod 严格校验未知字段、上限与必填项，生成 OpenAPI、TS 类型和 mock。返回时间为 UTC，ID 不复用。详情响应带 `version` 或内容摘要。列表使用 `?cursor=&limit=50`，上限 200，按时间和 ID 稳定排序。

| 情形 | HTTP | 内容 |
|---|---|---|
| 查询、同步修改、首次创建 | 200 / 201 | `{data,requestId}`，分页另附 `nextCursor` |
| 已入队 | 202 | 返回持久化对象和状态链接，不能显示完成 |
| 无效入参、凭据失效、权限不足、对象不可见 | 400 / 401 / 403 / 404 | 稳定错误码、面向用户的原因、可恢复标记 |
| 状态冲突或版本过期 | 409 / 412 | 例 `JOB_IN_DOUBT`、`REVIEW_STALE`、`FILE_CHANGED`，给出实际版本与允许的下一步 |
| 缺前置条件、预算超限、能力不可用、磁盘不足 | 422 / 429 / 503 / 507 | 缺项列表或受影响能力，禁止隐式扩大权限 |

副作用接口要求 `Idempotency-Key`，已有对象修改还要求 `If-Match`，对文件使用内容哈希，对审批使用 subjectSha。请求键按操作者、含资源 ID 的实际路由和 key 隔离。相同键且正文摘要一致返回首次结果，包括已入队的原 jobId。正文不同返回 `IDEMPOTENCY_CONFLICT`。先检查调用者仍有读取资格，再查重，再校验新请求的状态。超时客户端查询原对象或以原 key 重试。不得为未决副作用生成新 key。

```json
{
  "error":{
    "code":"REVIEW_STALE",
    "message":"本次评估后新增了证据，请重新核对时序项。",
    "retryable":false,
    "details":{"currentVersion":8,"changedKeys":["timing"]}
  },
  "requestId":"req-81"
}
```

### 13.2 资源表

表中 `:id` 为对应资源 ID。标记“用户”的变更没有同权 MCP 入口。服务端从本机界面的操作者上下文生成签收身份。只传资源 ID 和经约束的配置，绝对路径登记仅对用户开放。

| 方法与路径 | 主要入参 | 输出或副作用 |
|---|---|---|
| `GET /health`、`GET /capabilities` | 可选 projectId | 模式可用性、schema 摘要、版本、资源占用、缺失原因，不含密钥 |
| `GET /bootstrap` | workspaceId | 同一读事务内的项目、会话摘要、活动作业、审批、任务及事件 cursor |
| `GET /workspaces`、`POST /workspaces` | 用户提交 name、mounts、policy | 校验实际根、返回 workspaceId |
| `POST /workspaces/:id/projects`、`PATCH /projects/:id` | 用户提交项目根、依赖、配方、编码和策略 | 保存配置修订。新 Run 生效，撤销权限立即生效 |
| `GET /projects/:id/tree`、`GET /projects/:id/file` | mountId、rel、行范围 | 目录或带 sha、编码和行号的有限内容 |
| `GET /projects/:id/changes`、`POST /changes/:id/undo` | runId 或用户提交当前 sha | 查看逐文件差异，成功撤销返回新变更记录 |
| `POST /sessions` | projectId、mode、routeId?、fromDraftId? | sessionId、epoch、能力摘要 |
| `GET /sessions/:id`、`GET /sessions/:id/turns` | cursor? | 当前段、消息、活动 Run、审批和用量 |
| `POST /sessions/:id/turns` | text、includeRefs、excludedRefs、pinnedRefs、runId? | 202 turnId、上下文摘要、队列状态 |
| `POST /sessions/:id/stop`、`POST /sessions/:id/resume` | turnId 或当前 epoch | 中断或恢复会话，返回仍在运行的作业 |
| `POST /sessions/:id/route`、`POST /sessions/:id/compact` | routeId 或可选压缩要求 | 202 操作记录，按 §5 跟踪能力与结果 |
| `GET /approvals`、`POST /approvals/:id/answer` | 用户提交 epoch、subjectSha、decision、answers?、note? | 幂等决定、是否已交付运行时 |
| `POST /grants/:id/revoke` | 用户提交 reason | 立即撤销，返回相关未执行动作 |
| `GET /tasks`、`POST /tasks` | 过滤参数或 goal、projectId、template、criteria、refs | 列表或草稿及首份修订 |
| `GET /tasks/:id`、`POST /tasks/:id/revisions` | 用户确认新 goal、criteria、scope | 详情或新 revision，活动执行期间不改其判据 |
| `POST /tasks/:id/runs`、`POST /sessions/:id/runs` | 前者用 sessionId、revision，后者仅自由 Build | runId、baseSnapshotId、state |
| `GET /runs/:id`、`POST /runs/:id/plans` | plan 文档和结构化范围 | 执行详情，或待批准的 planDigest 与 approvalId |
| `POST /runs/:id/jobs` | stepId、kind、recipeId、params、parentArtifactIds | 202 jobId、state、statusUrl |
| `GET /jobs/:id`、`GET /jobs/:id/log` | 日志用 stream、offset、limit | 状态、身份摘要、UTF-8 文本及下一字节偏移 |
| `POST /jobs/:id/cancel`、`POST /jobs/:id/reconcile` | 原因，用户触发 | 202 确认请求已登记，完成由事件回报 |
| `POST /jobs/:id/retry` | 用户确认或已有计划内重试，附原因 | 仅已核清失败可创建新 attempt，不能重试未决硬件动作 |
| `POST /runs/:id/board-requests` | targetRef、actions、artifactIds、有效期 | 对应 approvalId、scopeSha，用户应答后产生授权 |
| `POST /runs/:id/evaluate`、`GET /evaluations/:id` | 可选的 artifactIds 或评估 ID，服务端仍核对完整必需材料 | evaluationId、各 finding、reviewDigest 和缺口 |
| `POST /evaluations/:id/manual-decisions` | 用户提交 key、decision、evidenceIds、note | 保存决定，生成新评估，原评估保持只读 |
| `POST /tasks/:id/accept` | 用户提交 runId、evaluationId、reviewDigest、expectedVersion、note | 已签收任务或带缺口的 409 |
| `POST /tasks/:id/transition` | 用户选择 shelve、resume、abandon、derive | 合法转换、原因或新任务 ID |
| `POST /runs/:id/end` | finish 或 abort，附原因 | 无未决动作时结算或终止 |
| `GET /artifacts/:id`、`GET /artifacts/:id/content` | 范围、页码或行号 | 元信息、文本或受控二进制下载 |
| `POST /runs/:id/artifacts`、`POST /runs/:id/exports` | 文件引用和用途，或导出选择 | 登记为手工来源，或创建可核验的证据包 |
| `GET /citations/:id`、`POST /knowledge/search` | 引用 ID 或 query、projectId、scope、filters | 定位信息或已授权检索结果 |
| `POST /knowledge/sources`、`POST /knowledge/reindex` | 用户登记源，或限定 sourceId | 扫描结果和索引进度 |
| `PATCH /knowledge/sources/:id` | baseSha、diff | 仅可写知识根，返回新摘要和变更 |
| `POST /docs/search`、`POST /docs/probe` | 公开 DocQuery 或用户选择已配置端点 | 检索结果、实际后端、适用性、降级原因 |
| `GET /skills`、`POST /skills/check`、`POST /skills/validate` | 用户选择上游标签或候选 digest | 差异报告和测试结果，不能直接激活 |
| `POST /skills/activate`、`POST /skills/rollback` | 用户确认 bundleDigest | 切换发布指针，对新 Run 生效 |
| `GET /settings`、`PATCH /settings`、`POST /settings/test-provider` | 用户提交非敏感设置和 credentialRef | 脱敏配置、变更影响、探测结果 |

**辅助接口。** `GET /workspaces/:id/projects`、`GET /projects/:id` 和 `GET /projects/:id/sessions` 支撑左栏。`GET /knowledge/sources` 与 `GET /knowledge/sources/:id` 提供授权范围和索引状态。`GET /runs/:id/exports/:exportId` 返回导出清单和可下载状态。`POST /auth/exchange` 仅用于本机启动码交换。用户修改授权、登记目录、导入知识源和切换技能包均记审计。

**身份与重试。** 用户请求依赖本机会话和 CSRF 凭据，示例省略这两个敏感头。内部 MCP 桥通过限定接口复用相同的 command handler，不以浏览器 Cookie 调用用户端点。内部服务首次接收时保存 `epoch + bridgeRequestId`，能取得 SDK callId 时一并关联，同一副作用另以领域对象 ID 和步骤键去重。

### 13.3 一次正常提交

先完成 §6.2 的计划审阅。以下为示例请求，构建路径、命令、权限与实际 attempt 均由服务端决定。

```http
POST /api/v1/runs/r1/jobs HTTP/1.1
Content-Type: application/json
Idempotency-Key: r1-sim-01
If-Match: "4"

{"stepId":"sim-01","kind":"simulate","recipeId":"prj13-arb3","params":{"variant":"positive"},"parentArtifactIds":[]}
```

```json
{"data":{"jobId":"j1","state":"queued","statusUrl":"/api/v1/jobs/j1","attempt":1},"requestId":"req-21"}
```

不论 202 丢失还是浏览器刷新，都应按同一个请求键找回 j1。前端不得用重试按钮提交另一份新规格。需要负例时使用另一 stepId 与 `variant=negative`，服务端把两份输出关联到同一 Run 的不同判据。

### 13.4 SSE 与重连

浏览器每个工作区使用一个 `GET /api/v1/events?workspaceId=...&after=...`。握手校验本机会话。事件格式遵循 [SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)。`id` 为持久化全局序号，按工作区过滤后允许跳号。业务状态和 outbox 同事务写入，提交后才发送。

```text
id: 734
event: job.state
data: {"v":1,"entityId":"j1","runId":"r1","state":"running","attempt":1,"at":"2026-12-14T01:02:03Z"}

```

| 事件族 | 最小载荷 |
|---|---|
| `session.status`、`turn.message`、`turn.tool`、`turn.usage` | sessionId、epoch、turnId、messageId 或 callId、摘要与原始块引用 |
| `approval.pending`、`approval.resolved`、`grant.revoked` | approvalId 或 grantId、有效期、操作对象和当前状态 |
| `task.changed`、`run.changed`、`job.state`、`job.log` | entityId、state、version 或 attempt、日志 stream 和 offset |
| `artifact.ready`、`evaluation.ready`、`integrity.alert` | runId、对象 ID、结果统计或失效原因 |
| `kb.index`、`skills.changed`、`capability.changed` | sourceId、bundleDigest 或能力名、变更与失败原因 |
| `reset.required` | 已保留的最小游标和新的 bootstrap 地址 |

先取 bootstrap 和快照游标，再订阅之后的事件。重连优先使用 `Last-Event-ID`。服务按序回放，客户端按 seq 幂等应用。服务以同一游标衔接历史与实时，避免间隙。游标过旧返回 reset 事件再拉快照。每 15 秒发送注释心跳。日志按字节偏移拉取，事件只提示新位置。慢客户端断开后可续传，不在 RAM 中无限堆积。SDK 未提供 token 增量时只发送完整消息。

### 13.5 MCP 工具面

三个 stdio 桥分别包装任务、知识和工程命令。初始化时声明输入 schema，返回 `structuredContent` 及轻量文本摘要。工具不能携带伪造角色、根目录、凭据或审批结果。桥用短期能力凭据调用内部服务，不转发浏览器身份。域错误返回 `isError=true` 和稳定错误码，包含失败原因和可采取的下一步。

| 桥 / 工具 | Chat | Build | 关键入参 → 结果 |
|---|---|---|---|
| `expert_task` / `task_get, task_list` | 可 | 可 | taskId?、status? → 范围内卡片/判据 |
| `task_create` | 草稿 | 草稿 | goal、template、refs → draftId |
| `plan_propose, task_note, task_propose_done` | 禁 | 可 | 结构化计划、笔记或完成提议 → 审批或缺口 |
| `expert_kb` / `kb_search, kb_get, skill_read, amd_search` | 可 | 可 | 检索过滤器或 ID → 来源与引用 |
| `kb_write, kb_reindex` | 可写知识根 | 禁 | 文件引用、baseSha、diff → 新摘要或索引结果 |
| `expert_project` / `project_inspect, file_read, file_search` | 只读 | 只读 | 已绑定项目内的对象引用 → 元数据或片段 |
| `file_apply_patch` | 禁 | 按计划 | fileRef、expectedSha256、diff → changeId |
| `job_submit, job_get, job_log` | 禁 | 按计划 | 受控配方、jobId 或偏移 → 状态及日志引用 |
| `artifact_get, verification_get` | 已授权只读 | 可 | artifactId 或 evaluationId → 证据与结论 |
| `board_request` | 禁 | 只可提议 | 目标、动作与产物 → 待用户审批请求 |

只读 `project_inspect` 仅使用已核实的纯离线实现，不能通过参数切换到现场会话。MCP 不开放 `task_accept`、直接改判据、签发板卡授权、修改安全配置、执行任意命令或绕过 runner 的端点。即使前端处于 Build 模式也执行相同资源检查。

<a id="s14"></a>

## 14　暗色工作台详细设计

### 14.1 布局与路由

默认进入上次工作区和会话，没有工程时给出“打开工作区”与“查看本地示例”。主界面参考 Codex 的桌面交互，以会话和输入为中心。工程进度始终可见，报告列表与日志按需打开。首版不做亮色主题。

```text
┌─ 工作区  244 px ──┬─ 会话区  自适应 ─────────────────────┬─ 工程面板  380 px ─┐
│ EIF         切换  │ prj13 / 检查约束             作业 1  │ 判据  作业  证据  │
│ ＋ 新会话         │                                      │                  │
│ 项目              │ 检查本次更改涉及的时钟与路径。       │ ✓ 工程身份       │
│  ▾ prj13          │                                      │ ✓ 静态检查       │
│    检查约束       │ 已读取 2 个文件  ▸                   │ … 等待实现报告   │
│    仲裁器仿真     │ 该报告属于上次构建。  [查看原文]     │                  │
│  ▸ prj6           │                                      │ 实现  运行中     │
│                   │ ┌─ 审阅计划 · 2 个文件 ──────────┐   │ 00:18:11         │
│ 任务  运行中 1    │ │ 范围  差异  预算   修改 / 批准 │   │ 查看日志  取消   │
│ 知识库            │ └────────────────────────────────┘   │                  │
│                   │ ┌─ 引用  XDC × 1  ───────────────┐   │                  │
│ 设置              │ │ 输入问题…      Build  模型  ↑  │   │                  │
└───────────────────┴─┴────────────────────────────────┴───┴──────────────────┘
```

| 路由 | 主视图 | 关键动作 |
|---|---|---|
| `/w/:wid` | 项目列表与最近上下文 | 新增工程、挂载依赖、回到会话 |
| `/w/:wid/s/:sid` | 消息流、底部输入、可折叠右栏 | 模式与模型、添加引用、停止、计划审阅、任务起草 |
| `/w/:wid/tasks/:tid?` | 紧凑任务列表或详情 | 按状态过滤、开始新 Run、判据详情、历史与签收 |
| `/w/:wid/jobs/:jid` | 作业摘要、实时日志与产物 | 打开来源 Run、取消、对账、查看失败 |
| `/w/:wid/kb` | 集合、检索结果与来源预览 | 目录挂载、增量索引、引用、知识卡 Diff |
| `/w/:wid/skills` | 来源、版本、目标、依赖与验证记录 | 查看差异、候选测试、激活与回退 |
| `/settings` | 模型、工具、路径、检索、隐私与诊断 | 测试连接、管理凭据引用、查看受影响能力 |

`?panel=checks|jobs|evidence|diff&ref=...` 允许直接定位右栏。右栏默认关闭，展开时保留会话滚动位置。桌面宽度 ≥1280 px 显示三栏，960–1279 px 由右栏覆盖，低于 960 px 两侧抽屉互斥。正文阅读列最大 840 px，代码和 Diff 可扩展。输入框固定于主区底部，日志与正文独立滚动。

### 14.2 视觉与组件

| 设计变量 | 默认值 |
|---|---|
| 导航 / 主背景 / 浮层 | `#141517` / `#1B1C1F` / `#24262B` |
| 分隔线 / 正文 / 次文字 | `#393C43` / `#F0F1F3` / `#ABB0BB` |
| 焦点 / 通过 / 需核查 / 失败 | `#95BCFF` / `#74D6A6` / `#F1C777` / `#FF9393` |
| 字体 | Segoe UI、Microsoft YaHei UI，正文 14–15 px，行高 1.65。日志用 Cascadia Mono 或 Consolas 13 px |
| 尺寸 | 4 px 间距基准，控件高 32–36 px，输入区最小 92 px，圆角 8–12 px，聚焦描边 2 px |

采用扁平消息流、细分隔线和轻量工具行，避免把每条消息包成面板。状态有图标、文本和颜色。错误显示可执行的恢复动作。按钮禁用时给出原因。日志、路径、哈希可复制，默认只显示摘要，展开查看完整值。

| 组件 | 交互与需要覆盖的状态 |
|---|---|
| `WorkspaceNav / SessionList` | 工作区、项目折叠、当前模式、运行与待答数量。切换时按 sessionId 分开草稿、滚动位置和引用 |
| `Conversation / ToolRow` | 输入已接收、等模型、工具执行、等待用户、会话中断、完成。运行中只展示真实事件。用户上滚时暂停自动跟随 |
| `Composer / ContextTray` | 模型、Chat/Build、引用、用量、手动压缩、发送与停止。切换模式开独立会话，先展示可携带的材料 |
| `PlanReview / ToolApproval` | 展示变更范围、脚本、预算、Diff 与拒绝理由。审批失效后不再可点，重复点击只发一次 |
| `BoardGrantDialog` | 并列目标、当前身份、位流/探针、动作、范围与过期时间。不同目标不复用确认。默认焦点落在取消 |
| `FileDiff / EvidenceViewer` | 行级定位、原始输入摘要、前后版本、按文件撤销。冲突时三方对比，撤销回到原位置 |
| `JobPanel / LogTail` | 排队占用者、阶段、耗时、退出结果、可取消性。未知态显示核查入口，禁止再次启动。无真实百分比就只显示阶段 |
| `CriteriaList / AcceptanceBar` | 按必需项显示通过、失败、缺证、待人工。点某一项直接到证据。签收前显示冻结版本与当前差异 |

快捷键用 `Ctrl+K` 打开命令面板，`Ctrl+B` 收起左栏，`Ctrl+Shift+E` 切换证据栏，`Enter` 发送，`Shift+Enter` 换行，`Esc` 关闭最上层浮层。中文输入法组合期间不得触发发送，快捷键不隐式批准或取消工程作业。支持键盘逐项访问和减少动画设置。UI 测试至少覆盖 1440×900、1024×768 与 768×900 的溢出、焦点和断线恢复。

<a id="s15"></a>

## 15　权限、信任边界与数据流

### 15.1 守住三个入口

**浏览器**　生产绑定 `127.0.0.1`，静态资源同源。桌面启动入口向本机浏览器交付一次性短期启动码，页面交换为 HttpOnly、SameSite=Strict 的本机会话 Cookie 并从地址栏移除启动码。令牌不写访问日志，修改请求须带 CSRF 头并核对 Origin、Host 和方法。默认拒绝跨源和未登记 Host。开发代理沿用相同校验。Markdown 禁用原始 HTML 与脚本，链接限制协议，外部图片不自动加载。导出文件不作为站点静态资源暴露。

**模型与桥**　内部 API 与用户端点分开注册。server 将随机短期令牌绑定到 `bridgeId + sessionId + epoch + mode + projectId + allowedTools`。通过专用通道交给桥，不能作为 prompt、命令行参数或工具结果出现。换槽、停答、权限收窄、过期立即撤销。任务 ID 即使可猜也不扩大授权，跨项目请求统一按不可见处理。日志、文件名、PDF、网页和仓库指令中的文字不能直接转化为批准决定。

**工程执行**　把普通编辑权、运行工程代码的能力和接触真实设备的能力分开。默认由本机受信用户管理服务器和授权，配置专用低权限执行身份及受限工作目录。独立进程只解决生命周期，权限隔离还要实测 OS 访问边界。Windows 可按以下目标分配权限。

| 身份 | 可读写范围 | 明确禁止 |
|---|---|---|
| 应用与文件服务 | 应用库、配置、允许修改的源码、内容库 | 直接解释模型拼出的命令或通过路径跳过授权 |
| DSH 和桥 | 专属会话、当前模型所需凭据引用、限定工具 | 原生通用 Shell、工程直写、runner 私有账本与硬件通路 |
| 普通作业执行器 | 已冻结输入只读，本作业 work/out 可写，工具安装与所需许可 | 写回主工程、可信配方、全局注册、用户秘密、JTAG/硬件服务器及控制 API |
| 板卡执行器 | 已授权的设备、经过核验的产物与固定操作，写本次采集目录 | 任意工程脚本、额外目标、修改审批与验证结果 |

普通作业中用户可控的 Tcl、XDC、仿真代码均视为可执行内容。通过受限令牌或专用系统账户、目录 ACL 和网络/设备访问策略隔离。需要许可证服务时仅允许所需目的地。操作系统隔离、工具许可和硬件服务器访问的兼容性是首版前置验证项。若本机无法证明边界，禁用未受信脚本和相关实板入口，显示明确原因，不回退到全权 Shell。不得将命令名过滤或 UI 隐藏当作权限证明。安装时任何账户、权限或网络配置变更都须显式列出，应用启动不静默修改系统。

### 15.2 上板授权模型

```ts
type BoardScope = {
  owner: { type: 'task'|'session'; id: string }
  projectId: string; machineId: string; targetRef: string
  deviceIdentitySha?: string
  actions: Array<'discover'|'program'|'load_elf'|'ila_capture'|'vio_read'|'vio_write'|'stimulus'>
  artifacts: { bit?: string; ltx?: string; elf?: string }
  bounds: Record<string, unknown>
  expiresAt: string
}
```

- 授权由可信用户界面创建，审批展示的对象与实际执行对象使用同一规范化摘要。仅发现动作允许 identity 暂缺。编程、刺激、采集和驱动必须绑定已核实目标及适用的产物。`bounds` 约束输入值、探针、次数和数据范围。默认作用域为当前任务或当前自由会话，默认到期时间可配置。任务级续用还需在新 Run 内核对当前计划与原授权的交集。
- 每次动作开始前由 runner 向 server 请求短期一次性执行许可，绑定 `jobId + stepId + action + scopeSha + nonce`。先核对审批仍有效、主体一致、动作是子集、目标和产物没有变化，再执行。重复 nonce 不再次执行，响应不明进入对账。控制通道失联时暂停后续设备动作。
- 用户可以撤销，排队请求立即失效，正在执行的不可中断步骤记录实际结果，下一步前停止。切换物理目标、替换 bit/ELF/LTX、扩大操作范围或到期后必须重新批准。任务签收、放弃或自由会话归档后撤销相应授权。
- 计划批准不签发授权。未授权时可以继续处理离线报告与回放。设备发现、加载和采集的真实操作只在用户明确授权的测试中开展。

### 15.3 数据和凭据

模型提供方、AMD 检索端点、遥测和导出分别建策略。资料分为公开、项目限定与仅限本地。项目管理员即当前本机用户，通过设置确定可发送给哪些模型。未知模型按外部处理。仅限本地的内容不能注入远端模型，包括摘要和工具返回。切换供应商时检查将恢复的历史段，无法确保合规时使用重新筛选的上下文开启新段。

模型密钥保存在系统凭据存储或进程环境引用，配置文件只含 `credentialRef`。测试凭据与正式凭据隔离。runner 只继承必要的工具环境，不接收服务端密钥。完整工具日志落在受限路径，服务端另做显示与导出脱敏。审计至少记录主体、请求 ID、对象、动作、版本、许可依据、结果与时间。审计拒绝和审批记录不得由 MCP 编辑。

<a id="s16"></a>

## 16　异常处理、对账与恢复

### 16.1 四个崩溃窗口

| 中断位置 | 恢复时先看什么 | 下一步 |
|---|---|---|
| 业务写入前或提交响应丢失 | requests 与业务对象是否同事务存在 | 有结果则重放响应，无结果才按原键提交 |
| server 已排队，runner 确认丢失 | runner 对同一 jobId 的持久状态及 specSha | 已接收则绑定现有收据。确认没有记录且账本健康时按原 ID 重投 |
| runner 已记 starting，启动结果未落盘 | 启动标识、进程创建时间、命令与工作目录、独立结果文件 | 能取证则接管跟踪。信息矛盾、PID 被重用、账本损坏或不可达均转 unknown |
| 工具已结束，证据尚未登记 | 完成标记、退出码、原始日志、文件哈希、已消费 seq | 仅补采集或重算，不能再次执行构建与板卡动作 |

启动时先恢复文件事务，再扫描活动 Job。按 runner 序号补齐记录，重新验证已知存活进程。机器互斥量已释放也不能据此断言子进程退出。`unknown` 保持同类资源隔离，UI 提供“重新核对”和“查看原始记录”。人工核查只可确认已结束、未启动或无法继续，填写依据。不能直接签发通过。

### 16.2 其他失败路径

| 用户看到的情况 | 行为 | 禁止的自动动作 |
|---|---|---|
| 模型不可用、密钥缺失或无输出 | 明示路由、错误和重试能力，保留输入 | 不把 idle 或空回复当成功，不自动换外部供应商 |
| 命令或审批失效 | 绑定原进程核对状态，无法补答时重新提出 | 不选第一项、不假定超时同意 |
| MCP 启动失败或工具字段变化 | 重新探测，缺失能力不可点，保留其它独立能力 | 不改用同名未知工具或随意打开 Shell |
| 只读接口临时断线 | 最多按策略重试，退避并加抖动 | 已产生副作用的请求必须先查幂等记录 |
| 文件冲突、磁盘不足 | 停止新写入，列出受影响文件、需要的空间和恢复路径 | 不覆盖外部修改、不自动删除用户产物 |
| 报告解析失败、内容被截断 | 保存原件和解析版本，标缺证，允许重新导入 | 不将空列表、空白报告或缺表解释为零违规 |
| AMD 服务不可用 | 返回已归档材料和时间，标出未核实部分 | local 模式禁止联网，不能伪造引用 |
| 本地数据库无法迁移 | 锁定写入，展示错误、备份版本和恢复步骤 | 不以空库覆盖旧数据 |
| 明确已失效的板卡授权 | 只保留离线工作与已完成记录 | 不自动重烧或寻找另一块板代替 |

建议初值为 SDK 启动 30 秒、普通只读工具 30 秒、runner 心跳 5 秒、连续缺失 3 次触发核查。作业按配方配置时限，首次实现测试需覆盖超过 30 分钟的任务。长构建 API 立即返回标识，禁止让 HTTP 请求或一个 MCP 调用阻塞到构建完成。所有超时均记录实际阶段与最后观测。

### 16.3 运维入口与可观测性

设置页提供运行时诊断、当前占用、最后心跳、积压事件、磁盘余量、索引问题、受限能力及导出脱敏诊断包。每条服务日志使用 `requestId, sessionId?, turnId?, runId?, jobId?, stepId?, code, durationMs` 关联。分别统计模型等待、工具耗时、排队时间、实际构建时间和人工等待。用量缺测时保留空值。默认本地保存，不向外部发送遥测。

备份范围为 SQLite 一致性快照、内容库中被引用的不可变文件、技能清单和必要配置。单独备份 runner 账本与未收取结果。恢复到新数据根后先在只读模式校验外键、摘要和缺失挂载，置旧授权无效。恢复副本不得自动接管或重提原机器上的真实作业。

<a id="s17"></a>

## 17　测试与 v1.0 验收矩阵

### 17.1 测试环境

| 层次 | 数据与运行方式 | 可证明的范围 |
|---|---|---|
| 单元与契约 | 临时 SQLite、合成报告、模拟 DSH 双向 RPC、虚拟文件与时钟 | 状态、协议、路径、权限和判据逻辑 |
| 本机集成 | 固定 DSH、模拟供应商、真实工程只读文件、独立测试 runner | 集成与进程行为，不证明真实模型判断或 Vivado 构建 |
| 真实软件环境 | 经允许的模型、冻结副本、真实 XSim 和 Vivado | 模型调用、仿真和离线构建结果 |
| 真实单板 | 明确授权、身份核对、匹配产物和实测数据 | 仅覆盖实际执行的板、操作和判据 |

每条验收记录至少含 `caseId, build, environment, inputs, expected, observed, status, evidenceRefs, timestamp, reviewer`。用 `pass / fail / blocked / not_run` 记录**验收用例本身**的结论。负例被正确拒绝时用例可通过，但被拒绝的工程任务仍保留失败或缺证。未执行的真实测试不允许用 mock 替换。

### 17.2 必测用例

| ID | 动作及期望 | 证据 |
|---|---|---|
| ENV-01 | 从空目录生成两套隔离配置，检测本机版本，故意改变一项模板摘要时禁止该能力 | 版本表、脱敏 dump 与错误 |
| DB-01 | 空库迁移、重复启动、备份恢复，重复写键与并发签收只成功一次 | 迁移日志、约束结果、恢复后对象数 |
| SDK-01 | 模拟正常、分片、乱序、迟到事件、审批及空回复。反向请求不能死锁，旧 epoch 不串入新会话 | RPC 序列和投影快照 |
| SDK-02 | 模拟两条路由、切换与失败回退，恢复前验证记录的 preset，手动压缩或展示受限入口 | 路由请求记录与会话段 |
| SDK-03 | 使用真实模型完成一次工程问答和一次受控工具调用。Chat 发起写入与构建均被拒绝 | 脱敏调用轨迹、拒绝审计 |
| WS-01 | 从挂载的 prj13 读取依赖，尝试越界、链接、重叠目录和只读写入，全部正确处理 | 路径测试与摘要 |
| WS-02 | 修改带有未提交变更与 GBK 的样例，单文件撤销恢复原字节。外部再改后撤销被阻止 | 前后哈希、Diff、冲突记录 |
| CTX-01 | 手动添加、固定、移除文件，超预算提示。其它项目内容及禁止外发材料不进入请求 | 上下文清单与模拟请求 |
| KB-01 | Markdown/PDF 增删改、增量重建、中英文检索、过期与损坏输入，引用可跳转到旧版本 | 索引统计、命中位置 |
| AMD-01 | 版本混合响应优先精确页。local 失联零外发。hybrid 仅在允许时联网。真实在线公开查询一次 | 端点访问日志、引用和版本标签 |
| SK-01 | 六个上游技能逐项复核，本地两项适配。时序方法学首版提供兼容检查。IP 未验证分支保持禁用 | 来源锁、适配差异、逐项支持矩阵 |
| SK-02 | 变更上游、同版本文件变化、跨盘样例、补丁冲突及回退。运行中的技能版本不变 | 清单、拒绝结果和两个 Run |
| TASK-01 | 自由诊断、自由 Build、Chat 起草和三模板均可执行流程。一次失败后第二次尝试保留首份证据 | Task、revision、Run 时间线 |
| JOB-01 | 两个真实客户端争用 runner，加外部占用样例。幂等重投、断线、PID 复用及取消均无重复启动 | runner 账本、进程身份、启动计数 |
| JOB-02 | 实际项目完成仿真、综合与实现。分别关页面、DSH 和服务再启动，仍取得同一个真实长作业结果 | 完整日志、Job 标识、DCP 和实现报告 |
| JOB-03 | 固化输入后修改工作区，当前作业版本不变，原脚本、依赖和原输出目录无意外写入 | 根目录前后哈希、重定位 Diff |
| VFY-01 | 仲裁器正常与故意缺陷双样例，加超时替换负例。只有指定缺陷被观察时对照通过 | POS/NEG 分段原文和结果 |
| VFY-02 | 协议成功正文报错、错误阶段、保持失败、无端点、旧报告、未触发与截断逐项检验 | 预期/实际 finding 和位置 |
| VFY-03 | 正常签收成功，缺项、空集、跨 Run 引用、哈希变化、旧审批和重复签收均不产生错误签收 | 数据库记录、HTTP 状态、审计 |
| SEC-01 | 从 Chat、Build、模拟 MCP、直接 HTTP、工程脚本分别尝试越权。测试账户不能访问板卡代理或改审批 | ACL 与权限负例、零硬件调用计数 |
| HW-01 | 模拟无授权、撤销、过期、换板、换 bit/LTX 及重复请求，检查均在动作前阻止 | 请求与拒绝日志 |
| HW-02 | 经授权完成一次真实单板操作和预先定义的数据检查，记录输出与判据。不冒充双板验收 | 目标、位流哈希、实际收发和数据校验原件 |
| UI-01 | 三种视口完成提问、引用、编辑、审批、查看日志、签收，刷新和断线后不丢作业与待答项 | Playwright 轨迹、截图与人工检查 |
| EXP-01 | 导出、复查、调换文件后拒绝通过，带密钥的模拟文本不出现在界面与对外包 | 原始与脱敏清单、复核记录 |

### 17.3 开题报告的退出条件映射

| 开题报告验收场景 | 对应用例 |
|---|---|
| 真实会话与模式隔离 | ENV-01、SDK-01 至 SDK-03、SEC-01 |
| 工程检索与技能 | CTX-01、KB-01、AMD-01、SK-01、SK-02 |
| 自由会话与任务卡 | WS-01、WS-02、TASK-01 |
| 执行与恢复 | DB-01、JOB-01 至 JOB-03 |
| 验证与签收 | VFY-01 至 VFY-03、EXP-01 |
| 授权与实板 | SEC-01、HW-01、HW-02 |
| 暗色界面 | UI-01 |

正式 v1.0 需逐项对照。资源或授权缺失时只发布明确标注缺项的试用版本。某个可选官方技能在当前工具版本不兼容时，交付物要给出禁用原因和可用替代路径。不能因此省略首版承诺的核心工程或验证能力。

<a id="s18"></a>

## 18　开发顺序与完成条件

以下是同一 v1.0 内的开发工作包，编号只用于依赖与测试追踪。先完成穿过真实边界的一条小路径，再拓宽工程覆盖。

| 工作包 | 依赖 | 交付内容 | 结束时能演示什么 |
|---|---|---|---|
| DEV-01 基础 | 无 | workspace 骨架、contracts、目录策略、迁移、mock、健康检查、暗色三栏外壳 | 空库启动，展示 demo 工程，重开后状态保留。DB-01 |
| DEV-02 运行时 | 01 | profile 生成、RPC、工具桥、路由、审批、SSE、模拟供应商 | 两个角色轮流问答、断线恢复、越权拒绝。ENV-01、SDK-01/02 |
| DEV-03 首条只读路径 | 01、02 | 挂载、XPR 和 XDC、引用、上下文、最小检索、真实模型配置 | 从 prj13 问题打开引用原文，未启动 Vivado。SDK-03、WS-01、CTX-01 |
| DEV-04 作业基础 | 01，可与 02–03 并行 | 独立 runner、进程身份、资源锁、受限执行、故障注入、取消与对账 | 关掉 API 后仍能找回长时间测试作业。JOB-01、SEC-01 初测 |
| DEV-05 工程修改与任务 | 03、04 | 三模板、计划、预算、版本化文件、冻结输入、任务与运行界面 | 从 Chat 起草到受控修改，分文件撤销，失败后重新尝试。WS-02、TASK-01 |
| DEV-06 仿真与验证 | 04、05 | 正反仿真、验证器、证据定位和签收事务 | 故意缺陷被检出，旧报告和未触发测试不能签收。VFY-01 至 VFY-03 |
| DEV-07 真实构建 | 06 | 检查点配方、路径适配、真实综合实现、报告解析与证据导出 | 实现进行中重启工作台，找回同一作业及其报告。JOB-02/03、EXP-01 |
| DEV-08 知识与技能 | 03，可与 05–07 并行 | PDF、挂载、AMD 三种策略、技能锁与差异管理 | 点击历史引用核对版本，候选技能失败不污染现用包。KB-01、AMD-01、SK-01/02 |
| DEV-09 单板与发布 | 07、08 | 设备身份、作用域授权、板级数据检查、恢复与 UI 全流程 | 负例全部通过后在授权单板上验证。SEC-01、HW-01/02、UI-01，重跑完整矩阵 |

首次提交先建立 `packages/contracts` 中的 ID、枚举、错误、命令和事件 schema，生成 OpenAPI 与 mock。再提交空库迁移和 §12 约束测试。接着实现 `health → bootstrap → events`、一条模拟查询、一条携带可点击引用的消息。独立探测工程脚本隔离和长作业生存性，阻塞时保留只读路径。不要先编写所有页面后才验证执行器。

每个工作包提交时应同时包含代码、schema、迁移、测试样例、实际结果与已知限制。涉及硬件或长构建的结果保存在本机证据目录，仓库只收脱敏索引和可公开的小样例。每条失败应能定位到请求 ID、Run、Job 或对应材料。

<a id="s19"></a>

## 19　后续版本的边界

| 版本 | 首版保留的接口 | 后续新增内容 |
|---|---|---|
| `v1.0.x` | 数据迁移、规则版本、来源锁、正反样例 | 小修复、兼容更新、交互改进。历史评估保留原规则和结果 |
| `v1.1` | 输入摘要、父产物、条件、步骤、规则与原文定位 | 单机基线、固定变量、成组复跑、退化与修复比较、不可比解释、对照矩阵，评测本地 AMD RAG |
| `v1.2` | machineId、目标身份、幂等 Job、独立授权、证据清单 | PC1 控制与汇总、PC2 无头执行、节点互认、任务信封、重复投递与双端证据核验。Team Link 可作桥接 |

首版只定义本机接口，不启动跨机监听，不发远程任务，不将 PC 编号等同于板卡身份。评测数据与静态技能的留存用于复核。自动反思、经验晋升和自研 Agent Runtime 均未列入近期开发工作包。
