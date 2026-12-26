# `dsh-gantt` 健康检查与指标时序的控制论对照梳理及补充方案

> **这是研究笔记与指标演进参考，不是契约。** 理论依据见同目录
> [control-plane-theory.md](control-plane-theory.md)；当前已实现的健康检查与趋势页契约以
> [docs/health-monitor.md](../../health-monitor.md) 及源码为准。
>
> 盘点基准：`dsh-gantt` schema v16（2026-12-26），核验文件包括：
> `src/host/store/db.js`、`src/host/store/health.js`、`src/host/store/timeline.js`、
> `src/host/store/changes.js`、`src/host/store/notify.js`、`src/host/telemetry.js`、
> `src/host/model-usage.js`、`src/host/session-recall.js`、`src/host/dispatch.js`、
> `src/host/notify.js`、`src/host/knowledge.js`、`src/host/mcp.js`、`src/client/pages/trend.js`。

---

## 零、核心诊断结论

一句话概括当前 `dsh-gantt` 的观测体系定位：

> **它已经是一套非常扎实的「记忆替代与落点分类质检面板」，但距离「持续流动 Agent 的反馈—执行闭环控制面观测器」还缺少执行流吞吐、在途时滞、控制面自耗比、人类注意力待决队列、任务级振荡熔断与知识自生噪声监测。**

更值得高兴的事实是：**近一半缺失的关键控制论指标，其原始数据已经躺在 SQLite（`tasks`、`task_events`、`dispatch_notices`、`knowledge_entries`、`knowledge_suggestions`）和会话日志（`session.vN.jsonl.zstd`）里，无需任何 Schema 变更（P0 级改动）就能立刻推导上线。**

---

## 一、现有观测底座全量盘点（源码级事实）

### 1.1 健康检查（`GET /api/gantt/health`，`src/host/store/health.js`）

- **数据源**：仅读 `usage_events`（默认 30 天窗口，仅记录带 DSH `sessionId` 的本地 assistant 工具调用，不含 MCP 外部 Worker 与无会话调用）+ 当前全量 `tasks` 表。
- **采集的 4 类事件**：`context`、`classify`、`resolve`、`correction`。
- **现有指标块**：
  1. **落点分类（`classification`）**：`attempts`、`unique`/`uniqueRate`、`multi`/`multiRate`、`reuse`/`reuseRate`、`empty`/`emptyRate`、`autoWrites`、`autoCreated`、`corrected`/`correctionRate`、`candidates` 分布桶（`0/1/2/3+`）、`avgCandidates`、`decisions` 细分、`resolved`/`resolvedRate`、`covered`/`candidateHitRate`、`top1`/`top1Rate`、`unresolved`/`oldestUnresolvedAt`、`observedAccuracy`、`advice`（只读建议拆桶）。
  2. **上下文加载（`context`）**：`calls`、`focus`、`overview`、`drilldown`、`suggest`、`errors`、`unchanged`、`nonEmptyDrilldown`/`emptyDrilldown`、`drilldownFindRate`、按轮/按会话的遍历分布（`turnBuckets`/`sessionBuckets`、`traversalSessionRate`、`focusOnlySessionRate`、`maxDrilldownsPerTurn`、`avgCallsPerSession`）、工具调用频次 `tools`。
  3. **任务树数据健康（`tree`）**：`total`、`kinds`、`leaves`、`leavesWithDoneWhen`、`doneWhenCoverage`、`maxDepth`、`deepTasks`（$>4$ 层）、`duplicateTitleGroups`、`duplicateTitleTasks`。
- **现有 9 条会话级风险告警**：
  `landing_corrected`、`landing_second_pass`、`landing_candidates`、`landing_unresolved`、`context_traversal`、`context_calls`、`context_no_focus`、`context_empty`、`context_error`。

### 1.2 指标时序（`GET /api/gantt/health/timeline`，`src/host/store/timeline.js` & `src/client/pages/trend.js`）

