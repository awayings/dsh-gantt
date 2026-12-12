# dsh-gantt AI Agent 任务委派与通讯架构设计

> 调研 + 设计稿（2026-12-11）。回答这几件事：任务怎么派给注册的 AI agent、结果怎么回、卡住怎么办；
> 通讯方式在同步 RPC 与异步消息、单向与双向之间怎么选；
> 协议层（说什么格式）与通信层（消息怎么走）两层各有备选项、当下选了哪个、什么条件会改判（§3）。证据全部来自本地可查的五个在跑系统与一份手册。

---

## 1. 现状与缺口

dsh-gantt 已有的面（证据：`dsh-gantt/docs/mcp.md`、`docs/api.md` §External agents）：

- **注册表**：`register_agent` / `list_agents`（MCP + HTTP 双面），`agents` 表以 `name` 为 upsert 键；
  注册契约 = `endpoint`（方案字符串，如 `ssh://jason@192.168.1.5`）+ `details` 里的结构化行
  （`capabilities: …` 能力、`dispatch: <无头命令>` 投递登记）。
- **worker 拉取面**：十二个 MCP 工具，纯拉取——`list_ready_tasks` / `get_task_context` / `update_task` /
  `report_completion` 等，HTTP JSON-RPC + bearer token（`docs/worker-flow.md` 明言 "Pull only: there is no dispatch"）。
- **派发面 v1**：`gantt_delegate`（仅 gantt-long-run 预设注册，`src/host/dispatch.js`）——
  按 endpoint 方案查传输表 `DISPATCH_TRANSPORTS = { ssh }`（dispatch.js:51）：
  SSH 把自包含简报（`buildDelegateBrief`）发进 agent 登记的无头命令，12s ack 窗口后脱离（dispatch-ssh.js:22）；
  `local://` 重定向到本机 subagent；**`daemon://` 在注释里规划、未实现**（dispatch.js:8-10）。
- **回执账本**：`dispatch_notices`（`src/host/store/notify.js`）——派发时 arm 一行；
  worker 经 MCP 写回 done/blocked/cancelled 时 sidecar complete 该行（mcp.js:562）；
  DSH 宿主进程 30s drain 把「点号+状态」轻量通知 steer 进派发会话（`src/host/notify.js`），at-least-once、
  notice id 去重、3 天过期。
- **分发者纪律**：`skills/gantt-dispatch-flow/SKILL.md`——定位→成形→沉淀→派发，fire-and-forget，只转告不加工。

**实际缺口**（SKILL.md「坑」一节自己记录的）：

1. **投递通道缺口**：`easy-tdx-workstation` 能力已注册但 endpoint 不完整，`gantt_delegate` 派不出去——
   投资类任务「先落账压着，不硬派」。
2. **daemon 通道未落地**：无 sshd 可达（NAT 后工作站、租用环境）的 agent 无路可派。
3. **答复回路不通**：worker 报 blocked 后，人/分发会话的答复只能「再派一次新简报」；
   没有把答复送回**同一个 worker 会话**的通道（easy_tdx 的 `--answer → --resume` 有，gantt 没有）。
4. **无人看护停滞**：委派发出后 worker 进程死了/原地打转，没有任何机制会发现——
   easy_tdx 有 pid 检查 + 自动续跑 + 停滞告警，gantt 的 notice 账本只会 3 天后静默过期。
5. **命名债**：`gantt_execute` 在 dispatch.js 错误文案与 SKILL.md 里被引用，但工具并不存在——
   本机路径实际走 DSH 原生 `subagent` 工具。

---

## 2. 五个参照系的通讯模型（调研结论）

