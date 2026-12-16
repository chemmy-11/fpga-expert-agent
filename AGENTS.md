# AGENTS.md

本文件给在本仓库工作的 AI 编程代理和贡献者提供最小必要约定。用户需求与更具体的文档优先于本文件。

## 项目概况

FPGA Expert Agent 是 Windows 单机试用的 FPGA 工程复核助手：本地工作台（React + Vite + Fastify + SQLite）集成 DSH 0.3.0-rc.1 运行时、Vivado 2023.1 作业、回归复现/对照矩阵、本地 AMD RAG 和侧栏终端。当前版本 `1.1.1`。

- `apps/web`：React 工作台。入口 `apps/web/src/main.tsx`；样式在 `style.css`、`theme-light.css`、各面板自己的 CSS 中。
- `apps/server/src`：Fastify API 与领域服务。`app.ts` 管会话/设置/访问控制；`live.ts` 接通运行时；`providers.ts` 管模型供应商与路由；`dsh.ts` 是真实启动入口（免 API Key 提示）；`operations.ts` 注册终端、RAG 等本地操作。
- `packages/contracts/src`：zod 契约与 OpenAPI；前后端都从这里引用类型。
- `packages/db/src`：SQLite 迁移与初始化（当前 `user_version` 2，不要随意改迁移历史）。
- `packages/runtime/src`：DSH 会话桥、模型路由与网关；`runtime/dsh` 是锁定的 DSH 依赖，**不要手改其内部文件**。
- `packages/runner/src`：作业调度、台账、报告校验。
- `tests/unit`：Vitest 单测；`tests/e2e`：Playwright + Microsoft Edge 浏览器测试。
- `docs`：版本记录与设计；历史版本记录不要回改结论，新增记录和补记。
- `scripts`：备份、恢复、技能校验等维护脚本。

## 常用命令（PowerShell）

便携 Node 位于 `.tools/node-v24.24.0-win-x64`。命令前可按需执行：

```powershell
$env:Path = "$PWD\.tools\node-v24.24.0-win-x64;$env:Path"
```

```powershell
npm.cmd ci
npm.cmd ci --prefix runtime/dsh
npm.cmd run check          # tsc --noEmit + Vitest
npm.cmd run build          # tsc --noEmit + Vite build
npm.cmd run test:e2e       # build + Playwright（Edge，workers=1）
npm.cmd run dev:mock       # 仅本地模拟数据
.\Start-DSH.ps1            # 真实本机工作台，默认 4181
```

- 需要 Node.js 24.24.0；不要升级 DSH 锁文件或引入依赖除非任务明确要求。
- 格式化：TS/TSX 用 `npx.cmd prettier --write --single-quote --no-semi <files>`；CSS 用 `npx.cmd prettier --write --single-quote <files>`。
- `test-results/` 会被 Playwright 清理；需要保留的自测日志请放临时目录或 `.data/`（均不入库）。
- 在非交互工具里调用 `cmd.exe /c` 捕获退出码时注意 `%errorlevel%` 的延迟展开问题；直接看工具退出码或 Playwright/Vitest 汇总更可靠。

## 安全与边界（必须保持）

- 这是**仅本机可信环境**的单机工具：API 默认只监听回环；POST 需要本机会话、CSRF 和 `X-FPE-Action` 等既有保护，不要绕过或放宽。
- **绝不**把 API Key、`OPENCODE_GO_API_KEY`、`DEEPSEEK_API_KEY` 或本地 RAG 的 `.env` 内容写进日志、错误、文档、测试夹具、截图或 Git。设置接口只返回 `hasKey`。
- 模型供应商密钥保存在本机 SQLite，目前**未额外加密**；不要随意复制数据库或新增回显字段。
- 模型 endpoint：非回环地址必须 HTTPS；不要加入任意代理、跳过 TLS 或允许重定向到外部。已有“已有会话不会把历史发送到新的非回环地址”的保护，保留它。
- 运行时 `verify()` 校验 DSH 模板与文件哈希；不要改 `runtime/dsh` 或伪造校验值。
- MCP Vivado 侧栏终端默认只做只读 `mcp_ctl.py list`，不会自动执行 `session`/`call`、不自动启动 Vivado、不碰板卡；新代码不要悄悄改变这一点。Windows 子进程需要 `windowsHide: true`。
- 不要自动取消/抢占用户的 Vivado 作业、Docker 容器或 RAG 数据；RAG 服务的管理只应 `docker compose ... up -d` 与等待，不得 stop/kill 用户容器。
- 涉及资料外发、硬件访问、真实构建开关（DEV-07、HW-02）的边界按 `docs/design.md` 和既有代码注释，不要为了演示而放宽。

