# orca:如何感知与管理 Claude Code、Codex 等 CLI agent

> **这是研究笔记,不是契约。** 和 [dsh-context/](dsh-context/README.md)、
> [dsh-isolation.md](dsh-isolation.md) 同一性质:读的是上游只读仓库
> `/data/home/ws-plugin/orca`(stablyai/orca,Electron 单仓浅克隆),给「外部程序怎么把自己的
> 状态上报给宿主、宿主怎么把指令下发回去」找现成答案。它不描述 `dsh-gantt` 本身,也不构成
> 兼容性承诺。
>
> 写成于 2026-12-14,读的是 orca `3b1d8edb`(2026-12-13)。orca 迭代很快,**行号会漂移,事实以
> 源码为准**;每条结论后面标了出处,方便以后重验。仓库内有一份作者自己维护的权威说明
> `src/main/agent-hooks/README.md`,与本文冲突时以它为准。

---

## 〇、一句话结论

**orca 不解析 CLI 的 stdout。** 它用三条通道叠起来:

1. **托管 hooks(主力)** —— 把 hook 脚本写进各 CLI 自己的配置文件,脚本从 stdin 读 JSON、带上
   pane 元数据,`curl POST` 到 Electron main 进程里的一个 loopback HTTP server。
2. **OSC 7501 程序状态协议(兜底)** —— agent 自己把状态写成终端转义序列,orca 从 PTY 输出流里
   扫,还会主动应答协议的 `?` 探测。
3. **结构化协议(Chat UI)** —— Claude 走 `@anthropic-ai/claude-agent-sdk`(stream-json over
   stdio),Codex 走 `app-server`(JSON-RPC),其余走 ACP 及各自方言。

「返回结果」也不是从命令行回显里抠出来的:同步返回值**只有 Claude 的 PreToolUse 一家真的读**,
对话内容来自 hook 载荷自带的字段,或由 hook 指路去读 agent 自己写的 transcript JSONL。

---

## 一、三条通道与优先级

| 通道 | 手段 | 拿得到什么 | 触发条件 |
|---|---|---|---|
| **托管 hooks** | 写进 Claude `settings.json` / Codex `hooks.json` / 各 agent 自己的配置,脚本 POST 到本机 hook server | 状态、prompt、工具名+入参、回复、provider session id、模型、subagent | 默认 |
| **OSC 7501** | agent 往终端流里写转义序列;orca 解析 PTY 输出 | 状态、阻塞类型(`permission`/`question`/`auth`)、一行自由文本、子任务 | hooks 缺失或静默时 |
| **结构化协议** | SDK / app-server / ACP | 全量流式事件:文本 delta、思考、工具调用、todo/plan、子 agent | 选了 Chat 模式 |

出处:`src/main/agent-hooks/README.md`(优先级的文字规则)、
`src/main/agent-hooks/server/program-status/hook-precedence.ts`(实现)。

### 1.1 优先级是显式的,而且有时效

**hooks 赢,OSC 7501 补空位。** 补空位的四种场景(`README.md` 原文):

- hooks 被关掉了;
- hooks 没装(全新的 SSH 机器、用户手敲启动的 agent);
- 这个程序压根没有集成;
- **hooks 在某个状态上静默超过 2 分钟**,而程序其实早就离开了那个状态。

最后一条的常量在 `hook-precedence.ts`:

```ts
// Long tool calls can be hook-silent; allow sustained disagreement before yielding to OSC 7501.
export const HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS = 2 * 60 * 1000
```

下一个 hook 事件会把 pane 的归属抢回来。

### 1.2 还有一个「附加面(facet)」概念

状态归 hook 管,但 OSC 7501 报的进度、一行人话、阻塞类型不会丢弃,而是作为 facet 挂在同一行上,
**不参与状态判定**(`server/program-status/facet-store.ts`,`src/shared/program-status/facet.ts`)。
UI 展示由单一 resolver `src/shared/program-status/presentation.ts` 决定。这样结构化数据和实时人话
可以共存,不会互相打架。

