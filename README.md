# FPGA Expert Agent

**v1.0.2 · Windows 单机试用版**。本版把右侧工作台改为 DSH 风格“开始”页与大按钮入口，为左右侧栏增加滑入/滑出动效，把 Chat/Build 模式移到左侧栏顶部，为设置新增一级目录与浅色/跟随系统主题，并按 Codex 参考图调整为中性近黑深色与紧凑左栏。更新与验证见 [v1.0.2 记录](docs/v1.0.2.md)，v1.0.1 能力见 [v1.0.1 记录](docs/v1.0.1.md)，v1.0 的完整验收范围和缺项见 [v1.0 验证记录](docs/v1.0.md)。当前不接触板卡，尚未满足正式版全部退出条件。双机协作计划在 v1.2，经验与技能自动演化暂缓。发布包与校验值见 [GitHub Release v1.0.2](https://github.com/chemmy-11/fpga-expert-agent/releases/tag/v1.0.2)。

## 本机启动

在项目根目录使用 PowerShell。需要 Node.js 24.24.0。启动脚本优先使用本目录里的便携 Node，也可以使用 PATH 中的同版 Node。新克隆的仓库不含 `.tools/`：请安装 Node.js 24.24.0，或把便携版放到 `.tools/node-v24.24.0-win-x64/`。首次启动需要安装两份锁定的依赖。浏览器测试使用 Microsoft Edge。

```powershell
.\Start-DSH.ps1
```

- 在终端隐藏输入 OpenCode Go 密钥，或事先在进程环境配置 `OPENCODE_GO_API_KEY`；也可以直接留空，随后在左下角“设置”中添加 OpenAI 兼容的自定义供应商。启动过程不向模型发消息。需要只运行本机工程功能时使用 `.\Start-DSH.ps1 -Offline`，该模式关闭模型，AMD 联网查询仍须单独勾选。
- 在 2 分钟内打开终端打印的本机一次性链接，默认端口 4181。重新授权用另一个终端运行 `.\Open-Workbench.ps1`，自定义端口时两个脚本传入相同的 `-Port`。不要分享终端中的启动链接。
- Vivado 作业需要独立启动 `.\Start-Runner.ps1`。本机只有一个 runner，若已在运行请勿重复启动。使用已审核的 Vivado 2023.1 工具目录和 Project 13 文件锁，不能提交任意 Tcl、命令或设备操作。外部客户端占用时等待，取消在工具步骤边界生效。关闭浏览器和 API 不会取消已接收的作业。独立终端仍需保持运行，主机重启不会自动续跑。
- 默认数据目录为 `D:/fpe-data`，所有进程可使用相同的 `FPE_DATA` 指向短英文路径。注意保护会话、原始证据和数据库。应用和 runner 目前使用同一 Windows 用户，仅供可信本机工程试用。

本次发布跳过 DEV-07。真实综合实现入口默认关闭，后续实测步骤见 [验证记录](docs/v1.0.md#后续真实构建)。HW-02 保持关闭。

## 一次工程复核

1. 选择内置 Project 13 或 Project 6，或挂载包含 XPR 的目录：在挂载页点“选择目录”打开本机文件夹选择器，也可手工填写路径。挂载默认只读、仅本地。需要修改时在确认挂载前勾选允许编辑。不要把包含秘密或不受信任脚本的工程交给试用版。
2. 在左侧栏顶部选择 Chat 或 Build 模式；切换模式会新建会话。在对话里通过上下文芯片选择 XPR 摘要、XDC 或文件行段，检查上下文预算。按需附加一轮或固定跨轮材料。已发给模型的历史不会因移除引用而撤回。点击引用打开历史快照并与当前源码比较。
3. 点击回答下方的“起草任务”，或用 Ctrl+K 打开右侧工作台栏。工作台默认显示“开始”页，可从任务、作业、编辑、知识库、AMD 文档、技能六个大按钮进入；也可用右侧图标轨道切换，并随时回到开始页。左右侧栏会滑入/滑出（Ctrl+B 切换左栏、Ctrl+Shift+E 切换右栏）；右侧栏收起后用页头“展开工作台”重新打开。拖动右栏左缘可调宽，聚焦分隔条后也可用左右方向键。选择约束诊断或正反仿真，核对输入摘要、配方、预算和判据，再批准。板级模板仅可保存草稿。非内置工程只开放静态诊断。
4. 在 Build 会话的编辑页选择文件，手改或载入回答中的代码块，核对完整 Diff，再批准或拒绝。代码块会替换编辑框全部内容。撤销也须重看 Diff。文件若被其他工具改变，旧差异不能应用。
5. 在作业页查看日志并核验收据，在任务页查看每次运行及原始材料。只有必需项通过才能签收。导出生成本机复核清单，包含材料摘要和判据定位，不包含原始 RTL、bit 文件或密钥。
6. 在知识库页导入 UTF-8 文本、Markdown 或有文字层的 PDF。默认仅本机查询，允许外发的资料可手动附加一轮。AMD 仅发送选定的公开术语。技能页管理经复核的兼容性清单，不加载上游脚本。
7. 在左下角“设置”里，一级目录包括“外观”“模型供应商”“关于”。“外观”可切换深色、浅色或跟随系统，主题保存在本机浏览器；“模型供应商”可添加、编辑、删除并启用 OpenAI Chat Completions 兼容的自定义供应商，或切回内置 OpenCode Go。新会话使用当前供应商，已有会话保持原路由。API Key 不会回显；供应商配置保存在本机数据库，密钥目前未额外加密，只应放在可信本机。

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

单独运行 `npm.cmd run probe:go` 可通过既有预研目录中的 DSH 0.3.0-rc.1 检查 OpenCode Go 的 DeepSeek V4.1 Flash 1017 连接。需本机已有 `.p0/node_modules/@deepseek-ai/dsh`，使用交互式隐藏输入或进程环境变量 `OPENCODE_GO_API_KEY`。该命令向提供方发送一次固定测试问题，可能消耗订阅额度。它不读取工程资料，工作台不会自动启用该路由。请勿将密钥写入文件。

## 文档

入口：[文档索引](docs/README.md)。

| 文档 | 内容 |
| --- | --- |
| [开题报告](docs/proposal.md) | 范围、版本安排与验收场景（权威口径） |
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
- 本地产物（不入库）：`.tools/` 便携 Node、`.p0/` 预研、`.data/` 数据、`test-results/`、`release/`。
