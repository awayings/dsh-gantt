# Assistant tools

The host registers **fifteen** model-facing tools on the DSH **tools service**
for every conversation. The tools are global in the same sense as the task
tree: one shared SQLite store, with the conversation's focus read per
conversation. The plugin never calls an LLM itself; the normal DSH model
calls these tools and every write goes through the store's validation and
transaction path.

This page is the reference for the tool surface: inventory, arguments,
returns, the round-closing protocol, and the closed loops that connect the
tools. HTTP routes are in [api.md](api.md); the external worker surface is in
[mcp.md](mcp.md) and [worker-flow.md](worker-flow.md).

Global registration does not mean always resident. A profile's toolbox layer
may defer the schemas until the model asks for them; the standard deployment's
`dsh-lazy-tools` keeps the `gantt` group lazy, so a conversation fetches a
tool's schema through `toolbox` before calling it. The plugin owns
registration only; whether a schema is eager is profile configuration.

## Inventory

Registration order is the order below: the eight task-tree tools, then the
knowledge quartet, then the plan tool, then the delegation pair.

| # | Tool | Group | Mode |
| --- | --- | --- | --- |
| 1 | `gantt_context` | task tree | read |
| 2 | `gantt_search` | task tree | read |
| 3 | `gantt_suggest_landing` | task tree | read |
| 4 | `gantt_create_task` | task tree | write |
| 5 | `gantt_update_task` | task tree | write (fields or trajectory only) |
| 6 | `gantt_decompose` | task tree | write |
| 7 | `gantt_delete_task` | task tree | write (destructive) |
| 8 | `gantt_batch` | task tree | write (atomic multi-write) |
| 9 | `gantt_knowledge_save` | knowledge | write (dispatch preset only) |
| 10 | `gantt_knowledge_suggest` | knowledge | write (pending confirmation) |
| 11 | `gantt_knowledge_query` | knowledge | read |
| 12 | `gantt_knowledge_delete` | knowledge | write (destructive) |
| 13 | `gantt_plan` | plan | write |
| 14 | `gantt_agents` | delegation | read |
| 15 | `gantt_delegate` | delegation | write (launch) |

Four nearby surfaces are **not** part of these fifteen:

- `gantt_execute` is the DSH subagent plugin's alias configured inside the
  `gantt-long-run` preset (`toolName: gantt_execute`); the Gantt plugin does not
  register it. It is the preset's local execution path.
- `gantt-dispatch-flow` is a bundled skill registered only in the
  `gantt-long-run` preset.
- `gantt:protocol` and `gantt:focus` are prompt contributions, not tools.
- The `gantt-mcp` server exposes its own thirteen tools to external workers
  ([mcp.md](mcp.md)); those names have no `gantt_` prefix and are not registered
  on the DSH tools service.

## Common conventions

- **Task references.** Every task-addressed tool accepts the internal task id,
  the external `ref` (for example `node:1.8.1` or `track:1`), or the rendered
  dotted number (`1.1.1`). An unusable reference is a `400`; a reference that
  matches no task is a `404`.
- **Conversation identity and focus.** The calling conversation id and turn
  come from the tool execution context, never from an argument. The focus row
  keyed by that session id is what `gantt_context` and omitted-id writes
  resolve. The tools cannot set or clear focus: the right-rail Gantt tab or
  `POST /api/gantt/focus/set` does that. A tool can still work on any explicit
  id without changing the focus.
- **Returns.** Read tools return `{ ok: true, markdown: string }`; write tools
  return `{ ok: true, message: string }`. The text is the model-facing result.
  Labels such as `1.1.1.2` in that text are accepted by the next tool call.
- **Errors.** Validation failures keep the store's `GanttError` and are
  surfaced to the model by DSH; they are not HTTP responses. Examples are a
  missing id, a blocked status without `blockedReason`, or an ambiguous landing.
