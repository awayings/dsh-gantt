# Work-mode context

A work-mode conversation is a task's content-dedicated main conversation. Three
things put the task in front of the model, and one client-side editor lets the
user add instructions without editing the plugin:

| Surface | Runtime name / entry | Rendered by | Read from |
| --- | --- | --- | --- |
| Static protocol section | `gantt:protocol`, order `700` | `PROTOCOL_SECTION` (`src/host/prompt.js`) | constant text |
| Dynamic focus context | `gantt:focus`, order `530` | `renderFocusContext` (`src/host/prompt.js`) | `focus`, `tasks`, `task_events`, `knowledge_entries` |
| `gantt_context` tool result | assistant tool | `contextMarkdown` (`src/host/tool-views.js`) | same tables, plus the tree stats |
| Workbench prompt editor | client panel | `GanttWorkbench` (`src/client/pages/workbench.js`) | user input |

The host contributes the first two through the optional `systemPrompt` service:
`installPrompt` registers the static section and a dynamic context whose text is
a function of the calling conversation's id. The tool result is assembled only
when the model calls `gantt_context`. The editor is a client surface: its text
is sent as an ordinary user message to the dedicated conversation, so it is not
part of the system prompt and cannot change the renderers below.

## Static protocol section

`PROTOCOL_SECTION` is a constant. It carries the two flow policies: how a
no-focus conversation opens — one `gantt_suggest_landing` call returns the
landing decision (with compact candidate contexts when not decisive) plus the
first-level overview, and the focus state is read off the injected
`甘特图聚焦上下文` block instead of probed — and how a
conversation with a focus (or task mapping) closes a round: one Gantt write
call plus the short status mapping (`done` / partial → update + decompose /
`blocked` + `blockedReason` / `waiting`). Detailed tool semantics stay in the
tool descriptions, which are fetched on demand through `toolbox`; the
explanation of the injected focus context stays with the workspace instructions
rather than being repeated here. It carries no task data, so it never
invalidates the prompt cache.

## Dynamic focus context

`renderFocusContext(store, sessionId)` returns `''` when the conversation has no
focus — DSH then materializes no snapshot. With a focus it emits:

```
# 甘特图聚焦上下文
## 聚焦任务链路（从支线根到聚焦任务）
- {ref} {title}（{kind} · {status} · 当前聚焦）
    完成标准：{doneWhen}
## 当前聚焦任务（拆解对象）
- 点号 id：{ref}
- 内部 id：{id}
- 标题：{title}
- 描述：{description}            ← omitted entirely when empty
- 层级：第 {depth} 层
- 状态：{status}
- 进度：{progress}%
- 卡在 {number}：{title}（{reason}）   ← only when blockedBy is set
- 操作人：{name}                  ← omitted when empty
- 完成标准：{doneWhen | （未填写）}
- 链接：                          ← block omitted when empty
  - {type}：{ref}（{label}）
- 汇报结果：{report | 800 code points then …（完整汇报见任务上下文）}   ← omitted when empty
- 直接子任务：... | 无
## 相关任务知识（随聚焦自动注入）
> 以下条目按当前聚焦任务、其上级链路与标签从知识库带出；与本轮无关时忽略。
- [{kind}] {title}（任务 {ref} · {YYYY-MM-DD}）
  {content | 240 code points then …}
## 任务轨迹（会话与轮次）
- {action} · 会话 {label} · 第 {turn} 轮 · {at}：{detail}
```

The whole block is capped at 6000 code points (the owner-confirmed 6000-token
budget, counted one code point per unit as a conservative proxy). When the full
render exceeds the cap, priority is: focus detail and ancestor chain, the
bounded knowledge section, the recent trajectory, then the direct-child list.
The child list is trimmed first and names the omitted count
(`…另有 N 个直接子任务，完整列表见 gantt_context`); a trimmed block ends with
`> 聚焦块已按 6000 字符预算裁剪；完整上下文用 gantt_context 读取。`. An oversized
description is clipped before the other focus fields; the untrimmed detail and
the full child list remain available through `gantt_context`.

