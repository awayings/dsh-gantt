# 工程控制论与 Agent 控制面研究笔记（reference）

> **这是研究笔记，不是契约，也不是插件正式文档。** 与
> [dsh-context/](../dsh-context/README.md)、[dsh-isolation.md](../dsh-isolation.md)、
> [orca-agent-integration.md](../orca-agent-integration.md) 同一性质：它们服务于将
> `dsh-gantt` 从「任务树 + 记忆替代层」演进为「可持续流动、反馈—执行闭环协调的 AI-Native
> Agent 控制面」时的理论支撑与指标演进参考。事实与实现契约一律以源码与
> [docs/health-monitor.md](../../health-monitor.md) 为准。

成文于 2026-12-26，理论原典基于钱学森、宋健著《工程控制论（上、下册·第三版）》（科学出版社，2011），代码对照基于当前仓库 `dsh-gantt`（schema v16，含 `health.js`、`timeline.js`、`model-usage.js`、`session-recall.js`、`changes.js`、`dispatch.js`、`notify.js`、`knowledge.js`）。

| 文档 | 内容 |
| --- | --- |
| [control-plane-theory.md](control-plane-theory.md) | 《工程控制论》全书 21 章精读精华、反馈调节与执行输出的 6 对核心张力、四层 AI-Native Agent 灵魂控制面蓝图、4 条可落地数学控制律与十大避坑速查卡 |
| [gantt-metrics-gap-analysis.md](gantt-metrics-gap-analysis.md) | `dsh-gantt` 现有健康检查与指标时序的全量盘点、按控制论 7 大维度的逐项对照审计（✅/🟡/❌），以及按 P0（零 schema 改动）/ P1（轻量补埋点）/ P2（闭环靶值）分层的补充指标与告警设计 |

插件自身文档入口见 [docs/README.md](../../README.md)；当前健康检查与趋势页规范见 [docs/health-monitor.md](../../health-monitor.md)。