| 系统 | 激活（任务怎么到 agent） | 状态权威 | 结果回收 | 阻塞处理 |
|---|---|---|---|---|
| **dsh-gantt v1** | SSH 推送自包含简报，fire-and-forget（dispatch-ssh.js） | SQLite 任务树 | worker 经 MCP 写回 + notice 账本 steer 事件信号 | blocked+blockedReason 写树 → notice 唤醒派发会话；**无答复回送、无看护** |
| **DSH 原生 subagent**（本会话即用） | 父进程 spawn 子会话，prompt 自包含 | 父会话 + 任务树（无独立板） | 完成通知自动送达父；`send_message` 双向 | 父 steer/send_message；子 blocked 上报父 |
| **dsh-superagent-prototype** | 持久 effect 队列 → `worker-<ticketId>` 持久 DSH 会话（dsh.ts:24,263-266） | 自有 SQLite：Ticket/Assignment/Mandate 域模型 | worker 结构化工具 `orchestrator_report`（state+human_action）→ relay effect steer 回主会话 | 结构化 attention 字段；`waitsForPerson` hold 输入；人消息独享槽优先唤醒；崩溃恢复注释「勿重复已完成外部操作」；30min turn 上限；瞬态错 3 次退避 |
| **easy_tdx-dispatch** | cron 状态机（10min）+ 依赖门放行 → `oc -p` headless 启动，日志落 `logs/`（advance.py:288） | `state.json` 快照 + **git/GitHub 外部事实**（main 有提交/issue 关闭才算 done，不信会话自称） | 扫 stream-json 日志的**文本协议**：`DONE`/`BLOCKED`/`DECISION:` 尾行 | BLOCKED → 记 blocked_hash 去重、依赖链停、钉钉告警；`--answer` 经 `--resume` 送回**同一会话**；进程死→12min 冷却自动续跑 ≤2 次再告警 |
| **dsh-remote**（通道层） | 不派任务；本地主动 SSH/SFTP/PTY/隧道，**一切本地发起，无远端→本地推送**（terminal.js:3-14 轮询不用 WebSocket） | `.dsh-remote-meta.json` 绑定 + 三方冲突感知同步 | exec job 输出环（轮询读增量）；memory peer 文件信箱（union 合并） | 断线即失败、明确不排队不重放（web-remote-workspace.md:44）——通道层不解决问题层 |

**手册理论框架**（`ai-agent-handbook` 03-run 第 12 章）——把上面这些实践放进同一张地图：

- 交互语义四档：**S1 请求-响应**（同步 RPC）、**S2 流式**、**S3 任务句柄**（派发+轮询/回调）、
  **S4 持久通道**（命名通道+续传+重投）。四档「不是成熟度等级」，每个通信面选**成本可接受的最低充分语义**。
- 同步 RPC 的三个选择依据：能否在约定时限内返回 / 是否需要独立伸缩削峰 / 失败结果可确认。
- 任务板准则：Task State + Artifact 双载体；**消息说明发生了什么，状态板记录当前事实是什么**；
  完成通知不作完成唯一依据；认领配租约 + fencing 拦旧实例；一次提交原子生效。
- 阻塞准则：WAITING 族显式化（等输入/等审批/等事件各有后继态）；失败四策略
  （FAIL_FAST / BEST_EFFORT / RETRY_OR_REASSIGN / ESCALATE）；无进展检测（同工具同参数重复、
  plan 长期不变）配升级梯；团队级停止条件与单体重试上限分层。
- 委派契约七项：目标边界/已知上下文/能力权限/预算/输出证据/失败语义/验收条件。

---

## 3. 两层决策：协议层与通信层（背景知识与当下取舍）

把「agent 任务怎么派、结果怎么回」拆成两个正交的层面来问，否则会混成一句「用 RPC 还是消息队列」：

- **协议层**：消息长什么样——谁定契约、有哪些动词、schema 怎么描述、怎么鉴权与发现。
- **通信层**：消息怎么走——连接连不连、活多久、失败怎么重试、顺序与背压谁管。

两层正交但耦合：同一协议可跑不同传输（MCP over stdio / over 单次 HTTP POST / 将来 over SSE）；
同一传输可承载不同协议（SSH 上跑任意 CLI 文本协议）。选错的代价不对称——**协议选错会锁死工具面与生态，
通信选错只是运维与排查成本，随时可换**。所以下面先拆背景，再逐层列备选与当下选择。

### 3.1 背景：agent 任务的时间尺度决定了判据

| 维度 | 实测/设计值 | 证据 | 对通信设计的影响 |
|---|---|---|---|
| 单步耗时（一次模型回合） | 10s–10min | superagent 的 30min turn 上限 | 一次「调用」不能绑一个回合，同步 RPC 等不起 |
| 单任务时长 | 分钟到小时 | dispatch SKILL、easy_tdx 实测 | 事件稀疏（每任务几分钟一条），长连接的推送优势用不上 |
| 状态事件间隔 | 分钟级 | notice 30s drain 已足够（notify.js:30） | 秒级推送无收益，30s 延迟是噪声 |
| 参与方数量 | 个位数 agent | `agents` 登记表 | 不需要 broker 削峰；SQLite 单写者不是瓶颈 |
| 崩溃频率 | 进程死/会话重启/NAT 断是常态 | dsh-remote「断线即失败」、easy_tdx pid 检查 | 状态必须落盘，消息可丢可重 |
| 每步成本 | 真金白银（token） | — | 失败重放必须知道「已经做到哪」，链式不可接受 |