- **Status vocabulary.** `todo`, `in_progress`, `waiting`, `blocked`, `done`,
  `cancelled`. `blocked` requires `blockedReason` in the same write and clears
  it on leaving `blocked`. `waiting` means work is done and only verification
  or a scheduled moment remains; it is not overdue.
- **Provenance.** A write appends `task_events` with the DSH session id, turn,
  action, and optional `summary`. Knowledge entries store their writing
  session/turn on the entry instead of in `task_events`. The focus prompt and
  `gantt_context` both show recent trajectory events.
- **No approval prompt.** These tools perform ordinary SQLite store calls, not
  shell work, so they do not require tool approval. `gantt_plan` with
  `action: "import"` additionally reads the tracker markdown directory, as the
  HTTP import route does; the store is still the guard for the resulting writes.
- **Optional service.** If the host has no tools service, registration is a
  no-op and the rest of the plugin keeps working.

## Task-tree tools

### `gantt_context`

Read the task context for the calling conversation.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `full` | no | Force a full re-read; without it an unchanged default context returns a one-line "unchanged" result |
| `id` | no | Parent to drill into: internal id, `ref`, or dotted number; returns the next level below that parent |
| `view` | no | Read another read-only view: `brief`, `day`, `export`, `health`, or `timeline` |
| `date` | no | `YYYY-MM-DD` for `brief`, `day`, and `export`; defaults to today |
| `days` | no | 1–365 for `health` (default 30) and `timeline` (default 90) |
| `root` | no | Root task for `export` (internal id, `ref`, or dotted number) |
| `limit` | no | Character limit for `export`, 1000–60000 (default 12000) |

Returns `{ ok: true, markdown: string }`. With a focus, the result contains the
chain from the track root to the focused task, the focus detail (description,
depth, status, progress, links, blocked/operator fields when present), its
direct children, and the task's recent trajectory. With no focus it falls back
to the one-level whole-tree overview; `id` makes the default read a drill-down.
The focus state itself is not probed by this tool: the system prompt carries
`甘特图聚焦上下文` exactly when the conversation has a focus. A drill-down call
always renders fresh; the unchanged shortcut only covers the default context.
For the landing decision on new work, use
`gantt_suggest_landing`.

With `view`, the same tool reads the other views the HTTP routes expose:

| View | Reads |
| --- | --- |
| `brief` | The daily 该动 brief for `date`: windows, picks, track roles, and notes |
| `day` | The day plan bundle for `date`: day metadata, plan blocks, task window, integrity warnings, and brief windows |
| `export` | The stable markdown context export (unified tree plus one day plan), optionally rooted and limited |
| `health` | The plugin usage health report: tree quality, landing classification, context loading, tools, alerts, and sessions |
| `timeline` | The metric timeline: recent-day metric table, latest values, and version/commit/task-completion markers |

These views are read-only and record a `context` usage event with the view name
as the result; the focus/overview caching shortcut does not apply to them.

### `gantt_search`

Search the task tree by keyword and/or completion window (read-only).

| Parameter | Required | Meaning |
| --- | --- | --- |
| `q` | no* | Keyword, trimmed 1–200 characters; case-insensitive substring over title, description, and `doneWhen` across every track, depth, and status |
| `completedSince`, `completedUntil` | no* | Inclusive `YYYY-MM-DD` bounds in the task-day zone; the inclusive span is capped at 366 days |
| `status` | no | Current task status filter |
| `limit` | no | 1–100, default 20 |

At least one of `q` or a completion bound is required. With only `q`, each hit
carries its dotted number, matched fields, and ancestor chain. With a
completion bound, each row is a task with a `complete` event in the window,
deduplicated to its latest completion with the in-window count, newest first,
and includes the completion time, session/turn, evidence, and ancestor chain.
`q`, `status`, and the window intersect before `limit`. The call records a
usage event; it does not write the task tree.

### `gantt_suggest_landing`

Score where one piece of new work attaches (read-only, no task write).