---

## 二、hooks 通道的实现

### 2.1 装在哪:用户真实配置,不是每次启动塞 `--settings`

| agent | 落点 | 出处 |
|---|---|---|
| Claude(及 OpenClaude/Qoder/Qwen Code/CodeBuddy) | `~/.claude/settings.json`,或 `$CLAUDE_CONFIG_DIR`、账号 profile 目录 | `src/main/claude/hooks/hook-settings.ts`(`getConfigPath`)、`hook-default-config-dir.ts` |
| Codex | `~/.codex/hooks.json` + `config.toml` 里的 hook trust hash | `src/main/codex/hooks/definitions/codex-hook-definition.ts`(`getConfigPath`) |
| OpenCode | plugin(非 hook) | `src/main/opencode2/`、`src/shared/agent-hook-listener/providers/opencode-family/` |
| Amp / Hermes | provider 原生 plugin / extension | `src/main/amp/`、`src/main/hermes/hermes-managed-plugin-source.ts` |

Claude 那一份脚本形状被五个兼容 CLI 复用,抽象在 `ClaudeCompatibleHookSettings`
(`hook-settings.ts`),一个类型吃 `.claude` / `.openclaude` / `.qoder` / `.qoder-cn` / `.qwen` /
`.codebuddy`。

安装器注册表:`src/main/agent-hooks/installation/managed-agent-hook-registry.ts`
(`MANAGED_AGENT_HOOK_INSTALLERS` / `..._SCRIPT_REFRESHERS` / `..._REMOVERS`,共 23 个 agent)。

### 2.2 装哪些事件

Claude(`src/main/claude/hooks/claude-managed-hook-events.ts` 的 `CLAUDE_EVENTS`):

`SessionStart` `UserPromptSubmit` `PreToolUse` `PostToolUse` `PostToolUseFailure`
`PermissionRequest` `SubagentStart` `SubagentStop` `TeammateIdle` `Stop` `StopFailure`
`PostCompact` `SessionEnd`

Codex(`codex-hook-definition.ts` 的 `CODEX_EVENTS`):

`SessionStart` `UserPromptSubmit` `PreToolUse` `PermissionRequest` `PostToolUse`
`SubagentStart` `SubagentStop` `Stop` `Interrupt`

每条的注释都写了为什么需要它,比如 Claude 的 `PostCompact`:
`PreCompact` 可能在 abort 时触发,当成 working 会把 pane 卡死,所以只认 `PostCompact`。

### 2.3 脚本形态:一份手写的 POSIX sh(Windows 是 `.cmd`)

出处:`src/main/agent-hooks/installation/scripts/hook-post-command.ts`、
`hook-stdin-contract.ts`、`src/main/claude/hooks/hook-script.ts`。

四个步骤:

1. **guard** —— `ORCA_PANE_KEY` 为空就退出,不在 orca 的 pane 里就当没这回事。
2. **打包元数据** —— `paneKey` / `tabId` / `launchToken` / `worktreeId` / `env` / `version`
   拼成 base64 放进请求头 `X-Orca-Agent-Hook-Meta`。而且**按 pane 缓存在磁盘上**,参数没变
   就复用(`hook-metadata/` 目录下的 `pane-<key>` + `.curl`),既省 fork,也避免 launch token
   出现在 argv 里被 `ps` 看到。
3. **POST** —— 从 stdin 读 JSON,`curl -sS -X POST http://127.0.0.1:$ORCA_AGENT_HOOK_PORT/hook/<source>`,
   `--connect-timeout 0.5 --max-time 1.5`,`--noproxy 127.0.0.1`。