三条判据后文反复用：**等不起 → 派发必须异步单向**；**事件稀疏 → 推送通道收益接近零**；
**崩溃常态 → 状态权威必须在盘上**。

### 3.2 协议层：说什么格式（5 个备选）

| # | 方案 | 契约形态 | 优点 | 代价 | 当下 |
|---|---|---|---|---|---|
| P1 | **MCP（JSON-RPC 2.0）** | `tools/list` + `tools/call`，stdio 或单次 HTTP POST | 工具即契约、schema 自描述、DSH 原生、零代码生成 | 只有 S1 请求-响应；无长任务句柄、无服务端推送；工具面线性增长 | **采纳** |
| P2 | 自定义 REST/JSON | 自己定路由与字段 | 最自由、curl 可测 | schema/鉴权/错误码/发现全自己写，收益为零 | 否决 |
| P3 | gRPC / protobuf | `.proto` 强类型 + 四种流 | 强 schema、跨语言 SDK、双向流 | 代码生成与工具链；HTTP/2 在代理/LB 上易被缓冲截断；调试成本高 | 否决（规模不配） |
| P4 | A2A / agent-to-agent 协议 | 任务对象 + SSE 状态流 | 异构 agent 互发现与协商 | 当前只有「派发者→执行者」一型，用不上协商面 | 暂不采纳（形状对齐方向） |
| P5 | 文件/文本协议（日志尾行 `DONE`/`BLOCKED`） | 追加式文件 | 零依赖、崩溃后仍是证据 | 无法结构化表达部分结果与证据，解析脆弱 | 仅作兜底 |

**当下选择：P1 MCP。** 理由不是「它最先进」，而是它把「工具即契约」标准化了——十二个 worker 工具
无需任何生成代码就自描述，DSH 侧零适配（`src/host/mcp.js` 单 POST JSON-RPC + bearer，mcp.js:16-31，
仅 loopback 免 token）。代价必须认：**MCP 只覆盖 S1**，所以 S3（任务句柄、派发、回收）的语义由应用层
补齐——任务树当状态板、`dispatch_notices` 当事件账本，而不是指望协议层给。

### 3.3 通信层：怎么走（5 个备选）

| # | 模型 | 延迟 | 崩溃语义 | 运维成本 | 当下 |
|---|---|---|---|---|---|
| C1 | **同步 RPC 直调**（A 调 B 接口，阻塞等） | 秒级 | 调用方阻塞，一断全丢 | 低 | 仅用于事实读写 |
| C2 | **消息队列**（broker + 各参与方消费） | 秒级 | broker 持久化，可重投 | 高（多一个中间件 + 监控 + 容量） | 否决 |
| C3 | **链式 reactive**（每步完成自己调下一步） | 最短（省掉轮询间隔） | 无中间状态，断链即丢；重放要重花钱 | 低（无中间件） | 否决（跨 agent） |
| C4 | **双向流**（WebSocket / gRPC bidi / SSE+POST） | 毫秒级 | 半开连接、重连补事件自己做 | 中高（连接注册表、心跳、背压、代理） | 主路否决，单向 SSE 留作观测 |
| C5 | **共享板 + 轮询/长轮询** | 最长（现 30s） | 崩溃无损，谁死都不丢事实 | 最低（就是那个 SQLite 文件） | **采纳** |

逐条理由：

- **C1 只承载事实读写。** MCP `tools/call`、HTTP API、SSH exec 都这一档。同步 RPC 的三个选择依据
  （能否在约定时限内返回 / 是否需要独立伸缩削峰 / 失败结果可确认）中，「执行这个任务」一条都不满足——
  它是分钟到小时级。所以所有参照系都让派发方在 12s 内 ack 后脱离（dispatch-ssh.js:22）。