| Parameter | Required | Meaning |
| --- | --- | --- |
| `title` | yes | One-line title; its words drive scoring |
| `doneWhen`, `description` | no | Their words join scoring at full weight |
| `inspiration` | no | Source quote; joins scoring at half weight |

Returns `{ ok: true, markdown: string }`: the decision (near-duplicate, child,
sibling, scattered line, orphan, or ambiguous), the suggested container and
reason, and, when not decisive, up to three candidates with the exact
`parent`/`id` re-call shape. When a non-decisive decision carries candidates,
each candidate is followed by a compact task context: label and title,
ancestor chain, status/progress/dates, completion standard, a description
excerpt, direct child count and a few child titles, and the recent trajectory.
Each candidate block is capped at 800 code points and the whole candidate
section at 2400; a truncated block names its id and points at
`gantt_context { id }` for the full detail. Decisive results add no candidate
context. In a no-focus conversation the result also appends the one-level
whole-tree overview, so one call gives both the landing advice and the tree
shape.

### `gantt_create_task`

Create a task; this is the assistant surface's only creation entry.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `parent` | no | Parent container; the new task becomes its last child |
| `id` | no | Reference task; the new task becomes its last sibling; omitted with no parent means the focused task as reference, else the landing classifier |
| `title` | yes | 1–200 characters |
| `doneWhen` | no | Verifiable completion standard; omit it with `inspiration` to record an unshaped idea |
| `description` | no | Optional note |
| `summary` | no | Creation rationale; recorded as the trajectory event detail when given |
| `status` | no | Default `todo`; one of the status vocabulary values |
| `progress` | no | 0–100; defaults from the status when omitted |
| `blockedReason` | no | Required when `status` is `blocked`, at most 500 characters |
| `startDate`, `endDate` | no | `YYYY-MM-DD`; the tool defaults them when omitted |
| `tags`, `links` | no | Full metadata arrays, at most 20 entries each; `links` items are `{ type, ref, label? }` with `type` in `memory`, `file`, `url`, `task`, `note` |
| `lane`, `dep`, `landing`, `estimate`, `category`, `inspiration` | no | Full metadata strings; `inspiration` keeps the source words of an unshaped idea |

Returns `{ ok: true, message: string }` with the created task's label. With no
`parent`, no `id`, and no focus, the landing classifier scores the whole tree:
a decisive landing writes directly with its reason, a near-duplicate is
refused with a `409` pointing at the covering task, and anything else refuses
the write with up to three candidates. The call records a `create` event on
the new task and, for a conversation-driven write, a `track` event on the
reference or landing container. With `inspiration` set and no `doneWhen`, the
same call records an unshaped idea: the trimmed source words stay in
`inspiration`, the completion standard stays empty, and the dates are
placeholders until a later `gantt_update_task` shapes the idea.

### `gantt_decompose`

Create children under one task in one atomic transaction.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Parent task: internal id, `ref`, or dotted number |
| `planDate` | no | `YYYY-MM-DD`; only a default for the children's start/end dates |
| `summary` | no | Short note stored as the event detail |
| `children` | yes | 1–100 child objects |
| `children[].title` | yes | 1–200 characters |
| `children[].doneWhen` | yes | Verifiable completion standard |
| `children[].description` | no | Markdown or plain text, up to 4000 characters, trimmed |
| `children[].progress` | no | 0–100; defaults from the status when omitted |
| `children[].startDate`, `children[].endDate` | no | `YYYY-MM-DD`; default from `planDate` or the parent |
| `children[].tags`, `children[].links` | no | Optional metadata arrays, at most 20 entries each |
| `children[].lane`, `dep`, `landing`, `estimate`, `category`, `inspiration` | no | Optional metadata strings |
| `children[].status` | no | Default `todo`; one of the status vocabulary values |
| `children[].blockedReason` | no | Required when that child's status is `blocked` |