4. **失败落 spool** —— 写盘,`AGENT_HOOK_SPOOL_MAX_FILES = 1024`、
   `AGENT_HOOK_SPOOL_MAX_AGE_MS = 7 天`,server 起来后 drain
   (`src/shared/agent-hook-listener/transport/agent-hook-spool.ts`)。

工程细节占了这层不小比例:为了零运行时依赖、冷启动够快(不 spawn PowerShell / python),全部手写
shell;为了各 CLI 的怪癖做兼容,比如 **Grok 不关 stdin**,于是内嵌一段增量 JSON 解码器
(首字节 5s、空闲 1.5s,卡在 Grok 的 10s hook 预算内);Antigravity 的 `agy` 那边则是把 stdin 总
时长封在 3s,好让「stdin + 1.5s curl」留在它同样 10s 的预算里。

### 2.4 抗重启、抗丢事件

- **`endpoint.env` 落盘**(`{userData}/agent-hooks/endpoint.env`),脚本每次被调用都重新 source
  一遍。所以 orca 重启后,之前活着的 PTY 依然能找到新端口 —— 否则就是一堆写死端口的僵尸 hook。
- 脚本里**枚举多个候选 userData 路径**(`orca-dev` / 正式版 / `XDG_CONFIG_HOME` / Windows AppData)
  找 `endpoint.env`,所以同一份脚本在 dev 和打包版之间通用
  (见 `src/main/command-code/command-code-managed-script.ts` 里的路径枚举)。
- 上面说的 spool 保证 server 没起或崩了期间的事件不丢。

### 2.5 幂等与信任

- hook 条目按 command 形状匹配合并进用户配置,用户自己写的 hooks 原样保留
  (`installation/commands/managed-hook-command-matching.ts`)。
- **Codex 会对 hook 做 hash 让用户点批准**,所以 orca 只在真有变化时才写 `~/.codex`
  (`codex/hooks/installation/hook-service.ts`、`codex/trust/`),否则每次启动都弹一次批准。
- 运行时开关:`orca agent hooks status|on|off`;关掉会主动移除已装的 hook。

---

## 三、「返回结果」的四个来源

这是最容易误解的地方。orca 的回复/结果有四条来路,各不相同。

### 3.1 同步返回值:只有 Claude 的 PreToolUse 真的吃

唯一「真正的命令行返回」。出处 `src/main/agent-hooks/README.md` 的
「Plugin tool hooks」一节,实现 `src/main/claude/hooks/claude-hook-decision-script.ts`:

- 脚本发请求时带 `X-Orca-Hook-Decision: claude-pre-tool-use-v1`
  (`CLAUDE_PRE_TOOL_USE_DECISION`,`src/main/agent-hooks/tool-events/agent-tool-plugin-hooks.ts`);
- 最多等 **8 秒**(`CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS = 8`),orca 保证 6 秒内答;
- 把 orca 的 `hookSpecificOutput` 打到 stdout(`deny`,或不带审批的 `updatedInput`),没意见就打 `{}`;
- **超时 / 出错 / orca 没开 → 打 `{}`**,即 fail-open,调用照常进行,就像 orca 不存在。

其余所有 agent 的脚本**丢弃回复**,所以对它们插件 hook 只能观察不能拦。Windows 的 `.cmd` 也不
阻塞(先打 `{}` 再继续)。SSH/WSL 的 agent POST 到 host 上的 relay,relay 只转发状态 ——
远端**不做同步裁决**,这是明确的取舍而不是遗漏。

### 3.2 事件载荷里自带的内容

- Claude / Codex 的 `Stop` 事件带 `last_assistant_message` → 直接当回复预览和通知文案
  (`src/shared/agent-hook-listener/providers/claude/claude-tool-fields.ts`)。
- 没有就回退读载荷里的 `transcript_path`,**反向分块扫描**最后一个 assistant 条目,最多回扫
  4MB(`src/shared/agent-hook-listener/transcript-reader.ts`)。