The chain section repeats each ancestor's `doneWhen` under its row and marks the
focused row with `当前聚焦`; it is built by walking `parentId` up to the root
(`renderFocusChain` in `src/host/tree/chain.js`) and stops on a parent cycle.

### Focus detail fields

| Line | Source | Rendering rule |
| --- | --- | --- |
| 点号 id | `focus.ref || focus.number` | `ref` wins; the dotted number is the fallback |
| 内部 id | `focus.id` | raw UUID |
| 标题 | `focus.title` | as stored |
| 描述 | `focus.description` | omitted when empty; a multi-line value continues under the item with two leading spaces per line |
| 层级 | `depthOf(tasks, focus.id)` | root counts as depth 1 |
| 状态 | `focus.status` | `STATUS_LABELS` (`waiting` reads 等验证); unknown vocabulary falls back to the raw value |
| 进度 | `focus.progress` | integer percent; `task-context.js` suppresses it in the detail block because its field block already carries it |
| 卡在 … | `focus.blockedBy` | omitted when null; a blocked leaf names itself, a rolled-up blocked parent names the blocking leaf; an empty reason omits the brackets |
| 完成标准 | `focus.doneWhen` | `（未填写）` when empty |
| 链接 | `focus.links` | block omitted when empty; one indented `type：ref（label）` row per link; suppressed in `task-context.js`, which renders them in its field block |
| 汇报结果 | `focus.report` | omitted when empty; truncated at 800 code points with `…（完整汇报见任务上下文）`; suppressed in `task-context.js`, which prints the full report under `## 汇报结果` |
| 直接子任务 | `focus.children` | one indented row per child with its `ref`/number, title, and optional `doneWhen` |

### Injected knowledge

A conversation that reaches a task also receives what the knowledge table already
knows about it — this is the event-triggered half of the store: the directory the
conversation runs in says nothing, the focused task says everything.

`knowledgeForFocus` (`src/host/store/knowledge.js`) reads the chain from the
focused task outward: the entries linked to the task itself, then to its nearest
ancestor, and finally any unlinked entry sharing a tag with the chain. Nearest
first is the rule — the more specific the task, the more specific the knowledge.
The scan reuses `queryKnowledge`, so validation, ordering, and the query limit
stay in one place; the tag pass is a single newest-`MAX_QUERY_LIMIT` scan and is
skipped when the chain carries no tags.

The block is omitted entirely when nothing matches, so a conversation whose focus
has no knowledge keeps a byte-identical snapshot. When it renders, it is bounded
three ways: at most five entries, 240 code points per body, and 1200 characters
for the whole block — knowledge is background and must not crowd out the task
itself. Entries read `标签匹配` when they are unlinked, and a linked entry always
names the task it hangs on (a deleted task unlinks its entries instead of
removing them). A failing read yields no block and never fails prompt assembly.

### Trajectory section

`store.trajectory({ taskId, limit: 5 })` reads the newest `task_events` rows for
the focused task; `renderTrajectory` maps the action vocabulary to labels,
resolves the session label, and appends the event detail. An empty list renders
`（暂无会话记录）`. The `gantt_context` tool uses the same renderer with
`limit: 8` and also resolves session titles. Events are the only place a
timestamp appears; nothing renders the current time.

### Data sources

| Data | Read through | Notes |
| --- | --- | --- |
| Focused task id | `store.focusOf(sessionId)` | per-conversation `focus` row; `null` when unset |
| Task tree | `store.tree()` / `store.snapshot().tasks` | `TreeTaskNode[]` built at read time; dotted numbers, rollups, and stats are never stored |
| Trajectory | `store.trajectory({ taskId, limit })` | append-only `task_events`, newest first |
| Work conversation | `work_sessions` mapping | not rendered here; it is what makes the conversation the task's dedicated one |

