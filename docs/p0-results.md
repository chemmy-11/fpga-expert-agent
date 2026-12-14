# P0 · 验证结果

> 结论只有三种：`PASS` / `FAIL` / `BLOCKED`。每条都附证据。

## 环境基线（2026-12-13）

- DSH：`@deepseek-ai/dsh@0.3.0-rc.1`（npm `next` 标签；`latest` 仍是 0.2.2-rc.5）
- Node：便携版 `v24.24.0`（`D:\expert-agent\.tools\node-v24.24.0-win-x64`）
  - 系统 Node 是 `v24.18.0`，低于 0.3 的 `^24.22.3 || >=26.13.1`，不能直接用
- 隔离 `DSH_HOME`：`D:\expert-agent\.p0\dsh-home`
- profile：`fpe-chat`（`--from-default-profile sdk-preset`）
  - bundles：`dsh-base` → `dsh-sdk-app` → `dsh-sdk-preset`
- 模型：本地 mock（OpenAI 兼容 SSE，`127.0.0.1:18080`），无真实 key
- 测试脚本：`.p0/mock-llm.mjs`、`.p0/p0-client.mjs`

---

## P0-1 · 两套 profile 能生成并启动

**结论：PASS（chat + build 两侧）**

- `npm i @deepseek-ai/dsh@0.3.0-rc.1` 成功，664 个包；`dsh --version` 输出 `0.3.0-rc.1`。
- `dsh --profile fpe-chat --from-default-profile sdk-preset --dump-config` 退出码 0，生成 profile 目录（`cordis.yml` / `cordis.patch.yml` / `package.json` / `pnpm-workspace.yaml`）。
- `package.json` 的 `dsh.profile.bundles` = `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-sdk-app`、`@deepseek-ai/dsh-sdk-preset`，符合预期。
- 直接启动且 stdin 为 EOF 时进程以 0 退出（stdio server 正常行为）；接上客户端后保持运行。

**证据**：`.p0/dsh-home/profiles/fpe-chat/` 四个文件；`dsh --version` 输出；`--dump-config` 首行 `# == @deepseek-ai/dsh-base, patched by @deepseek-ai/dsh-sdk-app, @deepseek-ai/dsh-sdk-preset`。

**遗留**：`fpe-build` 已按同一方式创建并跑通一轮（`--profile fpe-build`，mock 对话正常）；自定义预设（`fpe-chat` / `fpe-build`）尚未声明，当前两边都用 shipped `standard` 预设，工具清单相同。

---

## P0-2 · 握手、提问、流式

**结论：PASS，但有一个影响 UI 的发现**

- `initialize { cwd, provider:'mock', model:'mock-model', approvalRequests:true, capabilities:{userQuestions:true} }` 返回
  `{"serverInfo":{"name":"deepseek-harness-sdk-runtime","version":"0.0.1"}}`。
- `session/query` 返回 `{kind:'prompt', messageId}`。
- 一轮对话的事件序列：
  `permission/preset` → `sandbox/mode` → `approval/policy` → `turn/start` → `step/start` →
  `system/message` → `user/message`×4 → `request/header` → `request/context` → `session/title` →
  `assistant/message` → `step/end` → `turn/end` → `session.status(idle)`。
- **发现：SDK 不推 token 增量**，只有结算后的 `assistant/message`（内含完整 message 与 stream 记录）。
  含义：UI 不能做逐字打字机效果；v1 用“运行中指示 + 结算后整段渲染”，或后续自研 host 插件转发 `llm/stream`。
- **发现：sessionId 不能跨进程复用**。同一 id 在第二个进程里 `session/query` 返回
  `{"code":-32603,"message":"session \"...\" already exists"}`；要么每次新 id，要么先 `session/resume`。

**证据**：`.p0/p0-client.mjs` 输出的事件计数 `{"permission/preset":1,...,"assistant/message":1,"turn/end":1}`。

---

## P0-3 · 工具调用与审批