- `PostToolUse` 的 `tool_response` 当工具输出;`PostToolUseFailure` 当错误文本。

### 3.3 全量对话:读 provider 自己的 transcript

终端会话和终端版 Chat UI 读 agent 自己写的 JSONL:Claude 的 `~/.claude/projects/*.jsonl`、
Codex 的 `<CODEX_HOME>/sessions/**/rollout-*.jsonl`(归档在 `archived_sessions/`)。做法是
**反向读 + 字节预算 + 从已存 leaf 续读**,崩溃后能对齐
(`src/main/claude/transcripts/claude-transcript-tail.ts`,
`claude-transcript-catch-up.ts`,`claude-transcript-import-*`)。

### 3.4 结构化 Chat:流式事件本身就是全量

`src/main/claude/claude-stream-json-connection.ts`(SDK)、`src/main/codex/app-server/`
(JSON-RPC)、`src/main/acp/`(各 agent 的 ACP 方言)。transcript 在这里只用来在「orca 崩了 /
消息状态不明」时核对:能证明到达就结算,证明没到就给 Retry,判断不了就标未确认而不是冒重复
发送的险。

---

## 四、状态模型与上行链路

四个状态(`src/shared/agent-status/contracts/agent-status-types.ts`):

```ts
export const AGENT_STATUS_STATES = ['working', 'blocked', 'waiting', 'done'] as const
```

链路:hook 脚本 → loopback HTTP(main 进程 `http.createServer`,
`src/main/agent-hooks/server/server-lifecycle.ts`)→ 按 `source` 路由到各 provider 的归一化器
(`src/shared/agent-hook-listener/providers/<agent>/`)→ 合流成状态行(`server-status-*.ts`)
→ 落盘(`server-persistence.ts`)→ 通过 IPC 推给 renderer(`src/main/ipc/agent-hooks/`)。

agent 身份不是猜的:PTY 启动时注入 `ORCA_PANE_KEY` 等环境变量
(`src/main/providers/local-pty/local-pty-launch-context.ts`),hook 载荷再带 provider session id,
identity 侧用进程表交叉验证(`src/main/agent-hooks/identity/`)。

---

## 五、下行管理

感知是上行,管理是下行,靠 pane 里那个 `orca` CLI:

- pane 里的 agent 可以反向调 `orca`,走本机 WebSocket 连运行中的 runtime
  (`src/cli/runtime/connection/websocket-transport.ts`,远端走 pairing):建 worktree、
  `agent launch` / `agent send`、`orchestration run/task/dispatch/worker-start`、
  worktree checkpoint。
- 于是闭环是:**hook 上行报状态,CLI 下行下指令**,两边都不依赖解析屏幕。
- Chat UI 模式下启动也统一:`worker-start` 与手动开 tab 走同一套(Chat 或终端由 agent 与 host
  能力决定)。

---

## 六、设计取舍

**值得抄的:**

1. **坚决不解析 stdout。** TUI 输出是给人看的,天天变。它用的是官方扩展点(hooks)+ 官方 RPC
   (SDK / app-server / ACP)。stdout 只留两个用途:OSC 7501(本身就是给机器读的协议)和窗口标题
   字形,后者还专门记了坑 —— Claude 一旦被应答就不再刷 `⠂`/`✳` 字形,所以标题追踪器要退化到读
   程序活动;而且远端只在 host 声明 `terminal.program-status.v1` 时才应答,否则会改变用户屏幕上
   看到的东西。
2. **降级链显式且有时效。** 结构化 > hooks > OSC 7501 > 标题/进程猜测,每层什么时候让位写死
   (「静默 2 分钟」),不是「哪个先到用哪个」。
3. **抗重启做在传输层**,不在业务层:endpoint 重读 + spool + 元数据缓存三件套,让「关掉再开」
   和「挂了十分钟」都不留死状态。