Returns `{ ok: true, message: string }` listing the created children with their
labels and `doneWhen`. It records a `decompose` event on the parent and a
`create` event on each child. Nesting depth is unlimited; the parent must
already exist. The parent's status, progress, and dates roll up from its
children; do not hand-update those derived fields after decomposing.

### `gantt_update_task`

Update one task's fields and status.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `id` | with task fields | Task: internal id, `ref`, or dotted number; required whenever any task field or `moveTo` is present, optional for a summary-only call |
| `status` | no | New status; `blocked` requires `blockedReason` in the same write |
| `progress` | no | 0–100 |
| `blockedReason` | no | Why the task is blocked (at most 500 characters); kept while blocked and cleared on leaving `blocked` |
| `title` | no | New title |
| `description` | no | Up to 4000 characters; an empty string clears it |
| `doneWhen` | no | New completion standard |
| `startDate`, `endDate` | no | `YYYY-MM-DD`; the resulting pair must not be inverted |
| `tags`, `links` | no | Full metadata arrays; an empty array clears the field |
| `lane`, `dep`, `landing`, `estimate`, `category`, `inspiration` | no | Full metadata strings; an empty string clears the field |
| `moveTo` | no | New parent container; the task becomes its last child and takes a new permanent slot under it |
| `summary` | no | Event detail: completion evidence or update note; a non-blank summary alone is a trajectory-only round closing |

Returns `{ ok: true, message: string }` with the task's label, title, status,
and progress. A transition into `done` records `complete`; other changes record
`update`. Marking `blocked` needs `blockedReason` in the same call.

With no task field and no `moveTo`, an optional `id` and non-blank `summary`
record the round as a `track` event without changing the tree: `id` names the
task, otherwise the focused task is used, and with no focus the summary is
scored against the whole tree. A non-decisive no-focus decision refuses with
up to three candidates; re-call with a candidate id or use `gantt_create_task`
for new work.

`moveTo` is the landing-correction path.

When a task has children, `status`, `progress`, `startDate`, and `endDate` are
derived from those children at read time. Updating those fields on the parent
does not change what the tree shows; update the child task instead. The
parent's own event detail can still be recorded with `summary`.

### `gantt_batch`

Run several task-tree writes in one atomic call.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `operations` | yes | 1–20 operation objects, executed in order |
| `operations[].op` | yes | One of `update`, `create`, `decompose` |
| `operations[].<field>` | no | The same fields as the matching single-task tool, placed directly on the operation; required fields are validated by that handler |

Returns one `{ ok: true, message: string }` that lists each operation's result.
All operations run inside one SQLite transaction: if any operation fails, its
error is returned with the failing index and every earlier write and telemetry
row from the batch is rolled back. An operation's `op` selects the handler, so
`update` accepts the `gantt_update_task` fields, `create` the
`gantt_create_task` fields, and so on; `moveTo`, `planDate`, and `children`
belong directly on the operation that uses them. Unknown or invalid operations
are rejected before any write.

Use the batch when one round has several independent writes (child progress
updates, a sibling create, a decompose, or a summary-only update). An
`update` operation may carry only `summary` to record a track event, and a
`create` operation may carry `inspiration` without `doneWhen` to record an
unshaped idea. It is not
a replacement for reads: use `gantt_context` / `gantt_search` for that.
Deletion is deliberately excluded; keep it on `gantt_delete_task` where the
destructive action stays explicit. A task created inside the batch gets its
label only in the batch result, so a later operation in the same batch cannot
address that new task by its generated label.

### `gantt_delete_task`

Delete one task and all of its descendants.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Task: internal id, `ref`, or dotted number |

Returns `{ ok: true, message: string }` with the deleted task's label, title,
and the number of removed tasks. The deletion is permanent; linked knowledge
entries are unlinked rather than deleted, and a surviving parent records a
`track` event with the session/turn. Use it only when the user explicitly asks
to remove the task.

### Trajectory-only closing