- **时间粒度**：纯按**任务日（1 天 1 点）**聚合（`DSH_GANTT_TZ`，默认 `Asia/Shanghai`），支持 30/90/180 天窗口，前端 30 秒轮询刷新。
- **现有 23 条日级时序曲线（`METRICS` in `trend.js`）**：
  - **KV Cache 命中率（3 条，源：`model-usage.js` 扫 `session.vN.jsonl.zstd`）**：`cacheHit.go-cheap`、`cacheHit.go-pro`、`cacheHit.fast`。
  - **落点与写入摩擦（5 条，源：`usage_events`）**：`attempts`、`uniqueRate`、`multiRate`、`resolves`、`corrections`。
  - **上下文读取效率（5 条，源：`usage_events`）**：`sessions`、`calls`、`focus`、`drilldown`、`errors`。
  - **记忆替代验证（9 条）**：
    - `recallFallbackRate`（源：`session-recall.js`，同会话日绕过甘特直接读 `tasks.db` 或翻历史日志的比例）
    - `completionEvidenceRate`（源：`task_events` `complete` 行，具备会话+轮次/外部 `agent:` 且非机械文案的比例）
    - `missedFollowups`（源：`task_events` + `tasks`，完成摘要含跟进词且 24h 内无新建子/兄弟任务）
    - `contextCharsP50/P95`、`focusCharsP50/P95`、`drilldownCharsP50/P95`（源：`usage_events` 非缓存读取的 `meta.chars`）。
  - **树质量每日快照（2 条，源：`metric_snapshots`，启动与 08:00 刷新）**：`treeTotal`、`doneWhenCoverage`。
- **变更标记叠加层（`changes`）**：`change_events`（`version`、`commit` 带解析后的点号）+ 实时 `task_events` `complete`（`task_done`），提供按时间桶聚合的**前 7 天 vs 后 7 天观察均值对比**。

### 1.3 已在库/在日志中存在、但完全未被健康检查和时序读取的“沉睡金矿”

| 现有数据源 | 已记录的关键字段 | 当前观测利用状态 |
| :--- | :--- | :--- |
| `tasks` 表 | `status`（含 `waiting`/`blocked`/`cancelled`）、`progress`、`operator_id`、`completed_by_id`、`blocked_reason`、`dep`、`created_at`、`updated_at` | `treeHealth()` 完全没按 `status` 统计分布，也没算超期/滞留时长 |
| `task_events` 表 | 全部 5 类动作 `create / update / complete / decompose / track`、`session_id`、`turn`、`created_at` | `timeline.js` 只读了 `action='complete'`，且**连 `state.completed` 计数本身都没暴露成指标曲线** |
| `dispatch_notices` 表 | `task_id`、`session_id`、`status`、`agent_name`、`created_at`（派发）、`completed_at`（远端写回）、`delivered_at`（唤醒分发者）、`outcome`（`steered`/`expired`） | **0 利用**（`health.js` 与 `timeline.js` 从未查询此表） |
| `knowledge_entries` & `knowledge_suggestions` | `kind`、`task_id`、`session_id`、`created_at`、`updated_at`、`expires_at`（且 `gantt-long-run` 可免确认直写） | **0 利用** |
| `session.vN.jsonl.zstd` | 每条 `assistant/message` 含 `usage`（`inputTokens`/`outputTokens`/`cacheReadTokens`/`cacheWriteTokens`）、`request/header` 含 `agentPreset` | `model-usage.js` 仅算了 3 个模型的 KV Cache 命中率，丢弃了 `outputTokens`、总 Token 消耗、单轮上下文长度与 `agentPreset` 分组 |
| `remote-exec.log` & `mcp.js` | SSH 派发审计与拦截、远端 MCP Worker 写回与错误 | 均未进入 `usage_events` 或健康统计 |

---

## 二、按《工程控制论》7 大维度的逐项对照审计

图例：**✅ 已覆盖** ｜ **🟡 半覆盖 / 数据在库未指标化** ｜ **❌ 缺失埋点或机制**