4. **同步裁决只给一家。** 宁可让 Codex 只能观察,也不假装能拦 —— 因为 Codex 对 hook 返回值的
   语义没确认过。诚实标注能力边界比假装全支持便宜。

**代价(别照抄的部分):**

- 手写 shell 的兼容层很重:每个 CLI 一个 guard、一套怪癖(不关 stdin、`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`
  抹掉环境变量要恢复、Windows 用 `.cmd` + base64 绕命令行长度),维护成本是真金白银。
- 全局改用户配置(`~/.claude/settings.json`)而不是按会话注入,所以必须做幂等合并、信任 hash、
  主动卸载;这份复杂度是自己选来的。
- 23 个 agent × 9~13 个事件 = 一张永远在漂移的矩阵,`README.md` 里有「如何保持这张表最新」一节,
  说明作者自己也知道这是负担。

---

## 七、对 `dsh-gantt` 的直接启发

只列真能用的,不列空话:

- **`endpoint.env` + 每次重读**这套,和我们的 MCP worker 契约是同类问题(外部客户端不知道服务
  器现在在哪)。`dsh-gantt` 的 MCP URL 是硬编码进 worker 模板的(`sync-workers.sh` 推送副本),
  换端口/换 host 就得重推。orca 的「发现文件 + 多候选路径枚举」是更省事的解法。
- **spool(失败落盘 + 起服务后 drain)**:我们的 `task_events` 现在是「客户端在才写」,客户端
  离线期间的动作直接丢。orca 证明这层可以下推到传输层。
- **幂等写 + 信任 hash**:Codex 会因为 hook 变化重新要批准,所以它只在变更时写。我们推送
  `~/.claude/skills/gantt-worker/SKILL.md` 和 `~/.codex/AGENTS.md` 段也是同一类问题,值得参考
  「只在 sha 变化时写」。
- **一个类型吃多个兼容 CLI**(`ClaudeCompatibleHookSettings`):如果我们以后要支持 OpenClaude /
  Qoder 这类兼容 CLI,这套抽象可以直接借用。
- **反例**:别学它手写 shell 的规模。我们的上报链路在 Node / MCP 侧,不需要为冷启动去手写 POSIX 脚本。

---

## 八、文件地图与重验

按这个顺序读,一小时能重建全部认知:

| 步骤 | 文件 |
|---|---|
| 1 | `orca/src/main/agent-hooks/README.md`(作者维护的权威说明,含 OSC 7501 支持矩阵) |
| 2 | `orca/docs/site/content/docs/agents/hooks-memory.mdx`、`native-chat.mdx`(对外承诺) |
| 3 | `orca/src/main/agent-hooks/installation/scripts/hook-post-command.ts`(脚本怎么生成) |
| 4 | `orca/src/main/agent-hooks/installation/managed-agent-hook-registry.ts`(装了哪些) |
| 5 | `orca/src/shared/agent-hook-listener/providers/claude/`(载荷怎么归一化) |
| 6 | `orca/src/main/agent-hooks/server/server-status-application.ts`(怎么变成状态行) |
| 7 | `orca/src/main/claude/claude-stream-json-connection.ts`、`orca/src/main/codex/app-server/`(结构化那条线) |
| 8 | `orca/src/shared/program-status/`(OSC 7501 解析与应答) |

重验方法(与 `docs/runbooks/dsh-upgrade.md` 同样的思路):

1. 在工作区根目录跑 `git -C orca log -1 --format=%H`,记下读的是哪个 commit(写进下次更新的记录里)。
2. 先看 `src/main/agent-hooks/README.md` 的「Keeping this table current」有没有变。
3. 事实性断言优先找**常量**,别再找行号:`AGENT_HOOK_SPOOL_MAX_FILES`、
   `HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS`、`CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS`、
   `AGENT_STATUS_STATES`。
4. OSC 7501 支持矩阵会随各 CLI 发版漂移,引用时带上「截至 2026-12-14」之类的日期。