- **C2 否决不是「队列不好」。** 解耦、削峰、可重投都是真需求，但当前并发个位数、事件分钟级，
  引入 Redis/Kafka/RabbitMQ 是纯运维负债；换来的可靠性 SQLite 已经能给——**表就是队列**：
  单写者 + WAL + 租约 + fencing（db.js:133-172 的 WAL 切换与 busy_timeout，v2 的 `dispatch_outbox`
  走同一模式）。
- **C3 否决的理由不是「难排查」，是没有中间状态。** 链式省掉的是轮询那 30s，丢的是「断在哪一步、
  做到哪一步」——只有日志里有。agent 每步一分钟起还花真钱，重试就得从头。链式适合放在**一个 agent
  内部的工具调用链**，不适合跨 agent；跨 agent 还想快，只有一条路——**先写状态再发信号**
  （write-ahead + signal），断链后从板上接着跑。
- **C4 否决的理由是收益为零、成本要自己扛。** 双向流的价值是低延迟、有序增量、背压与过程观测；
  这里事件稀疏到分钟级，前三项用不上，第四项属于通道层（dsh-remote / web-attach 的活），
  不属于任务板。真要做，Node 里的现实排序是 **SSE+POST > ws > gRPC bidi**：SSE 单向推送免心跳、
  天然过代理、浏览器原生；ws 的半开连接要自己探活；gRPC bidi 还要 HTTP/2 与代码生成，调试最贵。
- **C5 采纳的收益是崩溃语义干净。** 状态在盘上，任何一方死掉、消息丢失重发，事实都不损失。
  代价要明说：延迟上限 30s（NOTICE_INTERVAL_MS）、至少一次投递需要 id 去重（`notice_id`）、
  认领要显式租约（当前 operator 认领非原子，v2 补）。

**「HTTP 模拟双端通讯」这个说法要纠一处**：v1 没有维持任何连接——MCP 是单次 POST，跨进程的「双向」
由共库 + 宿主进程 30s 定时 drain 合成（notify.js:30、:104 的过期清扫）。它比「模拟 TCP」更解耦：
没有半开连接、没有重连风暴、没有连接注册表。所谓「用 HTTP 模拟 TCP」只在需要服务端主动推送时
才成立（SSE/长轮询），而本设计连这个都不需要——接收方是进程内会话 steer，不是远端 socket。

### 3.4 两层合起来：当下选择与改判条件

| 层面 | 备选 | 当下 | 关键参数 | 改判触发条件 |
|---|---|---|---|---|
| 协议层 | P1 MCP / P2 REST / P3 gRPC / P4 A2A / P5 文本 | P1 MCP（JSON-RPC 2.0，stdio + 单 POST） | `tools/list` 自描述；bearer 仅 loopback 免 token | 跨组织异构 agent 互派 → P4；要跨语言 SDK 与高吞吐工具调用 → P3 |
| 通信层 | C1 同步 RPC / C2 MQ / C3 链式 / C4 双向流 / C5 共享板 | C5 共享板 + 轮询（worker 拉取、host 30s drain、SSH 12s ack 后脱离） | 30s 通知间隔、3 天过期、至少一次 + id 去重 | 要秒级取消/实时过程 → 加单向 SSE；agent 到几十、事件到秒级 → 再谈 C2；多节点多写者 → SQLite 换 Postgres（协议不变） |

一句话结论：**协议层选的是生态（MCP 的工具即契约），通信层选的是崩溃语义（共享板 + 事件信号）**。
两层都刻意选在「成本可接受的最低充分语义」，不为未来预支复杂度；真正缺的不是更聪明的传输，
是租约、幂等与看护——见「并发与安全红线」一节。

---

## 4. 通讯方式分类学：到底有几种

把五个系统拆开再聚类，agent 任务委派一共用到 **6 种通讯原语**。按手册的两轴定位：