A round that reviewed, answered, or searched without changing the tree closes
with `gantt_update_task { id?, summary }`: only a non-blank `summary` (and
optionally `id`), no task field and no `moveTo`. It records a `track` event on
the explicit task, the focused task, or the best-matching task chosen by the
no-focus landing classifier; an ambiguous no-focus summary is refused with
candidates.

## Knowledge tools

The knowledge quartet shares the same host tools service as the task tree and
uses the same SQLite database. Confirmed entries live in `knowledge_entries`;
deleting a linked task clears the link rather than deleting the lesson.
Ordinary conversations never create or replace entries directly: `gantt_knowledge_save`
returns a `400` there, and they submit through `gantt_knowledge_suggest`
instead. Suggestions wait in `knowledge_suggestions` until the user confirms
or discards them on the Gantt page's **Pending knowledge** dialog or through
the three HTTP routes in [api.md](api.md). The queue keeps at most 20 pending
suggestions, expires unconfirmed ones after 14 days, and prunes expired and
excess rows on every list or add. Pending suggestions are neither injected
into focus context nor returned by `gantt_knowledge_query`.

### `gantt_knowledge_save`

Write or replace one task-judgment knowledge entry immediately. This is the
`gantt-long-run` dispatch preset's direct path; an ordinary conversation's
call is refused with a pointer to `gantt_knowledge_suggest`. Calls without a
conversation (manual harnesses) keep the direct write.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `id` | no | Existing entry id to replace as a whole; omitted creates a new entry |
| `kind` | no | Default `lesson`; `lesson`, `feedback`, or `note` |
| `title` | yes | One-line title |
| `content` | yes | Body: decision basis, feedback, experience, or lesson; up to 4000 characters |
| `taskId` | no | Linked landing task: internal id, `ref`, or dotted number |
| `tags` | no | Up to 20 tags |

Returns `{ ok: true, message: string }`. The writing session and turn are
stored on the entry. User-confirmed ownership maps and fixed landing rules
belong here with the landing task id.

### `gantt_knowledge_suggest`

Submit one task-judgment knowledge entry for user confirmation.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `kind` | no | Default `lesson`; `lesson`, `feedback`, or `note` |
| `title` | yes | One-line title |
| `content` | yes | Body: decision basis, feedback, experience, or lesson; up to 4000 characters |
| `taskId` | no | Linked landing task: internal id, `ref`, or dotted number |
| `tags` | no | Up to 20 tags |

Returns `{ ok: true, message: string }` with the suggestion id and the queue's
current count, limit, and TTL. The writing session and turn stay on the
pending row and move to the confirmed entry on acceptance. An identical
pending suggestion refreshes its expiry instead of creating a duplicate.
Nothing enters `knowledge_entries` until the user clicks **Confirm**.

### `gantt_knowledge_query`

Query past task judgments and lessons.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `query` | no | Keyword over title and content |
| `taskId` | no | Only entries linked to this task |
| `kind` | no | `lesson`, `feedback`, or `note` |
| `tag` | no | Restrict to an exact tag |
| `limit` | no | 1–50, default 8 |

Returns `{ ok: true, markdown: string }`, newest first, with each entry's id,
linked task, date, tags, kind, and a 240-code-point content excerpt. It is the
explicit read half of the knowledge loop; linked entries are also injected
automatically into a focused conversation's prompt. Only confirmed entries are
visible here.

### `gantt_knowledge_delete`

Delete one confirmed knowledge entry by id.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Entry id returned by `gantt_knowledge_query` |

Returns `{ ok: true, message: string }` naming the removed entry. The deletion
is permanent and does not touch the linked task or pending suggestions. Unlike
creation/replacement, deletion is available to ordinary conversations as well
as the dispatch preset; query the entry first to confirm its id.

## Plan tool

The plan tool is the write half of the day-plan surface. The read half (daily
brief, day plan, context export) is available through `gantt_context` views;
`gantt_plan` only changes plan blocks and imports the tracker.