| 控制论维度与核心定理 | 控制面必须回答的问题 | `dsh-gantt` 现状 | 覆盖度 | 关键缺口诊断 |
| :--- | :--- | :--- | :---: | :--- |
| **1. 执行输出量与控制自耗**<br>（第 1.5、5.4、9.5、9.8 章） | 有效产出是在涨还是跌？调度/反思/查上下文有没有挤占真正干活的带宽？ | `timeline.js` 内部算了 `completed` 但未暴露曲线；有 `calls`/`attempts` 却无产出对照，无 Token 总量与预设分摊 | 🟡 | 缺**流入/流出/净积压斜率 $\dot{Q}$**、缺**控制面自耗比 $r_{\text{ctrl}}$**（`gantt-long-run` vs 执行会话）、缺**完成返工率（Reopen）** |
| **2. 执行时滞与在途账本**<br>（第 11.2、11.4、11.7、16.5 章） | 任务从派发到回流平均/P95 多久（$\tau$）？现在有多少在途？有没有超时失联的？ | `dispatch_notices` 记录了远端派发/完成/送达三时间戳，但完全没做指标；本机 `gantt_execute` 无在途账本 | 🟡/❌ | 缺**执行时滞 $\tau_{\text{exec}}$**、**回流送达时滞 $\tau_{\text{deliver}}$**、**在途并发数 $N_{\text{inflight}}$**、**超时失联告警**；无 $\tau$ 则无法定外环调参周期 $T_{\text{outer}} \ge 4\tau$ |
| **3. 人类注意力影子价格与阻塞队列**<br>（第 14.11、21.8、21.9 章） | 现在积压了多少需要人类拍板/解阻的事？是否快把人审崩了？ | `tasks` 有 `waiting`/`blocked`，`knowledge_suggestions` 有待确认队列，但健康页与趋势页均未统计 | 🟡 | 缺**人类待决库存 $N_{\text{wait}}$**、**阻塞滞留时长**、**每日 `steer` 唤醒次数**；无法把“少打扰”转化为动态背压信号 |
| **4. 动态平稳性、振荡与越界监测**<br>（第 3.4、7.6、10.4、14.7 章） | 系统是否陷入硬自激死循环或高频抖动？短窗口峰值有没有撞顶？ | 会话级有 `context_traversal`/`context_calls` 告警；趋势图仅按天聚合均值/总量，无任务级循环告警 | 🟡/❌ | 缺**任务级抖动/重派振荡告警**（硬自激 7.6）、缺**远端退单率（Handback）**、缺**小时级短窗与越界频率 $f_{\text{exceed}}$**（按天采样存在 10.4 混叠盲区） |
| **5. 记忆海健康、新息与内生噪声**<br>（第 12、15.6(2)、15.12、20.4 章） | 记忆海有没有腐烂/盲区？LLM 免确认自写的知识有没有污染闭环？上下文逼近容量红线了吗？ | **当前最强板块**：已有 `doneWhenCoverage`、`duplicateTitle*`、`recallFallbackRate`、`completionEvidenceRate`、`missedFollowups`、`contextCharsP50/P95`、`cacheHit.*` | ✅/🟡 | 缺**知识库闭环噪声监测**（`gantt-long-run` 直写数、建议采纳/过期率、判例被改删率——高危 15.6(2) 内生噪声口）、缺**僵尸任务陈旧率**（12 章阻尼）、缺**模型全上下文容量占比**（20.4 香农红线）、`unchanged` 未上趋势图 |
| **6. 不可靠元件容错与非对称门控**<br>（第 19.5、19.7、19.9 章） | 哪个远端 Agent/传输通道的失效率 $\varepsilon_i$ 越线了？假阳性误动作与假阴性漏动作各自多少？ | 落点侧有 `correctionRate`（假阳性）与 `missedFollowups`（假阴性雏形）；MCP Worker 与 SSH 派发层完全在观测盲区 | ❌ | 缺**按 `agentName` 拆分的执行可靠性画像**（完成率/阻塞率/时滞/证据率）、缺**派发传输失败率**（SSH/guard/ack 超时）与 **MCP 工具错误率** |
| **7. 外环自寻优与防改坏闭环**<br>（第 4.7、16、17.6、18.4、18.6 章） | 某次版本/Prompt/规则改动是变好还是变坏？是否触发势能恶化需回滚？ | `change_events` + 7 天前后均值对照已具雏形，但无理想靶值（MRAC $y_D$）、无综合健康势能 $V(x)$、不记录配置/规则变更 | 🟡/❌ | 缺**只读 SLO 靶值带**、缺**自动回归判定（$\Delta V > 0$）**、缺**控制参数/规则变更账本**与延迟生效记录 |