**结论：PASS**

- 工具链路：mock 返回 `read` 工具调用 → `tool/call` → `tool/result` → 第二个 `step/start` → 第二次 `assistant/message`。
- 审批链路（`write` 越界触发）：
  1. 第一次写 `D:\FPGA\_p0_approval.txt` → `FS_SANDBOX_DENIED`，错误里带升级提示。
  2. mock 带 `sandbox_permissions:'danger-full-access'` + `justification` 重试。
  3. 事件 `approval/asked`；服务端请求 `approval/request { sessionId, toolName:'write', callId, reason }`。
  4. 客户端回 `allowed-once` → `approval/decided` → `tool/result` 成功，文件创建。
- 帧形状：`approval/request` 的参数就是 `{sessionId, toolName, callId, reason}`；结果只接受 `allowed-once|rejected|cancelled`。
- 注意：第一次测试脚本没有收敛（mock 每次返回升级调用），导致约 5000 次重试；加“只升级一次”护栏后 3 次请求收敛。**这是测试脚本的问题，不是 DSH 的问题**，但说明客户端要自己限制重试轮数。

**证据**：`TARGET_EXISTS=True`；事件计数含 `approval/asked:1`、`approval/decided:1`、`tool/result:2`；mock 请求 3 条。

---

## P0-4 · 沙箱根与工作目录

**结论：PASS**

- `initialize.cwd = D:\expert-agent`，权限 `workspace-write`。
- 写 `D:\expert-agent\.p0\sandbox-in.txt` → 成功，文件存在。
- 写 `D:\FPGA\_p0_should_fail.txt` → 失败，错误：
  `Error: [sandbox: file access denied under workspace-write mode]`，错误码 `FS_SANDBOX_DENIED`，文件未创建。
- 类型定义确认：`SessionWorkingDirectorySetParams` 的注释写明 “the workspace-write boundary follows it”，
  即**沙箱边界跟随会话工作目录**，不是进程 cwd。

**证据**：两次 `tool/result` 的 error/text；两个目标路径的 `Test-Path` 结果（true / false）。

---

## P0-5 · 计划审批通道

**结论：PASS（通道已确认：`user-question/ask`，不是 `approval/request`）**

- `/plan` 命令通过 `session/query` 发送，返回 `kind:'command'`，文本 “Plan mode on. Use /plan off to leave.”，并发出 `plan/mode` 事件。
- 进入计划模式后，mock 返回 `exit_plan_mode { plan: '# P0 Plan…' }`。
- 服务端随即发出 **`user-question/ask`**，问题形状：
  ```json
  {
    "id": "plan-review",
    "header": "Plan review",
    "question": "Approve this plan and leave plan mode?",
    "detail": "# P0 Plan…",
    "options": [
      { "label": "Approve", "description": "…" },
      { "label": "Keep planning", "description": "…" }
    ],
    "intent": { "kind": "plan-review", "approve": "Approve", "callId": "call_mock_plan" }
  }
  ```
- 客户端回 `{ answers: [{ id: 'plan-review', selected: ['Approve'] }] }`，工具结果
  “Plan approved — plan mode exited…”，并发出两条 `plan/mode` 事件。
- `exit_plan_mode` 的参数只有 `plan`，且必须是以 `# ` 开头的 Markdown。
- 含义：前端要做专门的“计划审阅卡”（渲染 `detail`、两个按钮、可填反馈），并必须在 `initialize` 里声明
  `capabilities.userQuestions: true`；不能只做审批弹窗。

---

## P0-6 · 会话恢复

**结论：PASS**

- 第一个进程用 `p0-resume-1` 建会话、问一句 → 正常结束。
- 第二个进程 `session/resume { sessionId:'p0-resume-1' }` 返回 `{}`。
- resume 后再问一句：mock 收到的请求 `msgs=7`（首轮是 5），说明历史被带上了；`lastUser` 是第二句。
- resume 那一轮没有重发 `permission/preset`、`sandbox/mode`、`approval/policy` 事件（这些是创建时的一次性事实）。
- 复用 sessionId 但**不 resume** 会报 `session "..." already exists`，已在 P0-2 记录。