### `gantt_plan`

| Parameter | Required | Meaning |
| --- | --- | --- |
| `action` | yes | `status` sets one plan block's status/notes; `import` imports the tracker markdown |
| `id` | for `status` | Plan block id, taken from a `gantt_context { view: "day" }` block line |
| `status` | for `status` | `todo`, `in_progress`, `done`, or `skipped` |
| `notes` | no | Block notes, at most 500 characters |
| `dir` | no | Absolute tracker directory for `import`; defaults to `DSH_GANTT_TRACKER_DIR` or the documented tracker directory |
| `year` | no | Plan year for `import`, 1970–9999 |

Returns `{ ok: true, message: string }`. `status` updates the block in place;
`import` re-reads the tracker markdown, syncs the imported task snapshot, and
rewrites the schedule blocks. The import can replace the imported plan, so use
it only when the user asks to re-import the tracker; manual tasks are not
removed by the tracker sync.

## Delegation tools

The delegation pair lists the shared agent registry and launches a remote
worker. The remote worker reports completion through the gantt MCP surface,
not through the return value of `gantt_delegate`.

### `gantt_agents`

List registered agents and their dispatch eligibility.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `q` | no | Keyword over name, role, description, and details |
| `limit` | no | 1–100, default 20 |

Returns `{ ok: true, markdown: string }` with each agent's name, type, role,
description, capabilities, endpoint-scheme dispatch summary, and details.
Local-registry nodes are shown as `local://` entries and are directed to
`gantt_execute` instead of remote dispatch. An empty registry returns a short
instruction to register an agent through the gantt MCP surface.

### `gantt_delegate`

Delegate a task to a registered remote agent.

| Parameter | Required | Meaning |
| --- | --- | --- |
| `id` | no | Task: internal id, `ref`, or dotted number; omitted means the focused task |
| `agent` | yes | Exact registered agent name from `gantt_agents` |
| `goal` | no | Default `execute`; `execute` runs the work, `decompose` asks for a decomposition only |
| `note` | no | Extra instruction for the worker, at most 500 characters |

Returns `{ ok: true, message: string }` after the transport's launch
acknowledgement. It builds a self-contained brief (task label, title,
`doneWhen`, description, goal, and report instructions), claims the operator
when none is set, records a `delegated` trajectory event, and arms a dispatch
notice. The current transport table supports SSH registrations; a local
`local://` endpoint is refused with the `gantt_execute` route, and an unknown
scheme or missing dispatch command fails with the supported options named.
Daemon transport is planned. The tool returns at launch; it does not wait for
the worker's report and does not poll.

## Closed loops and standard flows

Closed here means the supported lifecycle has no dangling tool result: every
write returns a label accepted by the next read or write, and every read that
the protocol depends on has a concrete follow-up. It does not mean these
fifteen tools mirror every HTTP or MCP operation — the boundary is listed
below.

### New work with no focus

```text
gantt_knowledge_query (prior judgments, when useful)
        │
        ▼
        gantt_suggest_landing { title, doneWhen?, description?, inspiration? }
        │  decision + first-level overview
        ├─ decisive child ──────────────▶ gantt_create_task { parent, ... }
        ├─ decisive sibling ────────────▶ gantt_create_task { id: reference, ... }
        ├─ near-duplicate ──────────────▶ use the covering task (update / decompose / summary-only update)
        └─ ambiguous / orphan ──────────▶ ask the user, or re-call with a candidate parent/id
                                                  │
                                                  ▼
                                    gantt_knowledge_suggest (the judgment, with taskId)
```

The landing suggestion is read-only. `gantt_create_task` re-runs the
classifier when no explicit `parent` or `id` is given, so a decisive result can
be written without a probe. A non-decisive result's candidates include the
exact explicit shape to use; do not make a second blind attempt. An ordinary
answer that does not touch the tree needs no landing call. For a non-decisive
multi-candidate result the suggestion also carries each candidate's compact
task context; re-call or write from that without a `gantt_context` read, and
use `gantt_context { id }` only when the full detail is needed.