---

## 三、分阶段补充指标与告警设计清单

原则：严格尊重 `dsh-gantt` 既有工程边界——**SQLite 为唯一事实源、指标读时推导、插件自身绝不调用 LLM、改动分阶段且先榨干现有表数据**。

### 3.1 P0 阶段：零 Schema 改动，立即可补（复用现有表与日志扫描器）

P0 所有指标只需在 `src/host/store/health.js`、`src/host/store/timeline.js`、`src/host/store/changes.js`、`src/host/model-usage.js` 扩展读取与推导，**无需升级 `SCHEMA_VERSION`**（仅 `metric_snapshots.tree` JSON 内增加字段，向后兼容）。

#### A. 执行吞吐与净积压系列（补齐“输出量”主视角）

| 指标 Key | 类型 | 数据源与精确定义 | 控制论语义 |
| :--- | :--- | :--- | :--- |
| `tasksCreated` | count/day | `task_events` 中 `action = 'create'` 或 `decompose` 生成的子任务数（或 `tasks.created_at` 按任务日分桶） | 系统入流速率 $\lambda_{\text{in}}(t)$ |
| `tasksCompleted` | count/day | `timeline.js` 已有 `state.completed`（按 `(taskId, day)` 去重后的完成数），**直接暴露为序列** | 有效输出流量 $\mu_{\text{out}}(t)$ |
| `tasksCancelled` | count/day | `tasks` / `task_events` 中状态流转至 `cancelled` 的每日去重任务数 | 无效损耗/撤单流 |
| `netBacklogDelta` | count/day | `tasksCreated - tasksCompleted - tasksCancelled` | 积压净斜率 $\dot{Q}(t)$；持续 $>0$ 预警 10.7 可控逃逸 |
| `wipInProgress` / `wipTodo` | count/day | 写入 `metric_snapshots.tree.statusCounts`（每日 08:00 & 启动快照，按 6 种 `status` 计数） | 队列水位 $Q(t)$ 与稳态静差（4.8） |
| `staleInProgress` | count（健康页 + 快照） | `status = 'in_progress'` 且最近一条 `task_events.created_at` 超过 72h（可配置）的任务数 | 记忆海阻尼衰减失效 / 僵尸在途（12 章） |

#### B. 远端在途与时滞动态系列（首次点亮 `dispatch_notices`）

| 指标 Key | 类型 | 数据源与精确定义 | 控制论语义 |
| :--- | :--- | :--- | :--- |
| `dispatchCount` | count/day | `dispatch_notices` 按 `created_at` 归属任务日计数 | 每日委派驱动量 $u(t)$ |
| `dispatchInflight` | count（实时健康页） | `dispatch_notices` 中 `completed_at IS NULL AND delivered_at IS NULL` | 当前在途槽位占用 $N_{\text{inflight}}(t)$（11.2） |
| `dispatchExecLatencyP50` / `P95` | duration(min)/day | 已完成行 `completed_at - created_at` 按完成日分桶求 P50/P95 | **核心时滞 $\tau_{\text{exec}}$**，决定萨奇稳定边界与外环周期 $T_{\text{outer}} \ge 4\tau$ |
| `dispatchDeliveryLatencyP50` / `P95` | duration(s)/day | `outcome = 'steered'` 行 `delivered_at - completed_at` 分桶求 P50/P95 | 反馈回路送达延迟 $\tau_{\text{deliver}}$（衡量 `notify.js` 30s drain 与会话驻留延迟） |
| `dispatchExpiryRate` | percent/day | 当日结束的 notice 中 `outcome = 'expired'` 占比（3 天未完成或未送达） | 反馈断链率（开环失联风险） |

#### C. 人类注意力待决队列系列（构建 $\lambda_{\text{human}}(t)$ 的观测量）

