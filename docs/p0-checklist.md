# P0 · 技术验证清单

**目的**：在写业务代码之前，把 DSH SDK 集成的不确定性清掉。
**规则**：每一项都写「结论 + 证据」，不写“试过了”。结论只有三种：`PASS` / `FAIL` / `BLOCKED`。

---

## 0. 环境基线

先记录，后面复用：

- [ ] DSH 版本：`$env:DSH_INSTALL_DIR` 下 `package.json` 的 `version`
- [ ] DSH profile 目录：`$env:DSH_PROFILE_DIR`
- [ ] Node 版本
- [ ] `vivado-mcp` 路径与 Python
- [ ] 本机是否已有 `fpe-chat` / `fpe-build` profile

```powershell
Get-Content "$env:DSH_INSTALL_DIR\package.json" | ConvertFrom-Json | Select-Object name,version
node --version
Get-ChildItem "$env:USERPROFILE\.dsh\profiles"
```

---

## P0-1 · 两套 profile 能生成并启动

**目的**：确认 `dsh-sdk-preset` 基座 + 两个自建预设 + 两个进程的形态成立。

**步骤**

1. 用 CLI 安装 `@deepseek-ai/dsh@0.3.0-rc.1`（不装 Desktop），确认 `dsh --version` 与 Node 满足 engines。
2. 以 `dsh-sdk-preset` 为基座创建 `fpe-chat`、`fpe-build`（参数以 `dsh --help` 为准）。
3. 两份 profile 各写最小 `cordis.patch.yml`：一个自建预设（persona + 2 个工具）+ 默认模型 + 一个 `expert-task` stdio MCP。
4. 分别启动，确认进程驻留、stdout 只出 JSON-RPC；确认两个预设的工具清单不同。
5. 建会话，确认会话记录了预设；重启后 resume，确认仍挂原预设。

**判据**

- [ ] 两个进程都能启动，没有 stdout 污染
- [ ] 各自 `initialize` 返回 `deepseek-harness-sdk-runtime`
- [ ] 两个进程的默认预设不同，工具清单不同
- [ ] 会话记录了预设 id；resume 后仍是同一个
- [ ] 关掉一个不影响另一个

**证据**：启动命令、首帧 JSON、`--dump-config` 的预设片段、工具清单 diff、进程 PID。

---

## P0-2 · 握手、提问、流式

**目的**：确认最小的会话闭环。

**步骤**

1. 对 `fpe-chat` 发 `initialize { provider, model }`。
2. `session/query` 发一句“列出当前工作目录”。
3. 收 `session.event` 与 `session.status`，直到 idle。

**判据**

- [ ] `initialize` 在 5s 内返回
- [ ] 能收到文本增量与工具调用事件
- [ ] 事件能按 `sessionId` 正确分流（同时开两个会话验证）
- [ ] idle 状态能正确到达

**证据**：事件序列（截断到关键帧）、时序、两个会话的 event 交叉验证。

---

## P0-3 · 工具调用与审批

**目的**：确认工具调用链与审批回传。

**步骤**

1. 让 Agent 读一个文件（`read`），确认工具事件与结果。
2. 让 Agent 执行一条需要审批的命令（把 approval 预设设为 `ask` 临时验证）。
3. 前端模拟 `approval/request` → 回 `allowed-once`；再试 `rejected`。

**判据**

- [ ] 工具调用与结果在事件流里可识别（tool name、args 摘要、状态）
- [ ] 审批请求能到达客户端并阻塞
- [ ] `allowed-once` 放行一次；`rejected` 正确拒绝
- [ ] 审批超时/断连时 fail-closed

**证据**：审批帧原文、两次结果 diff。

---

## P0-4 · 沙箱根与工作目录

**目的**：确认 Chat 只能写知识库、能读 FPGA 工程。

**步骤**

1. Chat 会话设工作目录 `D:\expert-agent`，权限 `chat`（workspace-write）。
2. 让 Agent 写 `D:\expert-agent\kb\_p0\a.txt` → 期望成功。
3. 让 Agent 写 `D:\FPGA\_p0\a.txt` → 期望被拒。
4. 让 Agent 读 `D:\FPGA\AGENTS.md` → 期望成功。
5. Build 会话重复第 3 步 → 期望成功。