The new task's returned label feeds `gantt_update_task`, `gantt_decompose`,
`gantt_batch`, or `gantt_delegate`. If the conversation should now carry focus context, the
right-rail tab or the focus route must set focus; no tool on this surface sets it
as a side effect.

### A focused round

```text
prompt contains 甘特图聚焦上下文
        │
        ├─ material is sufficient ──▶ act on it
        ├─ more detail needed ──────▶ gantt_context { id } or { full: true }
        └─ remembered term/window ──▶ gantt_search { q | completedSince/Until }
        │
        ▼
exactly one closing write:
  gantt_update_task   advance / complete / block / wait / move
  gantt_decompose     split into children
  gantt_create_task   add a sibling or park an unshaped idea
  gantt_batch         several of the above in one atomic call
  gantt_delete_task   remove a task the user asked to delete
  gantt_update_task { summary }  record the round without a tree write
```

The focused task's ID comes from the injected context. `gantt_decompose`,
and `gantt_delete_task` require an explicit id, and so does `gantt_update_task`
when it carries any task field or `moveTo`; read the focused task's dotted id
from the prompt (or call `gantt_context` if it is not visible). Omitting `id` on
a summary-only `gantt_update_task` records against the focused task; omitting
it on `gantt_create_task` appends a sibling of the focused task. Closing with
a tree write also records provenance; the same round must not end with only
prose.

When a round has more than one write, use one `gantt_batch` rather than several
single-call writes. Its operations are sequential and atomic, and the returned
message carries each operation's label; see [`gantt_batch`](#gantt_batch).

### Completion, blockage, waiting, correction

| Outcome | Tool call | Recorded result |
| --- | --- | --- |
| Done | `gantt_update_task { id, status: "done", summary: "<evidence and verification>" }` | `complete` |
| Partly done | `gantt_decompose { id, summary, children }` for what remains | `decompose`; the parent's status and progress roll up from the children |
| Blocked | `gantt_update_task { id, status: "blocked", blockedReason, summary }` | `update`; the reason is required now and persists while blocked |
| Waiting for verification/time | `gantt_update_task { id, status: "waiting", summary }` | `update` |
| Wrong landing | `gantt_update_task { id, moveTo: "<new parent>", summary }` | `update` plus the move telemetry |
| Delete the task | `gantt_delete_task { id }` | task subtree removed; parent records a `track` event |
| No tree change | `gantt_update_task { summary }` | `track` |
| Recall what finished | `gantt_search { completedSince, completedUntil }` | read-only; use the returned labels for follow-up |

`blocked` and `waiting` are both open states, not terminal failures:
`blocked` needs a concrete reason; `waiting` means work is done and only
verification or timing remains. Re-read with `gantt_context` after a status
change if the conversation needs the updated chain or trajectory.

### Knowledge reuse

```text
gantt_knowledge_query ──▶ decision ──▶ gantt_knowledge_suggest { taskId, ... }
        ▲                                         │
        └──────────── next focus / next query ◀──┘
```

The query side can filter by keyword, linked task, kind, or tag; the save side
can replace a whole entry by its returned id, and `gantt_knowledge_delete`
removes one by id. A linked entry is also pulled
into the focused prompt automatically when the focus task, one of its
ancestors, or a shared tag matches, bounded by the prompt budget. Entries
survive task deletion as unlinked rows. Correcting an entry can also mean
saving a replacement under its id instead of deleting it.

### Plan and reports

```text
gantt_context { view: "day" } ──▶ plan block id ──▶ gantt_plan { action: "status", id, status, notes? }
gantt_context { view: "brief" | "export" | "health" | "timeline" }   read-only
gantt_plan { action: "import", dir?, year? }                         tracker re-import
```

