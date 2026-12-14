# FPGA Expert Agent

面向 FPGA 工程的专家型 Agent 工作台。

- **Chat**：方案讨论、读文档、查知识库、维护知识库。
- **Build**：改 RTL/XDC、跑 Vivado、上板、取证。
- **任务卡**：目标、判据、证据、多次执行挂在同一张卡上；自由会话也保留。
- **知识库**：规范 / 坑账本 / AMD 官方引用卡，本地 FTS5 检索，结论带引用。
- **双机**：PC1 控制面 + PC2 无头节点，A2A 任务与证据对账。

## v1.0 开发进度

目前为 v1.0.0-dev.3。上方是产品规划，双机协作排在 v1.2。当前可用 DSH 真实对话和独立的模拟工作台。Chat 与 Build 分别维护会话，两者都只读，均不能执行 Vivado、写入工程或操作硬件。

### DSH 工作台

在项目根目录用 PowerShell 运行 `./Start-DSH.ps1`。首次运行安装锁定的依赖并构建前端，按终端提示隐藏输入 OpenCode Go 密钥。也可使用进程环境变量 `OPENCODE_GO_API_KEY`。打开 [真实对话](http://127.0.0.1:4181/)，按 Ctrl+C 结束。发送消息会使用订阅额度，启动本身不会向模型发请求。

1. 选择 Project 13、Project 6，或点击“挂载工程”，输入包含 XPR、RTL 和约束的本机根目录。新目录默认仅限本地。只有允许向 Go 发送选中材料时才取消勾选。
2. 默认只发送对话。可预览并勾选工程摘要，或从“工程文件”“XDC”“搜索源码”选择具体行段。附加只发一轮，固定跨回合沿用。可在“上下文”调整预算和排除项。点击回答中的引用查看历史版本，再点击“对比当前源码”。排除材料不会撤回已有模型历史。
3. 可在生成过程中刷新、处理提问或停止回答。中断的对话保留历史，需要新开会话。每轮使用独立进程，恢复要等待 DSH 启动。
4. 默认数据目录为 `D:/fpe-data`，可通过 `FPE_DATA` 修改。SQLite 和 DSH 会话文件包含对话与已选快照，请保存在仅自己可访问的目录。

详见 [DEV-02 运行时](docs/dev-02.md)、[DEV-03 工程浏览与引用](docs/dev-03.md) 和 [本机接口](http://127.0.0.1:4181/api/v1/openapi.json)。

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

单独运行 `npm.cmd run probe:go` 可通过既有预研目录中的 DSH 0.3.0-rc.1 检查 OpenCode Go 的 DeepSeek V4.1 Flash 1017 连接。需本机已有 `.p0/node_modules/@deepseek-ai/dsh`，使用交互式隐藏输入或进程环境变量 `OPENCODE_GO_API_KEY`。该命令向提供方发送一次固定测试问题，可能消耗订阅额度。它不读取工程资料，工作台不会自动启用该路由。请勿将密钥写入文件。

## 文档

- [新版开题报告](FPGA-Expert-Agent开题报告.md)
- [设计文档与开发工作包](docs/design.md#s18)
- [P0 验证清单](docs/p0-checklist.md)
- [P0 验证结果](docs/p0-results.md)

## 规划中的仓库结构

```
apps/
  web/        # Vite + React 前端
  server/     # Fastify 后端：会话代理、任务、证据、知识库、A2A
  mcp-task/   # expert-task MCP server
  mcp-kb/     # expert-kb MCP server
packages/
  shared/     # 类型、schema、常量
  profiles/   # 两套 DSH profile 生成器与安装脚本
kb/           # 知识库源文件与索引
templates/    # 任务卡模板
docs/         # 设计文档
```