| 指标 Key | 类型 | 数据源与精确定义 | 控制论语义 |
| :--- | :--- | :--- | :--- |
| `humanPendingCount` | count（实时 + 每日快照） | `tasks(status IN ('waiting','blocked'))` + 未过期 `knowledge_suggestions` + `health.classification.unresolved` | 人类待决库存 $N_{\text{wait}}(t)$，即**人类注意力影子价格 $\lambda_{\text{human}}(t)$ 的直接驱动量**（21.9） |
| `blockedAgeP95` | duration(h)（实时健康页） | `status IN ('waiting','blocked')` 任务的 `now - updated_at` P95 | 有限时间 SLA 违约风险（4.9） |
| `steerWakeups` | count/day | `dispatch_notices` 中 `outcome = 'steered'` 按 `delivered_at` 分桶 | 远程回调主动唤醒分发会话频次（打扰/切换负荷） |

#### D. 控制面自耗比与上下文香农容量（复用 `model-usage.js` 增量扫描器）

> `model-usage.js` 已经解压并逐行扫描所有 `session.vN.jsonl.zstd`，只需将缓存升至 `CACHE_VERSION = 3`，在同一遍扫描中顺带提取 3 个字段即可（零额外 I/O）：

| 指标 Key | 类型 | 数据源与精确定义 | 控制论语义 |
| :--- | :--- | :--- | :--- |
| `controlPlaneTokenShare` | percent/day | 从 `request/header` 读取 `agentPreset`；按天汇总 `agentPreset === 'gantt-long-run'` 的总 billed Token（含 `outputTokens`）占全部会话总 Token 之比 | **控制自耗比 $r_{\text{ctrl}}(t)$**（9.5、9.8）；超过警戒线（如 20%）说明“调度/反思”正在挤占“执行” |
| `dailyBilledTokens` | count/day | 全模型 `inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens` 汇总 | 积分能耗约束 $\int \varphi(u)dt \le M$（1.5） |
| `promptTokensP95` | count/day | 每条 `assistant/message` 单次请求输入 Token（`input + read + write`）的日 P95 | 监测是否逼近模型上下文窗口的香农容量安全水位（60%–70%，20.4） |

#### E. 振荡、返工与知识闭环噪声系列

| 指标 Key | 类型 | 数据源与精确定义 | 控制论语义 |
| :--- | :--- | :--- | :--- |
| `taskReopenRate` | percent/day | `task_events` 中曾出现 `complete` 后，7 天内又对该 `task_id` 出现非完成态 `update` 或再次 `dispatch` 的比例 | 执行交付返工率 / 假完成率 |
| `handbackRate` | percent/day | `dispatch_notices` 完成行中 `status IN ('blocked', 'cancelled')` 占比 | 派发失配与退单率（对应 `long-run-persona.md` Handback 路径） |
| `unchangedRate` | percent/day | `usage_events` 中 `kind = 'context'` 且 `meta.cached === true` 占比（健康页已有计数，补入 `timeline.js`） | 零控/低冗余读取效率（15.12 新息复用） |
| `knowledgeAutoSaved` | count/day | `knowledge_entries` 按 `created_at` 分桶计数（区分子集：来自 `gantt-long-run` 的免确认直写） | 监测 15.6(2) 内生规则自写速率 |
| `knowledgePendingSuggestions` | count（实时 + 快照） | `knowledge_suggestions` 中 `expires_at > now` 的条数 | 待审知识建议积压 |

#### F. P0 新增风险告警（接入 `src/host/store/health.js` 的 `alerts` 列表）

现有 9 条告警全部围绕“单会话落点/上下文读取”，建议补充 5 条**跨会话/任务级控制论告警**（明确阈值、直接展示触发值）：