| # | 原语 | 同步/异步 | 方向 | 谁在用 | 承载什么 |
|---|---|---|---|---|---|
| 1 | **同步 RPC**（MCP `tools/call`、HTTP API、SSH exec） | 同步 | 双向（一问一答） | gantt 全部读写面；dsh-remote exec；superagent 结构化工具 | 短时长的**事实读写**（读上下文、写状态、写回执）——几秒内必答 |
| 2 | **流式通道**（PTY/SSE/WebSocket） | 异步 | 双向字节流 | dsh-remote 终端（浏览器轮询模拟）；web-attach | 观察 agent 过程（终端、日志尾部）。gantt 委派不需要 |
| 3 | **任务句柄 + 账本**（派发即落账，回调/轮询收事件） | 异步 | 单向×2（派发出、信号回） | gantt `gantt_delegate` + `dispatch_notices`；easy_tdx `state.json`+log 扫描；superagent Assignment | 「这个任务交给你了」与「它完了/卡了」两个事件，不传过程 |
| 4 | **持久通道**（进程内 inbox/steer；跨进程长连接） | 异步 | 双向消息 | DSH subagent 的 `send_message`/`steer`；superagent 的 queue/steer/inject 三投递模式 | 会话间插话、答复、追问——**需要对话连续性时** |
| 5 | **共享任务板**（SQLite 任务树） | —（不是消息） | 多方读写 | gantt 任务树；superagent Ticket 域；DSH agent-team task board；easy_tdx 的 git/GitHub 事实 | **状态权威**。所有消息只是指向它的信号 |
| 6 | **文件信箱**（追加式文件，双方各自同步） | 异步 | 单向×2 | easy_tdx `runtime/<id>-prompt.txt` + `logs/`；dsh-remote memory peer（union 合并） | 落盘的简报与原始输出——崩溃后仍是证据，天然审计 |

**三个收敛结论**（五个系统不约而同，也都有明确的设计取舍记录）：

1. **激活必须是异步单向 fire-and-forget。** 没有任何一个系统让派发方阻塞等一个模型回合：
   gantt 12s ack 后 detach（dispatch-ssh.js:123-132）、superagent 派完即结束 turn 等 relay、
   easy_tdx Popen 后走 cron 轮询。同步 RPC 只配承载「几秒内必答的事实读写」；
   「执行这个任务」是分钟到小时级，S1 三个选择依据一条都不满足。
2. **状态权威必须是共享板，不在任何一方的会话内存里。** 消息只作事件信号（gantt 的 notice
   刻意只带点号+状态不带报告正文，notify.js:81-91），完成判定读板不读消息；easy_tdx 更极端——
   完成判定读 git 外部事实，连 agent 自己的报告都不信。这换来的是：任何一方崩溃、消息丢失重发，
   都不损失事实。
3. **真·双向对话只在两个场景出现**：进程内（DSH subagent，父生命周期内可控）与
   **答复阻塞**（easy_tdx `--answer → --resume` 同会话、superagent 人消息优先槽唤醒）。
   长任务的主体交互不是对话，是「派发 → 板上各自推进 → 事件信号」。

单向 vs 双向的判定式：**需要上下文连续性（对话记忆）才要双向**（答复阻塞属于这类）；
否则用「两条单向 + 一块共享板」——这是成本最低、崩溃语义最干净的形态。

---

## 5. 投递通道选项矩阵（回答「有几种通讯方式」）

对「把 gantt 任务委派给注册 agent」这个具体问题，通道一共 **5 条**，按前置条件与能力排：

| 通道 | 原语组合 | 前置条件 | 会话续命（answer/resume） | 成本 | 适用 |
|---|---|---|---|---|---|
| **A. 本机 subagent**（`local://`） | #4 持久通道（进程内） | 同一 DSH 进程 | 天然支持（send_message/steer） | 最低 | 本机可完成的任务；DSH 原生 |
| **B. SSH 推送**（v1 已有） | #3 句柄 + #1 触发 | dispatcher→agent **入站 ssh 可达** + agent→gantt MCP **出站 HTTP 可达** | ✗（远端会话 id 不回收） | 低；guard+audit 已有 | 自有机器（k3s-node、mac） |
| **C. daemon 拉取**（v2 规划） | #3 句柄 + #1 轮询（方向反转：agent 出站连 gantt） | 只要 agent→gantt **出站 HTTP 可达**（穿透 NAT/无 sshd） | ✓（daemon 拥有本地进程与会话 id） | 中（agent 侧守护进程生命周期 + 轮询） | 工作站/租用环境（easy-tdx-workstation） |
| **D. 纯拉取板** | #5 板 + worker 轮询 | 零投递面 | ✗ | 最低，但无紧急唤醒、无派发轨迹 | 已是 worker 面默认形态；不适合「派给指定 agent」 |
| **E. dsh-remote 形态**（SSH+镜像+exec ring） | #1+#2+文件信箱 | 同 B + 镜像绑定 | ✗ | 中高 | **开发工作区**场景（文件级协作）；对 gantt 简报委派是杀鸡用牛刀 |

