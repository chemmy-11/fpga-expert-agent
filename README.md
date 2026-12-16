# FPGA Expert Agent

**把 FPGA 工程问题变成有依据、可审批、可回退的复核结论。**

## 目录

- [项目定位](#项目定位)
- [一次完整工程复核](#一次完整工程复核)
- [核心能力](#核心能力)
- [本机启动](#本机启动)
- [开发与验证](#开发与验证)
- [仓库结构](#仓库结构)

## 项目定位

FPGA Expert Agent 是面向 AMD/Xilinx Vivado 工程的本机复核型专家 Agent。它不靠“聊天式代码生成”取胜，而是把模型放进一条有边界的证据链：先读工程快照和适用的作业章程，再逐次经用户授权调用专属技能、团队知识库、本地 AMD 文档 RAG 与只读 Vivado MCP，最后把事实、判断、缺口和下一步验收标准分开写清楚。模型看到了什么、调用了什么、返回了什么，都留在工作台里可回看、可核对。

它运行在本机，以 DeepSeek Harness 作为 Agent 运行时：**Chat** 用于只读问答与工程复核，**Build** 用于起草可审核的任务或修改计划。真正的写入、作业执行、差异审批和证据签收在工作台的独立流程中完成，不会由一次对话直接替用户冒险。产品根目录的 [`AGENTS.md`](AGENTS.md) 是给 FPGA Expert Agent 自己的作业章程，不是给仓库开发助手的协作说明。

## 一次完整工程复核

下面是一条在 **Build 模式**下真实跑通的复核路径。示例工程 `uart-led-demo` 面向 Artix-7 XC7A35T，包含 UART 接收逻辑、LED 输出和时钟约束 `clock.xdc`。用户只提了一句自然语言请求；Agent 先读行动手册，再经五次“允许一次”授权，依次完成知识库、AMD RAG 和 Vivado MCP 调用，最后给出可执行的下一步。

> 展示口径：本次演示对话由界面中明确标注的“本地演示通道 · expert-demo”发起固定工具步骤，并非真实 DeepSeek 模型的自由生成。五次工具授权与执行、知识库检索、本地 Qwen3 AMD RAG、Vivado MCP 离线解析/静态检查以及页面渲染，都是本机真实运行结果。配置 DeepSeek API Key 或其他模型后，同一套专家工具面与逐次审批仍然生效。

*点击任意截图会直接打开原图，便于放大查看细节；用浏览器后退即可回到本页，不再跳到仓库文件页。*

### 1. 先划定只读范围，再授权

在 Build 会话中附加 XPR 快照后发送请求：核对顶层、器件与约束，结合团队规范、专属技能和 AMD 官方依据给出时序检查清单，不修改文件。Agent 没有直接翻工程，而是先请求读取本机原创技能 `fpga-review-playbook`。授权卡写明工具、参数和边界：只有点击“允许一次”才会执行，拒绝或停止不会留下调用。

<a href="https://raw.githubusercontent.com/chemmy-11/fpga-expert-agent/main/docs/screenshots/01-ask-and-skill-approval.png" target="_blank" rel="noopener"><img src="docs/screenshots/01-ask-and-skill-approval.png" alt="Build 模式下 Agent 请求读取 fpga-review-playbook，等待用户逐次授权" width="100%" /></a>

*图 1 · 等待授权：读取专属行动手册 `fpga-review-playbook`；每次工具调用都要重新批准。*

### 2. 专属技能给出工作顺序

允许之后，`mcp__expert_kb__skill_read` 返回本机行动手册全文，轨迹卡片里能看到它的关键约束：先固定范围，读快照，再查团队规范、AMD 官方依据和只读 Vivado 检查，最后才综合结论。手册还明确要求只引用实际拿到的证据。此时 Agent 发起下一步请求——检索团队知识库，授权卡随之更新。

<a href="https://raw.githubusercontent.com/chemmy-11/fpga-expert-agent/main/docs/screenshots/02-skill-playbook.png" target="_blank" rel="noopener"><img src="docs/screenshots/02-skill-playbook.png" alt="专属技能读取完成后显示行动手册摘要，下一项知识库调用等待授权" width="100%" /></a>

*图 2 · 专属技能已加载：行动手册来自 `skills/custom/`，是只读的本机原创技能；下一步等待授权。*

### 3. 团队知识库给出可引用规范

`kb_search` 用固定术语 `report_timing_summary` 查询 SQLite FTS 索引。它返回命中 `timing-review-notes.md · L1–5 #1` 以及正文摘录，并标明“可外发片段”。知识库默认只在本机使用；即使命中了“仅限本地”的资料，也不会出现在返回给模型的文本或界面轨迹里。下一步走本地 AMD 文档 RAG。

<a href="https://raw.githubusercontent.com/chemmy-11/fpga-expert-agent/main/docs/screenshots/03-knowledge-base.png" target="_blank" rel="noopener"><img src="docs/screenshots/03-knowledge-base.png" alt="知识库命中 timing-review-notes.md，并显示可引用的定位与摘录" width="100%" /></a>

*图 3 · 知识库命中：返回标题、定位和摘录，不把仅限本地的资料交给模型。*

### 4. 本地 AMD RAG 给出版本化官方依据

Agent 以公开术语 `report_timing_summary` 调用本机 `amd_doc_search`。RAG 只访问 `127.0.0.1:8080` 的本地 Qwen3-Embedding + Weaviate 服务，不联网：本次实际返回 6 张卡片，其中 5 张包含 2023.1 版本，卡片带有文档编号、版本列表、标题、正文摘录和来源链接。检索不到或版本不匹配时，轨迹会如实标注，不会补写不存在的引用。随后 Agent 请求 Vivado MCP 离线解析工程。

<a href="https://raw.githubusercontent.com/chemmy-11/fpga-expert-agent/main/docs/screenshots/04-amd-rag.png" target="_blank" rel="noopener"><img src="docs/screenshots/04-amd-rag.png" alt="本地 AMD RAG 返回 6 张卡片，其中 5 张包含 2023.1 版本，并显示 UG906 文档摘录" width="100%" /></a>

*图 4 · AMD 文档 RAG：固定公开术语、本机检索、版本化卡片；下方是下一项工具授权。*

### 5. Vivado MCP 做离线只读检查

`parse_xpr` 由本机 `mcp_ctl.py` 纯 Python 离线解析当前工程的 XPR，不启动 Vivado：轨迹确认器件 `xc7a35tcsg324-1`、顶层 `uart_led_top` 和时钟约束 `clock.xdc`。下一项 `xdc_lint` 同样只读，对当前工程唯一可读的 XDC 做静态检查；模型侧没有任意 shell、Tcl、综合或下载工具，也不能指定路径。

<a href="https://raw.githubusercontent.com/chemmy-11/fpga-expert-agent/main/docs/screenshots/05-vivado-mcp.png" target="_blank" rel="noopener"><img src="docs/screenshots/05-vivado-mcp.png" alt="Vivado MCP parse_xpr 离线解析结果显示顶层和约束，xdc_lint 等待逐次授权" width="100%" /></a>

*图 5 · Vivado MCP：`parse_xpr` 已返回真实解析结果，`xdc_lint` 仍等待本次授权。*

### 6. 汇成可执行的结论与边界

允许 `xdc_lint` 后，它返回退出码 0 和 `=== XDC 静态检查: PASS ===`。Agent 随即把五路证据收束成一段可核对的回答：工程与器件由快照和解析结果互证；约束只得到静态检查的有限结论；团队规范和 AMD 文档分别标明来源；明确说明尚未运行综合/实现，不能宣称时序收敛；下一步交给人在 Vivado 2023.1 中运行 `report_timing_summary` 与 `check_timing`。回答下方可以继续“起草任务”，进入工作台的任务、差异、作业与证据签收流程。

<a href="https://raw.githubusercontent.com/chemmy-11/fpga-expert-agent/main/docs/screenshots/06-synthesis.png" target="_blank" rel="noopener"><img src="docs/screenshots/06-synthesis.png" alt="xdc_lint 返回 PASS 后，Agent 汇总工程、规范、AMD RAG 与 MCP 证据并给出下一步" width="100%" /></a>

*图 6 · 结论与边界：列出已确认事实、证据来源和需人工执行的下一步，不把静态通过说成时序收敛。*

这条流程背后是服务端的硬约束：每次调用生成一次性审批记录；`localOnly` 资料在返回前被过滤；MCP 只暴露无参的 `parse_xpr` / `xdc_lint`，并且对“仅限本地”的工程直接拒绝；模型只能使用本轮实际提供的工具。工具的原始输出会脱敏为相对工程信息，结果卡片只保留理解结论所需的证据。

## 核心能力

- **产品化的专家作业章程**：`AGENTS.md` 定义 FPGA Expert Agent 的身份、标准复核顺序、回答结构、安全红线与失败降级规则，并作为系统 Persona 注入运行时。
- **受控专家工具面**：`project_get`、`skill_list` / `skill_read`、`kb_search`、`amd_doc_search`、`parse_xpr`、`xdc_lint` 全部经网关暴露，参数按严格 schema 校验；逐次审批与运行轨迹直接显示在对话里。
- **本地知识与 AMD RAG**：知识库支持文本、Markdown、PDF 的索引与引用；AMD 文档用本机 Qwen3-Embedding + Weaviate 检索固定公开术语，可在“AMD 文档”页签一键启动本地服务并查看真实评测结果。
- **专属技能与本地适配**：加载本机原创只读行动手册，同时保留 Ross 技能清单的本地适配约束（例如未批准例外不放行、未验证配置默认禁用）。
- **可审核的工程闭环**：挂载只读或可编辑工程、Chat/Build 分支、任务草稿、差异预览与回退、冻结配方作业、证据签收、回归对照矩阵、双主题工作台与内置终端。
- **可选模型设置**：内置 DeepSeek 官方支持 `deepseek-flash` / `deepseek-v4-pro`，可按会话选择模型与思考深度；也可接入 OpenAI Chat Completions 兼容的自定义供应商。API Key 仅保存在本机，不回显。

## 本机启动

需要 Windows、Node.js 24.24.0，以及用于浏览器测试的 Microsoft Edge。新克隆的仓库不含 `.tools/`：可以把便携 Node 放到 `.tools/node-v24.24.0-win-x64/`，也可直接使用 PATH 中的同版 Node。Vivado MCP 离线工具默认查找 D 盘的本机安装（可用 `FPE_VIVADO_MCP_PY`、`FPE_VIVADO_MCP_CTL`、`FPE_VIVADO_MCP_CWD` 覆盖）；本地 RAG 需要 Docker Desktop 与离线 Qwen 模型包，按“AMD 文档 → 快捷启动本地 RAG”的提示即可拉起服务。

```powershell
$env:Path = "$PWD\.tools\node-v24.24.0-win-x64;$env:Path"
npm.cmd ci
npm.cmd ci --prefix runtime/dsh
.\Start-DSH.ps1
```

启动后在两分钟内打开终端打印的本机一次性链接（默认 `http://127.0.0.1:4181`）。只做本机工程功能可用 `.\Start-DSH.ps1 -Offline`。未配置模型密钥也能进入工作台：聊天前可在左下角“设置 → 模型供应商”里保存 DeepSeek 官方 API Key，或启动前设置 `DEEPSEEK_API_KEY`。批准后的 Vivado 配方作业需要另行运行 `.\Start-Runner.ps1`。默认数据目录为 `D:/fpe-data`，可用 `FPE_DATA` 指向短英文路径；定时运行 `npm.cmd run db:backup` 备份应用数据库。发布包与校验值见 [GitHub Release v1.1.1](https://github.com/chemmy-11/fpga-expert-agent/releases/tag/v1.1.1)。

## 开发与验证

在项目根目录执行（确保使用 Node.js 24.24.0）：

```powershell
$env:Path = "$PWD\.tools\node-v24.24.0-win-x64;$env:Path"
npm.cmd run check        # tsc + 单元测试
npm.cmd run build        # 构建工作台与服务端
npm.cmd run test:e2e     # 使用 Microsoft Edge 的 Playwright 端到端测试
npm.cmd run dev:mock     # 仅模拟库的本地开发工作台
```

当前基线（v1.1.1）：`check` 覆盖 14 个单测文件、113 项测试；端到端 17 项测试包含一条完整的专家工作流——真实逐次点击授权，依次执行技能、知识库、AMD RAG、`parse_xpr` 与 `xdc_lint`，并断言五张工具轨迹与最终回答。自动测试中的 RAG 与 MCP 通过确定性替身注入，以避免依赖本机 Docker / Vivado；展示截图来自真实本机服务调用。模拟库保存在 `.data/mock/workbench.sqlite`，与真实项目数据隔离。

## 仓库结构

- `apps/web`、`apps/server`：双主题工作台、本地 API、会话/任务/审批、知识库与受控专家工具实现（`expertTools.ts` 等）。
- `packages/contracts`、`packages/db`：共享数据契约（含工具轨迹 `ToolTrace`）与 SQLite 迁移。
- `packages/runtime`、`runtime/dsh`：DSH 运行时适配、模型网关、临时工具网关与 MCP stdio 桥。
- `packages/runner`：作业调度、冻结输入、配方与证据校验。
- `skills/lock.json`、`skills/custom/fpga-review-playbook/SKILL.md`：Ross 技能兼容清单与本地原创只读行动手册。
- `AGENTS.md`：供产品内 FPGA Expert Agent 使用的作业章程。
- `scripts`、`tests`：维护脚本、单元测试与浏览器端到端测试。
- 本地产物不入库：`.tools/`、`.data/`、`release/`、`rag/`、`test-results/` 与 API Key / 会话数据库。