The read views are read-only. `gantt_plan` changes plan blocks or imports the
tracker; neither is a task-tree write, so a focused task round still closes
with one of the task-tree writes or a summary-only `gantt_update_task`.

### Delegation and return path

```text
gantt_agents ──▶ choose agent + capability
                    │
                    ▼
              gantt_delegate { id?, agent, goal?, note? }
                    │ launch ack; operator claimed; notice armed
                    ▼
       remote worker reads/writes through gantt MCP
                    │
                    ├─ report_completion / status write-back
                    ├─ gantt_context shows the resulting task trajectory
                    └─ done/blocked/cancelled can steer a lightweight notice
                               │
                               ▼
                    dispatcher reads context and relays the report
```

`gantt_delegate` is deliberately fire-and-forget: it returns the transport's
launch acknowledgement, not the worker's execution result. The remote worker is
responsible for its own MCP writes. The notice is a wake-up signal containing
the label and status, not the report body; the dispatcher still reads
`gantt_context` and relays the worker's own conclusion. A task returned as
blocked/cancelled because the landing was wrong becomes a new landing
candidate, not a reason to re-delegate blindly.

The local alternative is the `gantt-long-run` preset's `gantt_execute`, which
starts a standard-mode subagent. It is outside the fifteen-tool registration
and has its own completion return path; it is listed here so the two dispatch
paths are not confused. See [long-run-persona.md](long-run-persona.md).

### What the tool surface does not cover

The assistant tools close the task lifecycle and the knowledge, plan, and
delegation loops above. They are intentionally not a full mirror of the HTTP
API or of the MCP worker surface:

| Capability | Where it lives |
| --- | --- |
| Set or clear a conversation's focus | Right-rail Gantt tab, `POST /api/gantt/focus/set` |
| Register/list agents, report a worker completion | HTTP agent routes and MCP tools; `gantt_agents` only lists |
| Review pending knowledge suggestions (accept/discard) | Gantt page **Pending knowledge** dialog and the three `/api/gantt/knowledge/suggestions` routes; no assistant tool accepts or discards a suggestion |
| Register a remote worker or expose the external worker surface | gantt MCP server (thirteen tools) |
| Local standard-mode subagent dispatch | `gantt_execute` inside `gantt-long-run`, not one of these fifteen |

Those boundaries are why the HTTP API still exists alongside the assistant
tools. If a flow needs one of those capabilities, the model should use the
corresponding surface or the user should perform it in the UI rather than
pretend a tool exists.

## Background context

When the host has the optional `systemPrompt` service, the plugin contributes
two prompt pieces so a conversation can follow the same loops without probing:

- a **static section** named `gantt:protocol` at order `700`. It carries the
  no-focus opening rule (one `gantt_suggest_landing` call, with focus state read
  off the injected block rather than probed) and the focused-round closing
  rule (one of `gantt_update_task`, `gantt_decompose`, `gantt_create_task`,
  `gantt_delete_task`, or a summary-only `gantt_update_task`; a text-only ending is not allowed),
  including the status mapping for done, partial, blocked, and waiting;
- a **dynamic runtime context** named `gantt:focus` at order `530`, emitted only
  when the conversation has a focused task. It carries the focused task's
  ancestor chain (ref, title, kind, status, `doneWhen`), the focus detail
  (including description, omitted when empty), linked knowledge entries within
  a bounded budget, and the task's recent trajectory.

The runtime context is a durable context snapshot: DSH appends a new snapshot
only when the rendered text changes, so an unchanged focus keeps the prompt
prefix stable. The focus layout and its data sources are in
[work-context.md](work-context.md); the combined request order is in
[model-context.md](model-context.md). The host declares the `systemPrompt`
dependency lazily through `ctx.inject(['systemPrompt'], …)`; without that
service it contributes no protocol or focus text, and the tools/API keep
working. The optional `tools` service is handled the same way.