**判据**

- [ ] 工作区写成功
- [ ] 越界写被拒，错误信息可读
- [ ] 跨区读成功
- [ ] Build 不受限
- [ ] **结论明确**：沙箱根 = 工作目录，还是 profile 配置的 workspace root

**证据**：四次调用的结果、错误原文。

---

## P0-5 · 计划审批通道

**目的**：确认 `exit_plan_mode` 在 SDK 下怎么回传。这是 Build 交互的关键未知项。

**步骤**

1. 在 `fpe-build` 挂 `dsh-plan-mode`。
2. 发 `/plan`，让 Agent 进入计划模式并提交一个计划。
3. 观察：是 `approval/request`、`user-question/ask`，还是别的通知。
4. 模拟通过/拒绝，确认 Agent 行为。

**判据**

- [ ] 计划内容能到客户端并被渲染
- [ ] 审批/拒绝都能回传
- [ ] 拒绝后 Agent 不会继续执行
- [ ] 记录通道类型（决定 UI 用哪个组件）

**证据**：完整帧、状态变化。

---

## P0-6 · 会话恢复

**目的**：确认进程重启后能接着聊。

**步骤**

1. 开一个会话，聊两轮。
2. 杀掉 DSH 进程，重启。
3. `session/resume { sessionId }`。
4. 问“上一轮我们说了什么”。

**判据**

- [ ] resume 返回成功
- [ ] 历史可被模型看到
- [ ] 中断的最后一轮能修复或明确标记
- [ ] 未 resume 的会话不会自动复活

**证据**：resume 前后的事件、模型回答。

---

## P0-7 · 模型与供应商切换

**目的**：确认多供应商在 SDK 路径下可用。

**步骤**

1. 配置两个 provider（例如一个 OpenAI 兼容、一个 Anthropic 兼容）。
2. 同一会话先 A 后 B，再切回 A。
3. 观察工具调用与推理字段是否正常。

**判据**

- [ ] 两个 provider 都能完成一轮带工具调用的对话
- [ ] 切换后不串会话、不丢历史
- [ ] 能力差异（图片/推理档位）按配置生效
- [ ] 错误 key 时错误码可识别

**证据**：两次请求的模型名、事件流、错误样本。

---

## P0-8 · expert-task 挂载

**目的**：确认自研 MCP 能被 DSH 正常调用。

**步骤**

1. 写一个最小 `expert-task`（`task_get` 返回固定 JSON）。
2. 挂到 `fpe-build` 的 `cordis.patch.yml`。
3. 让 Agent 调 `task_get`。

**判据**

- [ ] `tools/list` 能看到工具
- [ ] 调用返回结构化 JSON
- [ ] 工具名不带意外前缀冲突
- [ ] 进程退出后能重连

**证据**：工具列表、调用结果、重连日志。

---

## P0-9 · vivado MCP 与全局锁

**目的**：确认现有 vivado-mcp 在两进程模型下不冲突。

**步骤**

1. `fpe-build` 挂 `mcp-vivado`（沿用 dsh-vivado 的 6 个机器相关配置）。
2. 调一个离线工具 `parse_xpr`。
3. 同时起一个占位 Vivado 进程，验证锁检测。
4. 关掉 DSH 的 chat 进程，确认 build 的 MCP 不受影响。

**判据**

- [ ] `parse_xpr` 返回工程信息
- [ ] 工具调用超时配置生效（≥30 min）
- [ ] 锁能检测到外部 Vivado 进程
- [ ] 两个 DSH 进程不重复拉起 Vivado MCP

**证据**：工具结果、锁检测输出、进程树。

---

## 记录模板

每项按这个格式写进 `docs/p0-results.md`：

```markdown
### P0-2 · 握手、提问、流式

- 结论：PASS
- 命令/配置：
- 关键证据：
  - initialize 返回：
  - 事件序列：
- 异常与解释：
- 对设计的修正：
```