## 本地服务与测试注意

- 本地 AMD Qwen3 RAG（不在 Git 中）：`rag/qwen3-embedding-0.6b/`，配置在 `%LOCALAPPDATA%\amd-embedded-doc-search-<用户>\`，MCP 在 `http://127.0.0.1:8080/mcp/doc-search`。Docker CLI 可能在 `%LOCALAPPDATA%\Programs\DockerDesktop\resources\bin`，不在默认 PATH。`status/start` 服务在 `apps/server/src/ragService.ts`；待机状态需做 MCP `initialize` 握手才能报告就绪。
- 侧栏终端：`apps/server/src/terminal.ts` + `apps/web/src/TerminalPanel.tsx`。日常终端是每段脚本经 Base64 `-EncodedCommand` 执行的持久 PowerShell，不是完整 PTY；MCP Vivado 每次输入直接 `spawn(python, [mcp_ctl.py, ...args])`，不经过 shell。
- 单测不应访问公网。需要模型调用时用本机回环桩/注入；E2E 默认用 `channel: 'msedge'` 和临时数据目录。
- 回归时至少跑 `npm.cmd run check` 与受影响的 E2E；改了共享契约、路由或 Web 构建后跑完整 `npm.cmd run test:e2e` 与 `npm.cmd run build`。
- 若 RAG 服务正在运行，旧测试不要重新绑定 8080 端口；RAG UI 的确定性测试用 Playwright 路由覆盖，真实 RAG 另做手工/脚本验证。

## 代码与文档约定

- TypeScript 严格类型；优先复用 `packages/contracts` 的 schema 与现有错误处理（`WorkspaceError` / statusCode）。
- 前端不引入新的 UI 库；图标用 `lucide-react`，状态与样式保持深浅主题可读。终端、RAG、回归面板的 CSS 类名各自带前缀。
- 文章/界面用中文；代码标识、API 字段与文档文件名用 ASCII。
- 修改文档时同步 `README.md`、`docs/README.md` 与对应版本记录；本版为 `docs/v1.1.1.md`。发布包与 `release/` 仅是本地产物，不入库。
- 不要修改历史版本记录来掩盖旧结果；更正写在新的补记或当前版本记录中。
- 提交前检查 `git status`、`git diff --check`，确认没有把 `.data/`、`test-results/`、`rag/`、`release/`、数据库或截图临时产物误提交。展示截图属于例外：应放在 `docs/screenshots/` 并有意识提交。

## 当前版本要点（v1.1.1）

- 内置供应商是 **DeepSeek 官方**（`DeepSeek 官方`，默认 `deepseek-flash`，另有 `deepseek-v4-pro`），官方 endpoint 为 `https://api.deepseek.com/v1`。API Key 可在“设置 → 模型供应商”的内置卡片保存到本机数据库（存储字段 `builtinApiKey`，本机保存的优先）或由启动环境变量 `DEEPSEEK_API_KEY` 提供；用户也可添加自定义 OpenAI 兼容供应商。
- 启动不再要求输入 API Key；未配置密钥时仍可进入工作台，在设置中保存官方 Key 或配置自定义供应商。密钥绝不回显，设置接口只返回 `hasKey`。
- 对话卡片的模型选择与思考深度按会话保存；DeepSeek 官方思考档位为 `off`/`low`/`high`/`max`（默认 `high`），自定义供应商不强行发送思考字段。
- 终端样式随主题：浅色主题用主题浅蓝系，深色主题用近黑加深灰；保持终端等宽可读性。
- RAG 板块在“AMD 文档”页，回归页不重复显示；真实召回率等结果按实测记录，不预设 10/10。
- 本轮如用户要求推送，需同时更新 GitHub README 展示并确认仓库可见性；截图用真实工作台生成，不伪造数据。
