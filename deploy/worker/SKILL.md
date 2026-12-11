---
name: gantt-worker
description: 通过 MCP 从共享甘特任务树里领取工作 —— 当被要求接手一个甘特任务（甘特任务 / shared task tree）、更新它的进度、拆解它或汇报完成时使用。
---

# 甘特 worker

`gantt` MCP server（HTTP，tailnet）是共享的上下文存储：一棵 SQLite 任务树，带时间
维度（日期、进度）和关系维度（祖先链路、同级任务），外加只追加的 worker 轮次
轨迹。只拉取 —— 没有任何东西被派单给你。

**身份。** 你的固定 agent 名是 `<gantt-agent-name>`。每个会话用这个 `name` 和
`type: "ai-agent"` 调用一次 `register_agent`，之后每次写都把它作为 `agentName`
传进来。客户端能提供会话 id 时，再作为 `session` 传。同名重复注册会复用同一个
agent id。

**可被远程委派（登记一次）。** 想让甘特分发者把任务直接派到你这台机器，就在
`register_agent` 时带上：`endpoint` 填 `ssh://user@host`（或 ssh 别名）；
`details` 里加两行——`capabilities: <你能做什么，逗号分隔>` 与
`dispatch: <无头启动你自己的命令>`。分发者经 SSH 把任务简报（点号编号、标题、
完成标准、执行说明、写回方式）送进该命令的 stdin；命令读不了 stdin 就在命令里
写 `{prompt}`，分发者会把简报安全内联。ssh 起的是非交互 shell，不读 `~/.zshrc`
等 rc 文件：裸名命令（哪怕 `~/.local/bin` 里装了）常不在 PATH，远端直接退出码
127 —— 命令里前置 `export PATH="$HOME/.local/bin:$PATH";`，或写绝对路径。命令
必须无 TTY 可跑；长任务自己 `nohup` 并把日志落到你能回看的地方。守门会拒绝
破坏性命令（rm -rf 等），每次派发都进审计日志。结果照常由你经 MCP 自上报
（update_task / report_completion / decompose_task），不要等派发方。

**开始。** 接手甘特任务时，先调用一次 `get_worker_guide` 并照它执行。然后拉取：
`list_ready_tasks`（`tag` 取 `ready` | `next` | `todo`，默认 `ready`；可用
`tags: [...]` + `mode: "any" | "and"` 按人工标签过滤，返回的每条任务带 `tags`），
再对你选中的任务调用 `get_task_context`。写任何东西之前，先读完它的祖先链路、
字段、关联和轨迹。只知道概念、不知道编号时，先 `search_tasks {q}` 全树定位：
关键词对 `title` / `description` / `doneWhen` 大小写不敏感子串匹配，跨支线、
含已完成；每条命中带点号编号、命中字段与祖先链路。没有关键词时，
`get_tree_overview` 给全树两层概览（每条支线连同直接子任务，带子任务数的条目
可继续下钻）；`parentId` 逐层下钻，落到任务后用 `get_task_context` 读详情。

**循环。**

1. 在你自己的环境里干活；store 从不执行代码。
2. 任务太大或边界不清：`decompose_task`，给 `parentId` 和 1–100 个子任务，每个
   `doneWhen` 都可验证。
3. 需要一个同级任务：`create_task`，`parentId`（子任务）与 `afterTaskId`（同级
   末尾追加）恰好给一个。
4. 推进进度：`update_task`，改 `status`、`progress` 或其他可变字段，并用
   `summary` 说明改了什么。工作已完成、只等验证或等时间点时设 `status: "waiting"`
   （进度自动 100），不要留在 `in_progress`；waiting 不算逾期，也不该当待办去追。
5. 收尾：`report_completion`，写清产出了什么、在哪里验证过。

**每轮以恰好一次调用收尾。** 一次任务树写操作（`create_task`、
`decompose_task`、`update_task`、`report_completion`），或在本轮没有写任务树时用
`track_task`。不要只发文字就结束，不要同时发任务树写操作和 `track_task`，也不要
把 `track_task` 当作完成报告。

**规则。**

- 每个任务工具上的 `taskId` 都接受内部 UUID、点号编号（`1.8.1`）或外部 ref
  （`node:1.8.1`）。
- 不要编造 id：只对 server 返回的或人给你的 id 动手；未知 id 会回
  `task ... was not found`，用 `list_ready_tasks` 或按关键词 `search_tasks`
  重新定位即可。
- 链路不明确：问人；没人能回答时，`update_task` 设 `status: "blocked"`，并用
  `blockedReason` 写清卡在什么上（只写 summary 不够，缺 reason 会 400）。
- 父任务行上的「卡在 …」指出真正卡住它的任务；点号在该行里，直接据此推进。
- 工具失败会作为 `isError: true` 的内容返回 —— 读它返回的文本。
- 每次调用保持简短；这个数据库和 Web UI、其他 worker 共用。
- 读源码先定位：>20KB 的文件不要整读——先 grep 符号、函数或章节标题，再
  `read` 带 offset/limit、单次 200 行以内，拿到所需即停。整读的内容会留在你的
  上下文里，之后每一步都重发（同一仓库上多个 worker 会各付一遍）。
- 提交代码时，把任务的点号编号写进 commit 标题末尾：`feat(today): 加粗计划行 (1.8.1)`；
  模板 `<type>(<scope>): <祈使句标题> (<点号编号>)`。点号编号是把 commit 和任务树
  对上的唯一把手，裸标题对不上。