| Alert Code | Severity | 触发条件 | 对应控制论失稳模式 |
| :--- | :---: | :--- | :--- |
| `dispatch_stalled` | `high` / `warn` | `dispatch_notices` 存在 `completed_at IS NULL` 超过 `max(4h, 2 × P50_exec)`（warn）或超过 `24h`（high） | 在途时滞异常 / 远端执行失联（11.2） |
| `task_thrashing` | `high` / `warn` | 单 `task_id` 在 24h 内被 `dispatch_notices` 派发 $\ge 3$ 次，或 `task_events` 连续 $\ge 6$ 次 `update/track` 而 `progress` 净增量 $= 0$ | **硬自激极限环振荡**（7.6），需硬中断/人工介入 |
| `human_queue_overload` | `high` / `warn` | `humanPendingCount >= 8`（warn）或 `>= 15`（high），或存在阻塞 $> 72\text{h}$ 的 `waiting/blocked` 任务 | 人类注意力影子价格逼近饱和区（14.11, 21.9） |
| `control_overhead_high` | `warn` | 近 7 天 `controlPlaneTokenShare > 25%` 且 `tasksCompleted` 环比下降 | 控制努力自耗挤占执行产出（9.5, 9.8） |
| `backlog_diverging` | `warn` | 连续 5 个任务日 `netBacklogDelta > 0` 且 `wipInProgress + wipTodo` 持续单调上升 | 受限可控逃逸前兆 $|\lambda_1| > 1$（10.7） |

---

### 3.2 P1 阶段：轻量扩展埋点与表字段（消灭双通道与外部 Worker 盲区）

当 P0 跑顺后，通过 4 处小而精确的埋点与增量 migration，打通**全链路可观测性**：

1. **统一本机 + 远端在途账本（补齐 `gantt_execute`）**：
   - 现状：`gantt_delegate` 写 `dispatch_notices`，但本机 `gantt_execute` 不写，导致总在途数 $N_{\text{inflight}}(t)$ 缺半边天。
   - 建议：为 `dispatch_notices` 增加 `channel TEXT DEFAULT 'ssh'`（`ssh | local | daemon`）、`goal TEXT DEFAULT 'execute'`、`expected_eta TEXT`（或 `lease_ttl_sec`）、`base_epoch INTEGER`（引用任务更新版本号/事件序号），让本机 subagent 派发与远端派发共享统一在途账本，为后续 Smith Predictor 预估状态和 Epoch 冲突校验打地基。
2. **打破 `mcp.js` 与 `dispatch-ssh.js` 的遥测盲区（监控 19.5 单元件失效率 $\varepsilon_i$）**：
   - 现状：`usage_events` 仅记录本地 DSH 会话；`mcp.js` 外部 Worker 调用失败、参数校验拒绝、`report_completion` 无证据、`dispatch-ssh.js` 发射失败/被 `remote-guard.js` 拦截均未入库。
   - 建议：允许 `usage_events` 记录 `kind IN ('dispatch', 'mcp_call')`（`session_id` 使用已有约定 `agent:<name>`），在健康页增加 **按 `agentName` 分组的执行器可靠性表**：展示每个已注册 Agent 的派发成功率、完成率、阻塞/退单率、平均执行时滞 $\tau_i$、完成证据完整率——一眼识别哪个外部 Agent 的失效率 $\varepsilon_i$ 越过红线。
3. **补齐知识库闭环效度埋点（防 15.6(2) 自生噪声锁定）**：
   - 现状：`knowledge_entries` 没有记录“被查询命中次数”和“后续被修改/删除次数”；`knowledge_suggestions` 被拒绝/过期删除后无统计留痕。
   - 建议：对 `gantt_knowledge_query` / `save` / `suggest` / `delete` 追加轻量 `usage_events`（`kind = 'knowledge'`，记录 `action`、`preset`、`hitCount`、`entryId`），并在 `knowledge_entries` 增加 `provenance`（`human_confirmed` vs `auto_inferred`），严格统计自写判例的**后续推翻率**与**命中有效率**。
4. **增加小时级滑动窗观测端点（破解按天采样混叠，10.4 & 14.7）**：
   - 现状：`/api/gantt/health/timeline` 最小粒度是 1 天，适合看周/月演进，但无法作为实时控制面的背压信号。
   - 建议：新增只读轻量汇总接口（或 `/api/gantt/health?windowHours=24`），按 **1 小时桶**计算近 24 小时的事件流率、错误突刺、在途数峰值与**超阈值越界次数**（瑞斯越界频率 $f_{\text{exceed}}$ 的离散近似），供控制面做分钟/小时级背压决策。

---

### 3.3 P2 阶段：从“只读看板”升级为“闭环控制面”