判定顺序（成本敏感，从低到高）：

1. 本机能干 → A（local://，现走原生 subagent）。
2. agent 所在机器可 ssh 且装了无头 CLI → B（已有，注册 endpoint + dispatch 命令即可，补登记就行）。
3. ssh 不可达/不想暴露 sshd → C（**本次设计的主要增量**）。
4. E 只在「任务 = 在远程工作区里改文件」时考虑；gantt 简报委派用不上镜像层。

---

## 6. 推荐设计：dsh-gantt dispatch v2

### 6.1 总原则（不变的骨架，v1 已对，不推翻）

- **双向单向化**：派发=异步单向；回收=事件信号单向；事实在任务树。继续「消息是信号、不是事实」。
- **传输表结构保留**：`DISPATCH_TRANSPORTS` 按 endpoint 方案注册（dispatch.js:51），daemon 落地为第二个表项，
  工具层零改动——这正是当初把 transport 抽成表的目的。
- **简报自包含**：`buildDelegateBrief` 已是 transport-agnostic（dispatch.js:172-188），三条通道共用同一份。

### 6.2 daemon 通道（新增，主要增量）

**方向反转是全部要点**：v1 是「服务器 ssh 出去够到 agent」；daemon 是「agent 侧常驻进程出站连 gantt」。
服务器永远不主动连 agent——不需要入站可达、不需要暴露 sshd，穿透 NAT；这与 dsh-web-attach
「把远端拉回本地」是同一个思想（web-attach.js:369-371），也符合 dsh-remote「一切本地发起」的通道纪律。

形态（复用现有 MCP HTTP 面，不新开端口不新协议）：

```
gantt host (SQLite WAL 共库)          agent 侧
────────────────────────              ──────────────────────────────
gantt_delegate                        gantt-worker-daemon（deploy/worker/ 新模板）
  └─ INSERT dispatch_outbox row  ←poll─ POST /mcp tools/call poll_dispatch
     (agent, taskId, brief, goal,      │  长轮询 ~25s（或 30s 间隔轮询）
      attempt, lease_until)            ├─ 认领：服务器原子 UPDATE 置 lease
dispatch_outbox = 出站简报队列          ├─ 本地启动 headless：claude -p … --output-format stream-json
（新表；租约+fencing 认领）             ├─ 从 stream-json 抓 session_id 存本地
worker 写回照旧走 MCP 面               ├─ worker 自己经 MCP update_task/report_completion
（completeDispatchNotice 不变）        └─ answer 简报到达 → claude -p --resume <sid> "<答复>"
```

设计要点（每条对应一个已验证的坑）：

1. **队列=SQLite 表，不是进程内队列**：`dispatch_outbox` 与任务树同库，WAL 下 host 写、sidecar 读，
   与 `dispatch_notices` 同款模式。dsh-remote 的教训是 TaskManager 进程内不落盘——跨重启即丢，
   委派语义必须落盘。
2. **认领=租约+fencing**（手册 §12.7 AgentScope Durable 同款）：`poll_dispatch` 以 agentName 拉一行
   armed 简报，同一事务内置 `lease_until`（如 10min）；daemon 死在认领后，租约到期行重新 armed
   可被再认领（attempt+1）；attempt 超上限（2 次）转 blocked 并写 blockedReason「投递失败」——
   **有界重试，超界升级**，不做无限重投。
3. **心跳即注册刷新**：daemon 每轮 poll 带 agentName，sidecar 刷新 `agents.updatedAt`；
   `gantt_agents` 的 dispatchSummary 对 daemon:// 显示「在线（N 分钟前）」——
   派发者能看见通道健康度，堵住「注册≠可达」这个坑（worker-flow.md 自己写过：
   "Registration is not a health check"）。
4. **会话 id 归 daemon 收**：daemon 启动本地 worker 时从 stream-json 抓 session_id 存本地映射
   （taskId→sid），答复回路（6.4）靠它。SSH 通道不抓，就不承诺 resume——两通道能力差异写进文档，
   不伪装对等。
5. **长轮询不做 WebSocket/SSE**：25–30s 长轮询骑在现有 HTTP+bearer 上，零新面；
   dsh-remote terminal.js:3-14 记录了同款取舍（轮询而非 WebSocket）。委派延迟容忍是分钟级，
   手册判据：这是 S3 语义，不需要 S4。

### 6.3 注册契约（补全 easy-tdx-workstation 的路）