Rendering helpers live in `src/host/tree/chain.js`: `findFocus`, `depthOf`,
`renderFocusChain`, `renderFocusDetail`, `renderTrajectory`, plus the
`STATUS_LABELS`, `KIND_LABELS`, and `ACTION_LABELS` dictionaries. The assembly
functions are `renderFocusContext` (`src/host/prompt.js`) and
`contextMarkdown` (`src/host/tool-views.js`). Both render the same chain and detail,
so a field added to `renderFocusDetail` appears in the runtime context and in
the tool result at once.

Because DSH appends a runtime-context snapshot only when the rendered text
changes, the rendered text must stay deterministic: derive it from the tree, the
focus row, and recorded events only. Current time, random ordering, or
request-scoped data would churn the prompt and break the cache prefix.

## `gantt_context` result

`contextMarkdown` adds a one-line stats header (`# 甘特图任务上下文（今天 …）`,
task counts) before the chain, detail, and trajectory. Without a focus it falls
back to `## 当前会话没有聚焦任务` plus the one-level whole-tree overview
(`GanttStore.treeOverview()`, rendered by `renderTreeOverview` in
`src/host/tree/overview.js`): every root with its child count and an
in-progress/overdue tally of those children (`· 12 个子任务（3 进行中 · 4 逾期）`),
so the default view stays six rows on a 155-task tree instead of fifty-three.
Passing `id` (internal id, point number, or ref) renders the one level below
that parent instead, so a conversation without a task still gets the whole
picture and can walk down level by level. The MCP `get_tree_overview` keeps
both levels (`treeOverview(parentId, 2)`), because a worker without the Gantt
panel has no other overview. The tool is the fallback for models that need the current
state mid-round; the runtime context is the always-present snapshot. A
no-focus conversation with new work does not start here: one
`gantt_suggest_landing` call returns the decision, candidate contexts for a
non-decisive result, and this same overview together (see
[landing-attribution.md](landing-attribution.md)).

## `get_task_context` result

External coding tools pull context by task id instead of via a conversation:
`GanttStore.taskContext(taskId)` calls `renderTaskContext(tasks, task, events)`
in `src/host/tree/task-context.js`. It reuses the same `renderFocusChain`,
`renderFocusDetail`, and `renderTrajectory` renderers, so a field added to the
focus detail also appears here.

The output starts with `# 任务上下文：{ref|number} {title}（{kind}）`, then one
line per populated field (status, progress, the `卡在 …` line for a blocked
task, operator, completer, description, doneWhen, dates, category, estimate,
landing, inspiration, dependency, and the link list; empty optional fields add no
line). It continues with:

```
## 任务链路（从支线根到当前任务）
## 当前任务
## 汇报结果          ← only when the task carries a report
## 任务轨迹          ← newest 8 events; （暂无会话记录） when empty
```

The renderer is pure: it reads the tree, the task row, and recorded events, and
never the current time. The HTTP route `GET /api/gantt/task/context` adds the
compact task object beside the markdown, and the MCP tool
`get_task_context` returns `{ok, taskId, markdown, chars}`. Unlike
`gantt_context`, there is no fallback to the whole tree: the caller must name a
task, and an unknown id is a `404`/isError.

## Workbench task view

The task view in the workbench (both the in-page panel and the right-rail tab)
opens with the bound conversation and its actions, then the task's markdown
`description` in a fixed-height scrollable preview (`renderMarkdown` in
`src/client/markdown.js`; an empty description shows a localized hint), the
read-only write-back rows (operator, completer, report), and the trajectory.

## Workbench prompt editor

The task view in the workbench (both the in-page panel and the right-rail tab)
has an optional instructions editor (`textarea[data-field="prompt"]`) above its
action buttons. The buttons build one user message each:

| Button | Message | Conversation |
| --- | --- | --- |
| Execute | `workbench.prompt.execute` + blank line + editor text | bound, or created with `openWorkTask(open: false)` |
| Decompose | `workbench.prompt.decompose` + blank line + editor text | same |
| Send | editor text alone; disabled while blank | same |