当观测器完整后，将 [control-plane-theory.md](control-plane-theory.md) 第三部分的 4 条数学控制律与外环护栏温和接入 `dsh-gantt`（保持“插件自身不调 LLM”，全部由确定性代码计算状态信号并注入上下文或门控）：

1. **状态观测器上下文注入（连接观测器 $\to$ `gantt-long-run` 分发者）**：
   - 在 `src/host/prompt.js` 为 `gantt-long-run` 注入一个极简、低噪声的**只读运行态摘要块**（控制在 $\le 150$ 字符，符合 20 章高信噪比压缩）：
     ```text
     [Control State] inflight=3/5 | human_pending=6 (warn) | exec_tau_p50=18m | shadow_price=high -> 非显式低优任务暂缓派发，优先闭环阻塞项
     ```
   - 这样无需改造 DSH 内核，分发者每轮自动感知全局水位与动态影子价格 $\lambda(t)$，实现软背压限流（14.11, 21.9）而不破坏零 LLM 依赖的插件约束。
2. **确定性门控承接 4 条数学控制律（零 LLM 故障依赖，19.9）**：
   - **在途限流与防重派**：`gantt_delegate` / `gantt_execute` 执行前由宿主确定性检查 `N_inflight < C_max` 及同任务是否已有活跃未超时的 `dispatch_notices`（防重复派发）；
   - **硬自激熔断**：触发 `task_thrashing` 的任务在确定性代码层强制拒绝继续自动重派，返回结构化提示要求转交人类或拆小验证粒度（7.6）；
   - **零控滑行纪律**：远端/本机执行回报写入 `done` 且通过 `hasCompletionEvidence` 校验时，直接完成闭环不再二次触发反思重规划（9.11, 13.13）。
3. **MRAC 只读靶值带与健康势能回归检验（18.6 + `change_events`）**：
   - 在 Trends 页面配置只读参考目标区间 $y_D$（例如：`observedAccuracy >= 90%`、`recallFallbackRate <= 10%`、`completionEvidenceRate >= 90%`、`dispatchExpiryRate <= 5%`、`controlPlaneTokenShare <= 15%`）。
   - 利用现有的 7 天前后均值对比机制，将各核心指标偏离靶值的加权越界量合成为综合健康势能 $V(x)$；每当 `change_events`（新版本、新 commit、或新增的 `config_change` 规则变更）后 7 天出现 $\Delta V > 0$ 且核心底线指标跌破半序锥边界，在页面显式标红提示**建议回滚**。
   - 严格遵守 **Ashby 分散化锁（18.4）与延迟节拍（17.6）**：每次只调整分类器阈值、Persona 规则或影子价格参数中的 1–2 个局部维度，并保留至少 1 个评估周期（$\ge 4\tau_{\text{exec}}$，建议 $\ge 3\sim 7$ 天）观察窗口，禁止高频连改。

---

## 四、最小落地路线总览

| 阶段 | 改动范围 | 是否动 Schema | 直接收益 |
| :--- | :--- | :---: | :--- |
| **P0** | `store/health.js`、`store/timeline.js`、`store/changes.js`、`model-usage.js`（cache v3）、`pages/health.js` & `trend.js` | **否**（仅扩展快照 JSON 与缓存版本） | 立刻看清**有效吞吐、积压斜率、远端时滞 $\tau$、在途失联、人类待决队列、任务振荡、控制自耗比**；补齐 5 条核心控制论告警 |
| **P1** | `dispatch_notices` 增列（v17）、`mcp.js`/`dispatch.js`/`knowledge.js` 轻量 `usage_events` 埋点、24h 小时桶摘要 | 是（1 次轻量增量迁移） | 统一本机+远端在途账本、看清每个 Agent 的可靠性画像 $\varepsilon_i$、监测免确认知识直写的闭环噪声、消除按天采样混叠 |
| **P2** | `prompt.js` 注入极简控制态摘要、`dispatch.js` 确定性防重派/硬熔断门控、Trends 页 MRAC 靶值带与势能回归提示 | 视配置账本而定 | 从“只读监控面板”正式闭环为“带影子价格、防自激、可验证演进的 AI-Native 控制面” |