endpoint 方案扩到三个，`register_agent` 文档同步：

| endpoint 写法 | 含义 | 投递 |
|---|---|---|
| `local://dsh` | 本机节点 | 重定向 DSH 原生 subagent（现文案叫 gantt_execute，见 6.6） |
| `ssh://user@host` + `details: dispatch: <无头命令>` | ssh 可达 | 传输表 ssh 项（已有） |
| `daemon://<machine-label>` + daemon 起来即心跳 | 出站可达即可 | 传输表 daemon 项（新增） |

`dispatchSummary`（gantt_agents 输出）对三种方案各说一句人话，派发者按它路由——
「不可远程委派（endpoint 无可用投递通道）」这个现状提示保留。

### 6.4 阻塞协议（补强重点）

对齐 easy_tdx 的 DECISION/BLOCKED 两分法（CONTEXT.md §7），但用 gantt 已有的结构化字段表达：

1. **上报**（已有，补文案）：worker `update_task status=blocked + blockedReason`。
   简报写死格式：blockedReason 必须「缺什么、谁能给、给了之后做什么」；
   能自决的不许 block——写 `track_task` summary 记 DECISION 即可（对照 easy_tdx 的 DECISION 行），
   两者的区别就是「要不要等人」。
2. **唤醒**（已有）：blocked 在 `NOTICE_STATUSES`（store/notify.js:33），通知到达派发会话，
   分发者照 dispatch skill 转告人。
3. **答复**（新增，两条路）：
   - **树内答复（所有通道通用）**：`gantt_delegate` 同任务再派，note=答复原文。
     worker 收到新简报后 `get_task_context` 能读到自己的 blockedReason 与轨迹——
     上下文由任务板承载，不依赖会话续命。缺点：会话记忆丢失（重建成本）。
   - **会话续命（daemon 通道）**：答复作为 `kind=answer` 的 outbox 行下发给 daemon，
     daemon `claude -p --resume <sid> "<答复>"`——easy_tdx `--answer` 模式，上下文实测不丢
     （README「--resume 的上下文保持已实测」）。SSH 通道明确不提供此能力。
4. **停滞看护（新增）**：drain 扫描（已有 30s 定时器顺带做，零新进程）——
   armed notice 且任务 `updated_at` 自委派起无变化超过 **stalled 阈值（建议 6h）** →
   合成一条 stalled 通知 steer 给派发会话（「委派 6h 无写回，可能进程已死」+ 建议动作）；
   armed 行加 `stalled_at` 列，**每条委派只报一次**（不重复轰炸，6h 内去重对齐 easy_tdx 的
   「6 小时内只报一次」）。不自动重派：重派需要新简报与判定（RETRY_OR_REASSIGN 是人的决策），
   v2 只负责把「没人发现 worker 死了」变成「有人被叫了一声」。
   进阶（可选，daemon 通道才有）：pid 死亡检测 + 冷却 12min 自动 resume ≤2 次
   （easy_tdx 实测参数），到界转 blocked 告警。
5. **完成核验**（立场写明，不改代码）：gantt 任务异构，不像 easy_tdx 全是 git 任务可以只信外部事实；
   现行「report_completion 必须带证据（产出了什么、在哪里验证）+ 代码任务 commit subject 带点号」
   的约定保留，分发者「它说完成才算完成、照抄转告不加工」。证据链=任务树轨迹+commit 约定，
   不引入第二套判定面。

### 6.5 并发与安全红线

- 重复委派：只完成最新 armed 行（store/notify.js 已实现）、operator_id 只在空时认领（已实现）——保留。
- 投递并发：outbox 认领原子（租约 UPDATE），天然一简报一执行者。
- per-agent 在飞上限（handbook 团队级停止条件）：**v2 不做**——当前量级（个位数 agent）用不上，
   扩展点记录在 outbox 表结构里（count armed by agent 即可加）。
- 安全面不变：daemon 通道骑 MCP HTTP 的 bearer token；`poll_dispatch` 校验 agentName 已注册；
   SSH 通道 guard+audit 保留；**不给 worker 任何反向进入 DSH 宿主的通道**——worker 永远只能写 gantt 库。

### 6.6 顺手修的债

- `gantt_execute` 命名统一：要么实现这个薄封装工具（内部走原生 subagent + 简报同款 brief），
  要么把 dispatch.js/SKILL.md 的引用改成「DSH 原生 subagent 工具」。建议后者——
  不为命名债加一层无行为差异的封装。