A blank or whitespace-only editor keeps the fixed base prompt byte-identical to
the pre-editor behavior. The fixed prompts are localization keys in
`src/client/i18n/en.js` and `src/client/i18n/zh.js`, so they follow the UI
locale; the editor text is appended verbatim (trimmed). Every entry reuses the
same path: resolve or create the dedicated conversation, queue the message
through `sendWorkPrompt`, hand the conversation to a new window through
`session-window.js` (falling back to the current window), and refresh the
trajectory once the message is accepted. A successful send clears the editor; a
failure keeps the text so the user can retry.

Resolving the conversation is never a plain read of the panel state: all three
entries call `openWorkTask(open: false)` even when the panel already shows a
bound conversation. That helper re-reads the task ⇄ conversation mapping and,
for an existing conversation, posts `api/gantt/focus/set` before returning, so
the conversation's focus points at the task the user clicked before the prompt
is queued. The first runtime-context snapshot of the new turn is therefore built
from that task. Skipping the refresh and sending to the already-bound
conversation directly leaves its focus on the task it saw last, and the model
keeps working on the wrong task.

The editor is deliberately client-side: the model receives the composed text as
a normal user message, and the host never stores it. That keeps the system
prompt and the tool contract unchanged. The window that consumes the per-window
handoff clears the shared `localStorage` fallback, so the opener cannot be
navigated away later when its plugin entry is replaced by a client rebuild.

The workbench lives beside a global `main` panel whose selection the shell keeps
in memory. A client reload (a rebuilt `lib/client.js` replaced by client-hmr, or
a browser reload) would drop the Gantt page back to the conversation;
`src/client/panel-session.js` remembers the selected page per tab and re-selects
it after the plugin applies again (see
[development.md](development.md#active-main-panel-across-client-reloads)).

## Adding a context field

Follow these rules so a new field reaches every surface consistently:

1. **Store it first, or derive it.** Persisted fields need a `tasks` column (and
   a schema migration in `src/host/store/db.js`), inclusion in `TASK_COLUMNS`
   (`src/host/store/tasks.js`), and a `TreeTask` property in
   `src/host/tree/build.js`. Values that can be computed — numbers, rollups,
   labels — stay derived at read time; never persist them.
2. **Choose one surface.** Ancestor rows belong in `renderFocusChain`; fields of
   the focused task belong in `renderFocusDetail`; anything pulled from another
   table belongs in its own bounded renderer (`renderKnowledgeContext`), because
   a cross-table read must never be able to grow the snapshot without a cap. Do not repeat the same field
   in both: the runtime context is re-sent on every snapshot change and should
   stay compact.
3. **Rendering rules.** Empty optional values must omit their whole line (no
   dangling `- 描述：` and no blank line); multi-line text continues under its
   list item, indented two spaces per extra line; render through an existing
   label dictionary where there is one.
4. **Keep it deterministic.** No current time, no iteration over unordered
   maps, no request-scoped values in the rendered text (see the snapshot note
   above).
5. **Test both branches.** `tests/host/chain.spec.js` covers the renderer,
   including the empty-value case; `tests/host/prompt.spec.js` covers the
   assembled runtime context through a real store. If the field also changes the
   tool result, assert it there once and rely on the shared renderer elsewhere.
6. **Document it.** Update this file's field table and, when the public contract
   changes, the `gantt_context` paragraph in [tools.md](tools.md#gantt_context) and
   the summary in
   [personal-task-system.md](personal-task-system.md#task-trajectory-and-protocol-context).
   English only, links kept valid.

## Verification

```sh
pnpm run static                          # lint + typecheck
pnpm exec vitest run tests/host/chain.spec.js tests/host/prompt.spec.js
pnpm exec vitest run tests/client/workbench-prompt.spec.js
pnpm run test                            # host + client suites
pnpm run e2e                             # rebuilds lib/client.js, then real HTTP/SQLite
```

Coverage floors are 90% per file (statements, branches, functions, lines) for
`src/host/**`, `src/shared/**` and `src/client/**` (`vitest.config.ts`).