**证据**：两次 client 输出；mock 请求行 `msgs=5` → `msgs=7`。

---

## P0-7 · 模型与供应商切换

**结论：PASS（两个 provider 各自可用；路由是进程级）**

- 同一份 profile patch 配两个 `llm-pi-ai` provider：`mock`（18080）与 `mock2`（18081）。
- 两个独立进程分别 `initialize { provider:'mock', model:'mock-model' }` 与 `{ provider:'mock2', model:'mock-model-2' }`，
  各自完成一轮对话；mock B 的请求日志里 `model=mock-model-2`，说明命中了第二个 route。
- 凭据按 provider 的 `apiKeyEnv` 解析：只设 `MOCK_API_KEY` 时 `mock2` 那一轮空转（无请求、无 assistant 消息）；
  补上 `MOCK2_API_KEY` 后正常。
- 限制：SDK 的 `initialize` 是**进程级**路由，没有按会话切换模型的入口；Chat/Build 本来就是两个进程，
  所以“按模式给默认模型”成立；“会话内切模型”需要重启进程或等后续模型选择接口。

**证据**：`mock-a.jsonl` 的 `model=mock-model`、`mock-b.jsonl` 的 `model=mock-model-2`；两次 `assistant/message` 都有文本。

---

## P0-8 · expert-task 挂载

**结论：PASS**

- 写了一个最小 stdio MCP（`.p0/expert-task.mjs`），实现 `initialize`、`tools/list`、`tools/call`，暴露 `task_get`。
- 通过 `@deepseek-ai/dsh-mcp-client` 挂进 `fpe-chat`（`serverName: expert_task`，`failOnStartupError: false`，`reconnect`）。
- mock 让模型调用 `mcp__expert_task__task_get`，事件链：
  `tool/call mcp__expert_task__task_get {}` → `tool/result` 返回
  `{"ok":true,"task":{"id":"T-P0","title":"P0 task","status":"running"}}`。
- 说明：工具名前缀是 `mcp__<serverName>__<toolName>`；MCP 启动在 SDK 的 5s 等待窗口内完成；`failOnStartupError: false` 时启动失败不会拖垮 profile。

**证据**：`.p0/expert-task.mjs`；client 输出的 `tool/call` / `tool/result`；事件计数 `tool/call:1, tool/result:1`。

---

## P0-9 · vivado MCP 与全局锁

**结论：MCP 挂载 PASS；全局锁 PARTIAL（尚未实现）**

- 运行时：`D:/vivado-mcp/venv/Scripts/python.exe`（Python 3.14.10）、`site`、`vivado_mcp` 均在位；当前无 Vivado 进程。
- 直接探测：MCP `initialize` 返回 `vivado-mcp`，`tools/list` 32 个工具；`parse_xpr {file_path:'D:/FPGA/prj/project_13/vivado/prj13.xpr'}` 返回
  Part `xcku060-ffva1156-2-i`、顶层 `aurora_mem_bridge`、48 个源文件。
- 挂载验证：`mcp-vivado` 按 dsh-vivado 的 6 个机器相关配置写进 `fpe-build`，经 SDK 调用
  `mcp__vivado__parse_xpr` 返回同样结果；`tool/result error=none`，未启动 Vivado 进程（离线工具）。
- 全局锁：本项没有实现。离线工具不启动 Vivado，因此本轮不存在争抢；真正的机器级锁放在我们的门禁层（P2），
  需要另外实现“锁文件 + 进程检测 + 排队”，再用一个占位 `vivado.exe` 做负向测试。

**证据**：`mcp-probe.mjs list`（32 工具）、`mcp-probe.mjs call parse_xpr` 输出、client 的 `tool/result`。