- 契约载体同步：改了简报文案/新工具名/新 endpoint 方案后跑 `k3s-lab/dsh/sync-workers.sh`
  （既有纪律，三份载体不落就是自欺）。

### 6.7 明确不做的（防过度设计）

- **不做** WebSocket/SSE 推送、消息总线、跨进程队列中间件——SQLite 账本就是队列（v1 已证）。
- **不做** A2A 多 agent 协作面（agent 互相协商）——当前只有「派发者→执行者」一型需求。
- **不做**自动重试看护人（SSH 通道）——没有会话句柄，重试=重派，是人的决策。
- **不做**过程流式观察（看 worker 实时输出）——日志在 agent 侧，gantt 只收事实；
  真要看过程是 dsh-remote/web-attach 的场景，不是 gantt 的。

---

## 7. 落地切分（若采纳，按仓库惯例每条带可验证 doneWhen）

1. **outbox 队列 + poll_dispatch**：新表 `dispatch_outbox`（agent/taskId/brief/goal/note/attempt/
   lease_until/stalled_at）+ MCP 新工具 `poll_dispatch` + `gantt_delegate` daemon 分支写 outbox。
   验收：`tests/host` 单测（认领原子、租约回收、attempt 上界）+ `tests/e2e` 真 SQLite 全链路。
2. **daemon 脚本模板**：`deploy/worker/gantt-worker-daemon.sh`（node 单文件，复用 token 文件约定），
   装进 sync-workers.sh 推送链路。验收：k3s-node 起真 daemon，gantt_delegate 经 daemon 通道到
   claude-code-http 完成一次真任务写回。
3. **停滞看护**：drain 扫描 + stalled_at 一次性告警 + 单测（阈值、去重、不误伤正常慢任务）。
4. **答复回路**：delegate 文案（note=答复语义）+ daemon answer 下发 + `--resume` 续会话；
   e2e 断言 worker 会话 id 复用。
5. **文档四同步**：mcp.md（新工具+endpoint 三方案）、api.md、worker-flow.md、dispatch SKILL.md
   + `sync-workers.sh` 实跑记录 hashes。

顺序建议：1→2 打通主路（解决压着的 easy-tdx-workstation 类任务），3 廉价且独立可先做，
4 依赖 2 的会话句柄，5 随每次改动同步。

---

## 8. 附录：对照速查

| 维度 | gantt v2（本设计） | superagent | easy_tdx | 手册准则 |
|---|---|---|---|---|
| 激活 | fire-and-forget（三通道） | effect 队列+槽位 | cron 依赖门+Popen | S3 任务句柄 |
| 权威状态 | 任务树 SQLite | Ticket 域 SQLite | state.json+git 事实 | 板，非消息 |
| 事件信号 | notice 账本 at-least-once+id 去重 | relay effect 有序并发 1 | 状态变化才推钉钉 | 消息=信号 |
| 阻塞语义 | blocked+blockedReason（结构化） | state+human_action+attention | BLOCKED 尾行文本协议 | WAITING 族显式 |
| 答复 | 树内重派（通用）/ resume（daemon） | 人消息优先槽 | --answer --resume 同会话 | 唤醒续会话 |
| 看护 | 6h stalled 一次性告警（v2）→daemon auto-resume（进阶） | 30min turn 上限+3 次退避+崩溃恢复注释 | pid 检查+12min 冷却+≤2 次 | 有界重试超界升级 |
| 完成判定 | 报告+证据+commit 点号 | ready+PR follow 合并 | git/issue 外部事实 | 通知不作完成依据 |
| 通道鉴权 | MCP bearer + guard/audit（ssh） | 进程内 | 本机文件+ssh | 最小暴露 |

---

*调研证据文件：`dsh-gantt/src/host/{dispatch,dispatch-ssh,notify,mcp}.js`、`src/host/store/{notify,db}.js`、
`skills/gantt-dispatch-flow/SKILL.md`；`/data/home/clawd/projects/easy_tdx-dispatch/{README,CONTEXT,advance.py}`；
`dsh-superagent-prototype/{docs,src}`；`dsh-remote/{README,docs/design,lib}`；
`ai-agent-handbook/02-build/第 04 章、03-run/第 10–12 章、Personal Agent 专题`。*
