# FPGA Expert Agent

**v1.1.1 · Windows 单机试用版**。本版实装并验证了 AMD Qwen3 本地 RAG、右侧“终端”页签、DeepSeek 官方内置模型、按会话调整模型与思考深度，以及随主题切换的终端配色。RAG 使用本机 Qwen3-Embedding-0.6B 的 Docker 镜像栈，评测面板从“回归”移到“AMD 文档”，新增“快捷启动本地 RAG”和单行摘要；终端可运行日常 PowerShell 命令并实时查看 MCP Vivado 工具输出，不再为这些工具调用弹出黑色控制台窗口；启动不再要求输入 API Key，凭据只保存在本机。v1.1.0 的回归复现、对照矩阵、多页签等能力保留。更新、真实评测数据与边界见 [v1.1.1 更新与验证记录](docs/v1.1.1.md)；v1.1.0 更新见 [v1.1.0 记录](docs/v1.1.0.md)，v1.0.2 界面更新见 [v1.0.2 记录](docs/v1.0.2.md)，v1.0 验收范围和缺项见 [v1.0 验证记录](docs/v1.0.md)。当前不接触板卡，尚未满足正式版全部退出条件；双机协作计划在 v1.2，经验与技能自动演化暂缓。仓库已公开：[chemmy-11/fpga-expert-agent](https://github.com/chemmy-11/fpga-expert-agent)；v1.1.0 发布包与校验值仍见 [GitHub Release v1.1.0](https://github.com/chemmy-11/fpga-expert-agent/releases/tag/v1.1.0)。

## 界面展示

下表六张截图均由真实工作台本地渲染（1440×900），一行两张。关于演示通道与真实数据的说明见图下注记。

| Chat · 工程快照复核 | Build · 可审核的修改计划 |
| :---: | :---: |
| [![Chat：附加工程快照后给出复核结论](docs/screenshots/01-chat-project-review.png)](docs/screenshots/01-chat-project-review.png) | [![Build：输出检查范围、步骤与验收判据](docs/screenshots/02-build-review-plan.png)](docs/screenshots/02-build-review-plan.png) |
| 挂载示例工程后附加 XPR 快照，按顶层、时钟约束与下一步检查给出三点复核结论；卡片底部可选模型。 | Build 模式输出检查范围、计划步骤、验收判据与可回退边界，只提出计划，不直接修改工程。 |
| Build × AMD 文档 · 本地 RAG 评测 | MCP Vivado · 实时工具反馈 |
| :---: | :---: |
| [![Build 模式下运行真实本地 AMD RAG 评测](docs/screenshots/03-build-rag-evaluation.png)](docs/screenshots/03-build-rag-evaluation.png) | [![右侧终端实时输出 MCP Vivado 工具列表](docs/screenshots/04-mcp-vivado-terminal.png)](docs/screenshots/04-mcp-vivado-terminal.png) |
| 在 Build 模式右侧打开 AMD 文档，运行真实本地 Qwen3 RAG 评测：本次 10 项命中 6、不可用 0，召回率 60.0%；延迟随运行波动。 | 右侧“终端 → MCP Vivado”自动执行只读 `mcp_ctl.py list`，实时流式列出工具并显示退出码 0；深色主题为黑 + 深灰。 |
| 对话卡片 · DeepSeek 官方模型与思考深度 | 浅色主题 · 日常终端 |
| :---: | :---: |
| [![对话卡片选择 DeepSeek 官方模型与最高思考深度](docs/screenshots/06-deepseek-model-thinking.png)](docs/screenshots/06-deepseek-model-thinking.png) | [![浅色主题下在终端运行 docker ps](docs/screenshots/05-light-terminal-docker.png)](docs/screenshots/05-light-terminal-docker.png) |
| 内置 DeepSeek 官方支持 `deepseek-flash`（默认）与 `deepseek-v4-pro`，思考深度为关闭 / 低 / 高 / 最高（默认高）；图中为选择 `deepseek-v4-pro` + 最高后的待发送草稿。 | 浅色主题的终端使用浅蓝配色；在持久 PowerShell 中执行 `docker ps`，实时返回本机 RAG 容器的真实状态。 |

> 截图注记：本机没有可用的 `DEEPSEEK_API_KEY`，原有自定义通道实测返回 401，因此 Chat 与 Build 两张图中的对话回复由明确标注的“本地演示通道”示例服务生成，示例工程为 `uart-led-demo`；06 仅展示 DeepSeek 官方控件与示例草稿，未调用官方 API。03 的本地 Qwen RAG 评测、04 的 `mcp_ctl.py list` 与 05 的 `docker ps` 均为本机真实运行结果。在设置中保存 DeepSeek API Key 或配置环境变量 `DEEPSEEK_API_KEY` 后，即可切换到真实官方模型对话。

## 本机启动

在项目根目录使用 PowerShell。需要 Node.js 24.24.0。启动脚本优先使用本目录里的便携 Node，也可以使用 PATH 中的同版 Node。新克隆的仓库不含 `.tools/`：请安装 Node.js 24.24.0，或把便携版放到 `.tools/node-v24.24.0-win-x64/`。首次启动需要安装两份锁定的依赖。浏览器测试使用 Microsoft Edge。

```powershell
.\Start-DSH.ps1
```

- 启动不再要求输入 API Key。内置模型供应商为 **DeepSeek 官方**（`https://api.deepseek.com/v1`），默认模型 `deepseek-flash`，另有 `deepseek-v4-pro`。可在左下角“设置 → 模型供应商”的内置 DeepSeek 官方卡片中保存 API Key 到本机数据库，或启动前设置进程环境变量 `DEEPSEEK_API_KEY`（本机保存的 Key 优先）；界面和接口不回显密钥。未配置密钥时仍可直接进入工作台，在设置中添加、启用 OpenAI Chat Completions 兼容的自定义供应商。启动过程不向模型发消息。只运行本机工程功能时使用 `.\Start-DSH.ps1 -Offline`，该模式关闭模型，AMD 联网查询仍须单独勾选。
- 在 2 分钟内打开终端打印的本机一次性链接，默认端口 4181。重新授权用另一个终端运行 `.\Open-Workbench.ps1`，自定义端口时两个脚本传入相同的 `-Port`。不要分享终端中的启动链接。
- Vivado 作业需要独立启动 `.\Start-Runner.ps1`。本机只有一个 runner，若已在运行请勿重复启动。使用已审核的 Vivado 2023.1 工具目录和 Project 13 文件锁，不能提交任意 Tcl、命令或设备操作。外部客户端占用时等待，取消在工具步骤边界生效。关闭浏览器和 API 不会取消已接收的作业。独立终端仍需保持运行，主机重启不会自动续跑。
- AMD 本地 RAG 需要本机 Docker Desktop 可用，Qwen 离线包位于 `rag/qwen3-embedding-0.6b`（不入库，安装与校验见 [v1.1.1 记录](docs/v1.1.1.md)）。打开“AMD 文档”后点击“快捷启动本地 RAG”会通过本机 Compose 配置启动服务，并等待 `127.0.0.1:8080` 的 MCP 握手成功才报告就绪；首次导入快照可能较慢，可查看启动日志或稍后重试。Docker CLI 不在默认 PATH 时由工作台自动查找，也可在右侧“终端”中手动执行 docker 命令。
- 默认数据目录为 `D:/fpe-data`，所有进程可使用相同的 `FPE_DATA` 指向短英文路径。注意保护会话、原始证据和数据库。应用和 runner 目前使用同一 Windows 用户，仅供可信本机工程试用。

本次发布跳过 DEV-07。真实综合实现入口默认关闭，后续实测步骤见 [验证记录](docs/v1.0.md#后续真实构建)。HW-02 保持关闭。

## 一次工程复核

1. 选择内置 Project 13 或 Project 6，或挂载包含 XPR 的目录：在挂载页点“选择目录”打开本机文件夹选择器，也可手工填写路径。挂载默认只读、仅本地。需要修改时在确认挂载前勾选允许编辑。不要把包含秘密或不受信任脚本的工程交给试用版。
2. 在左侧栏顶部选择 Chat 或 Build 模式；切换模式会新建会话。新会话欢迎区在 Chat/Build 下各只显示一句欢迎语。在对话框输入卡片底部可按当前会话选择模型与思考深度：内置 DeepSeek 官方提供 `deepseek-flash`、`deepseek-v4-pro` 以及关闭 / 低 / 高 / 最高四档思考深度（默认高）；自定义供应商只提供“默认”档位，不下发思考参数。切换模型或深度会开启新的运行分支并在原会话保留历史，新建会话恢复为当前默认供应商。在对话里通过上下文芯片选择 XPR 摘要、XDC 或文件行段，检查上下文预算。按需附加一轮或固定跨轮材料。已发给模型的历史不会因移除引用而撤回。点击引用会在右侧打开“引用详情”页签并与当前源码比较。
3. 点击回答下方的“起草任务”，或用 Ctrl+K 打开右侧工作台栏。工作台默认显示“开始”页，可从任务、作业、编辑、知识库、AMD 文档、技能、回归与终端八个大按钮进入。右侧栏使用顶部页签：开始页常驻不可关闭，可同时打开多个页面，并逐个关闭或切换；点“+”可回到开始页。左右侧栏会滑入/滑出（Ctrl+B 切换左栏、Ctrl+Shift+E 切换右栏）；右侧栏收起后用页头“展开工作台”重新打开。拖动右栏左缘可调宽，聚焦分隔条后也可用左右方向键。选择约束诊断或正反仿真，核对输入摘要、配方、预算和判据，再批准。板级模板仅可保存草稿。非内置工程只开放静态诊断。
4. 在 Build 会话的编辑页选择文件，手改或载入回答中的代码块，核对完整 Diff，再批准或拒绝。代码块会替换编辑框全部内容。撤销也须重看 Diff。文件若被其他工具改变，旧差异不能应用。
5. 在作业页查看日志并核验收据，在任务页查看每次运行及原始材料。只有必需项通过才能签收。导出生成本机复核清单，包含材料摘要和判据定位，不包含原始 RTL、bit 文件或密钥。
6. 在知识库页导入 UTF-8 文本、Markdown 或有文字层的 PDF。默认仅本机查询，允许外发的资料可手动附加一轮。AMD 仅发送选定的公开术语。技能页管理经复核的兼容性清单，不加载上游脚本。
7. 在“开始”页点击“回归”进入“回归与对照”：新建回归时选择一个已评估且已结束的基线 Run，指定允许变量与检查项；加入同项目的候选 Run 或复跑基线，查看逐项比较（新增失败、已有失败、恢复、无变化、缺证、不可比/等待评估）并展开原始报告。可为回归构建并保存一张对照矩阵（缺格单列，不从中推断结论）。本地 RAG 评测已移至“AMD 文档”页。详细口径与边界见 [v1.1.0 记录](docs/v1.1.0.md) 与 [v1.1.1 记录](docs/v1.1.1.md)。v1.1.0 将数据库 `user_version` 升到 2；v1.1.1 无新增迁移。升级前仍建议先运行 `npm.cmd run db:backup`，升级后不要由旧版程序直接打开数据库。
8. 在“开始”页点击“AMD 文档”：上方可查询 AMD/Xilinx 文档；下方是“本地 AMD RAG 评测”面板。点击“快捷启动本地 RAG”可拉起本机 Docker/AMD 栈并显示状态与启动日志；点击“运行本地 AMD RAG 评测”用工作台内置的十个固定术语做真实本地查询，展示总数、命中、不可用、召回率、平均/最大/P95 延迟、工作台资源采样和逐项结果。摘要卡片为单行紧凑布局，不再显示第二行英文代码字段；历史记录折叠保留最近十条。评测只访问 `127.0.0.1:8080`，资源数值只代表工作台 Node 进程，不等同于独立 AMD 部署；实测召回率与未命中项按真实结果记录，不保证 10/10。详细口径与边界见 [v1.1.1 记录](docs/v1.1.1.md)。
9. 在“开始”页点击“终端”进入右侧终端页签：“日常命令”是持久 Windows PowerShell（UTF-8，保留工作目录、变量和函数，可输入 `docker ps`、`git status` 等，支持发送、重启终端、中断当前命令、清空显示）；“MCP Vivado”自动执行只读 `mcp_ctl.py list`，并在侧栏实时流式显示 `mcp_ctl.py` 的参数输出，输入直接作为脚本参数而不经过 shell，不会自动启动 Vivado 会话。原先这些 MCP 工具调用会弹出黑色控制台窗口，现在设置 `windowsHide` 并把输出集中到侧栏。终端配色随主题切换：浅色主题使用浅蓝系，深色主题使用近黑 + 深灰，并保持等宽字体与错误/警告/成功状态可读。终端仅真实本机工作台可用；日常终端不是完整的交互式终端，不能直接驱动需要逐行 stdin 的程序；关闭终端页签会结束其两个会话。详见 [v1.1.1 记录](docs/v1.1.1.md)。
10. 在左下角“设置”里，一级目录包括“外观”“模型供应商”“关于”。“外观”可切换深色、浅色或跟随系统，主题保存在本机浏览器；“模型供应商”中内置 **DeepSeek 官方**卡片可设置、更新或清除本机 API Key（也可由 `DEEPSEEK_API_KEY` 提供），另可添加、编辑、删除并启用 OpenAI Chat Completions 兼容的自定义供应商。当前供应商作为新会话的默认模型来源，已有会话保持自己的模型路由；对话卡片可按会话另选模型与思考深度。启动无需输入 API Key；密钥不会回显，保存在本机数据库并在后续启动继续生效；密钥目前未额外加密，只应放在可信本机。根目录 [AGENTS.md](AGENTS.md) 记录代理协作约定与安全边界。

运行 `npm.cmd run db:backup` 会备份应用 SQLite，在新目录恢复校验，保留原库。作业、DSH 会话和内容库需要另行备份。接口说明在登录后的 `/api/v1/openapi.json`。另见 [运行时](docs/dev-02.md) 与 [工程浏览](docs/dev-03.md)。

### 模拟工作台

在项目根目录用 PowerShell 运行 `./Start-Mock.ps1`，浏览器访问 [本地工作台](http://127.0.0.1:4180/)。默认读取便携 Node.js 24.24.0，首次缺依赖时自动执行 npm ci。端口占用时可指定 `-Port 4181`。在启动终端按 Ctrl+C 退出。

### 开发与验证

以下命令在项目根目录执行。若使用仓库外的 Node，请确保版本匹配。

```powershell
$env:Path = "$PWD\.tools\node-v24.24.0-win-x64;$env:Path"
npm.cmd ci
npm.cmd ci --prefix runtime/dsh
npm.cmd run doctor
npm.cmd run db:migrate
npm.cmd run check
npm.cmd run test:e2e
npm.cmd run dev:mock
```

模拟库保存在 `.data/mock/workbench.sqlite`，与后续真实项目隔离。自动化测试使用内存库和独立临时目录。若本机存在 Project 13，会额外只读验证其时钟约束，供应商仅监听回环地址。浏览器测试使用 Microsoft Edge。构建后可用 `npm.cmd start` 直接运行，`npm.cmd run dev` 目前也只启动模拟版。接口定义见 [OpenAPI](http://127.0.0.1:4180/api/v1/openapi.json)。

`npm.cmd run probe:go` 是早期预研脚本，仅用于通过 `.p0/node_modules/@deepseek-ai/dsh` 检查 OpenCode Go 的旧连接；它不是工作台的内置路由（内置已改为 DeepSeek 官方）。该命令使用隐藏输入或 `OPENCODE_GO_API_KEY`，会向提供方发送一次固定测试问题并可能消耗额度，不读取工程资料。请勿将密钥写入文件。

## 文档

入口：[文档索引](docs/README.md)。

| 文档 | 内容 |
| --- | --- |
| [开题报告](docs/proposal.md) | 范围、版本安排与验收场景（权威口径） |
| [v1.1.1 更新与验证记录](docs/v1.1.1.md) | DeepSeek 官方内置、对话模型/思考深度、主题终端、Qwen3-Embedding-0.6B 本地 RAG 与右侧终端实测、测试与展示截图说明 |
| [AGENTS.md](AGENTS.md) | 仓库协作约定、命令、安全边界与 v1.1.1 要点 |
| [v1.1.0 更新与验证记录](docs/v1.1.0.md) | 单机回归复现、对照矩阵、本地 AMD RAG 评测、一句欢迎语与右侧多页签顶栏 |
| [v1.0.2 更新与验证记录](docs/v1.0.2.md) | DSH 开始页、滑出侧栏、顶部模式切换、设置一级目录与双主题 |
| [v1.0.1 更新与验证记录](docs/v1.0.1.md) | 目录选择、右侧工作台侧栏、自定义模型供应商与回归证据 |
| [v1.0 验证记录](docs/v1.0.md) | 本轮实测范围、证据与缺项 |
| [技术设计](docs/design.md) | 详细设计；[§18 开发工作包](docs/design.md#s18) |
| [运行时接入记录](docs/dev-02.md) | DSH 接入、模型路由与会话 |
| [工程挂载记录](docs/dev-03.md) | XPR/XDC 解析、上下文与引用 |
| [P0 验证清单](docs/p0-checklist.md) · [P0 验证结果](docs/p0-results.md) | 预研阶段证据 |
| [项目展示与简历规划](docs/showcase-resume.md) | 展示与简历口径 |
| [归档 · 早期开题报告](docs/archive/proposal-ai-infra.md) | AI Infra 方向的早期构想，已不适用 |

## 仓库结构

- `apps/web`、`apps/server`：深浅双主题工作台与本地服务（会话、任务、作业、知识库、访问控制）。
- `packages/contracts`、`packages/db`：共享契约、迁移与数据库初始化。
- `packages/runtime`、`runtime/dsh`：DSH 适配与锁定的 0.3.0-rc.1 依赖。
- `packages/runner`：作业调度、冻结输入、配方与报告校验。
- `scripts`、`tests`、`skills`：维护脚本、单元/浏览器测试、技能兼容性清单（`skills/lock.json` 记录 Ross 与本地适配差异）。
- `docs`：设计与验证文档，入口 [docs/README.md](docs/README.md)。
- 本地产物（不入库）：`.tools/` 便携 Node、`.p0/` 预研、`.data/` 数据、`test-results/`、`release/`、`rag/` 本地 Qwen RAG 离线包与运行时。
