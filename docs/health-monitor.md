# Usage health monitor

The **Health** page (`/api/gantt/health`, sidebar id `health`, main key
`health`) monitors whether the plugin's two model-facing seams work: the landing
classifier that places new work, and the context tools that load the focused
task and its neighbourhood. It also reports the data quality of the task tree
the classifier reads. It reads the append-only `usage_events` table and derives
every number at read time; it never writes the task tree and never calls a model.

## What is recorded

Every assistant tool call in a DSH conversation appends one usage event keyed by
the conversation id and turn (`src/host/telemetry.js`):

| Event | Trigger | Useful fields in `meta` |
| --- | --- | --- |
| `context` | `gantt_context` (focus, overview, drill-down, cached re-read, error, and view reads) | `mode` (the view name for view reads), `cached`, `childCount`, `chars` |
| `classify` | no-focus landing decisions from summary-only `gantt_update_task` and `gantt_create_task`, plus `gantt_suggest_landing` | `purpose` (`write` \| `suggest`), `decision`, `decisive`, `candidates`, `scores`, `createdTaskId` |
| `resolve` | an explicit/focused write that may be the round-two answer to a refused landing | `purpose`, `attachId`, `targetId` |
| `correction` | `gantt_update_task` with `moveTo` | `taskId`, `fromParentId`, `toParentId` |

Rows are written only for calls that carry a DSH agent session id; unit
harnesses and manual invocations are not counted. The table has no foreign key
to `tasks` so aggregates survive task deletion. Events older than the requested
window are excluded by the query (default 30 days, 1–365 days via `?days=`).

The tool surface no longer registers `gantt_track`, `gantt_capture`, or the
`gantt_context { for }` form. Rows recorded before that consolidation may still
carry those retired tool names or `purpose: "context_for"`; they are historical
telemetry, and the health readers and backfill tests keep accepting them so old
logs render and existing fixtures stay compatible.

## Landing classification metrics

- **Classifications** (`attempts`): write-path classifier call count. Read-only
  suggestions from `gantt_suggest_landing` (and historical `context_for` rows)
  are counted separately under **advice**.
- **Unique auto-landing** (`unique`, `uniqueRate`): decisive `child`/`sibling`
  decisions written without a second round. **Near duplicate** (`reuse`) and
  **empty tree** (`empty`) are counted separately and are not second rounds.
- **Multiple candidates** (`multi`, `multiRate`): refused or non-decisive
  answers that hand candidates back to the model. This is the **second-pass
  ratio**.
- **Landing target count distribution** (`candidates`): buckets `0 / 1 / 2 / 3+`
  of the number of concrete targets offered (a decisive answer has one target;
  a multi-candidate answer has its candidate count). This is the direct view of
  "one task or several tasks".
- **Average candidates** (`avgCandidates`): candidates per multiple-candidate
  answer.
- **Second pass** (`resolved`, `resolvedRate`): a refused landing paired with a
  follow-up `resolve` event in the same session, either in the same turn or
  within 30 minutes. `covered` (`candidateHitRate`) counts the chosen container
  being one of the offered candidates; `top1` (`top1Rate`) counts choosing the
  first candidate. Unpaired refusals stay in `unresolved`; one older than five
  minutes raises a risk alert.
- **Auto-landing correction rate** (`correctionRate`): `moveTo` corrections of
  tasks the classifier created, divided by auto-created tasks.
- **Observed accuracy** (`observedAccuracy`): a live proxy, not the offline
  replay baseline: `(autoWrites − corrected + covered) / (autoWrites + resolved)`.
  It is the share of observable outcomes that were not visibly wrong: an
  auto-landing that was never moved, or a second pass that chose an offered
  candidate. The offline leave-one-out calibration lives in
  [landing-attribution.md](landing-attribution.md).
- **Advice** (`advice`): read-only suggestions split into total / unique / multi
  / reuse / empty; they show whether models ask for advice before writing but do
  not affect the second-pass rate. A no-focus opening rides one advice call —
  `gantt_suggest_landing` returns the first-level overview with the decision —
  so a healthy no-focus session shows advice without an overview pull.

## Context loading metrics

- **Context calls** (`calls`): all `gantt_context` calls (including failed reads,
  view reads, and the unchanged shortcut). View reads (`brief`, `day`, `export`,
  `health`, `timeline`) count in `calls` but not in the focus/overview/
  drill-down/suggestion buckets.
- **Focus / overview / drill-down / suggestion** (`focus`, `overview`,
  `drilldown`, `suggest`): focused context load, first-level overview without a
  focus, `gantt_context { id }` one-level walk, and historical `suggest` rows
  from the retired `gantt_context { for }` landing advice (kept for old
  telemetry). Overview pulls should be rare: the no-focus opening routes
  through `gantt_suggest_landing`, and the focus state is visible from the
  injected prompt block without a call.
- **Unchanged shortcut** (`unchanged`): re-reads answered with the one-line
  "unchanged" document because the tree did not move.
- **Turn distribution** (`turnBuckets`, `turns`, `traversalTurns`,
  `focusOnlyTurns`, `maxDrilldownsPerTurn`): per conversation turn, how many
  `gantt_context { id }` calls were needed (`0 / 1 / 2 / 3+`). A focus-only turn
  needed zero drill-downs; this answers "did focus alone carry this turn, or did
  the session have to traverse, once or twice?".
- **Session distribution** (`sessionBuckets`, `focusSessions`,
  `traversalSessions`, `focusOnlySessions`, `traversalSessionRate`,
  `focusOnlySessionRate`): the same question at session level.
- **Drill-down find rate** (`drilldownFindRate`): drill-downs that returned at
  least one child divided by all drill-downs; `emptyDrilldown` counts empty
  levels.
- **Tool usage frequency** (`tools`): calls by assistant tool recorded in the
  window, sorted by count on the page.
- **Errors** (`errors`): failed context reads (for example an unknown drill-down
  id).

## Task data health

`tree` reports the facts the classifier depends on: total tasks, leaf tasks,
leaf `doneWhen` coverage, maximum depth, tasks deeper than 4 levels, and
duplicate normalized title groups/tasks. These let the page show whether bad
landing outcomes come from the task vocabulary itself.

## Risk alerts

The page lists per-session risk alerts with severity `high` / `warn`. Rules are
deliberately explicit and shown with the values that triggered them:

| Code | Severity | Trigger |
| --- | --- | --- |
| `landing_corrected` | high | ≥ 1 auto-landed task moved to another parent |
| `landing_second_pass` | high / warn | ≥ 2 write classifications and ≥ 60% multi-candidate; high at ≥ 80% or ≥ 40 points above the global rate |
| `landing_candidates` | warn | ≥ 2 multi-candidate answers with average candidates ≥ 2.5 |
| `landing_unresolved` | warn | an unresolved refused landing older than 5 minutes |
| `context_traversal` | high / warn | focused session with ≥ 2 drill-downs and (≥ 3 total or ≥ 2 in one turn); high at ≥ 5 total or ≥ 3 in one turn |
| `context_calls` | high / warn | ≥ 8 context calls, or ≥ 6 and at least 1.5× the session mean; high at ≥ 12, or ≥ 8 and at least 2× the mean |
| `context_no_focus` | warn | ≥ 2 overview pulls and no focused context in the session |
| `context_empty` | warn | ≥ 2 drill-downs and ≥ 2 empty levels |
| `context_error` | high / warn | ≥ 1 context read error; high at ≥ 2 |

## Surfaces

- `GET /api/gantt/health` — JSON report (route description in
  [api.md](api.md)); response adds `sessionTitle` to each session and alert via
  the same best-effort title resolver as the trajectory.
- `GET /api/gantt/health/timeline` — the metric timeline below (route
  description in [api.md](api.md)); response adds `sessionTitle` to every
  change marker that carries a session.
- Client page `src/client/pages/health.js`, registered as sidebar `health` and
  main key `health`; dictionary keys are in both `en` and `zh`.
- Client page `src/client/pages/trend.js`, registered as sidebar `trend`
  (order 17, above health) and main key `trend`.
- Editing `src/host/store/health.js` or `src/host/telemetry.js` is covered by
  the host coverage gate; the client page by the client coverage gate.

## Timeline and change ledger

The **Trends** page (`/api/gantt/health/timeline`, sidebar id `trend`) is the
longitudinal view of the same metrics: one value per task-day over a 30/90/180
day window, with the change markers that explain the movements overlaid.
The metric list is a searchable column on the left, each row showing that
metric's latest non-empty value; the selected metric's chart, current value,
and window headline sit on the right, with the change ledger below the chart.
A narrow container stacks the two columns.

**Series.** The usage metrics are derived at read time from `usage_events`
bucketed by task day, with the same semantics as the report above (write
classifications count as attempts; decisive answers are `uniqueRate`,
non-decisive refusals `multiRate`; read-only advice is excluded; `sessions`
counts distinct conversations active that day). `treeTotal` and
`doneWhenCoverage` come from `metric_snapshots`: one row per task day,
refreshed by the 08:00 scheduler and every boot, so past days are never
rewritten and a host that was down all day simply has no row. Days without a
rate denominator or snapshot read `null` and break the chart line instead of
bridging the gap.

**Memory-replacement series.** Four groups validate whether Gantt focus/context
can replace the former memory plugin:

- **Context size** — `contextCharsP50` / `contextCharsP95` (all non-cached
  context reads), `focusCharsP50` / `focusCharsP95`, and `drilldownCharsP50` /
  `drilldownCharsP95`. Values are `meta.chars` from `usage_events` rows with
  `kind = 'context'` (finite, non-negative), bucketed by task day; a row with
  `meta.cached === true` is excluded because it served no payload. The mode is
  `meta.mode` when present, else `result` (`focus` / `drilldown`), and a
  `gantt_search` event never lands in the focus or drill-down bucket. Percentiles
  sort the day's samples and linearly interpolate at `index = (n - 1) * p`;
  a day with no sample reads `null`.
- **Recall fallback rate** — `recallFallbackRate`. The same incremental session
  scanner that folds model usage also parses `tool/call` events (direct or
  inside `toolbox { action: 'call' }`): a session-day is a Gantt recall read
  when it calls `gantt_context`, `gantt_search`, or `gantt_suggest_landing`;
  it is a fallback when that same session-day also reads the SQLite database
  (`bash`/shell with `tasks.db` plus `SELECT` / `sqlite3` / `DatabaseSync` /
  `mode=ro`, or `sqlite3` / `node:sqlite`; pure write statements excluded) or
  digs through history (`hermes-history`, `session_search`,
  `sessions_search`, or `grep`/`read`/shell touching
  `.../sessions/.../session.vN.jsonl`). The daily value is
  `sessions with a Gantt read and any fallback / sessions with a Gantt read`;
  days with no Gantt-read session read `null`. The per-file cache
  (`model-usage-cache.json`) is version 2: each entry stores both its model
  `days` and its per-day `recall` flags; a v1 cache is discarded and rebuilt.
- **Completion evidence rate** — `completionEvidenceRate`. Live `complete`
  events from `task_events` joined with `tasks` are deduplicated per
  `(task_id, task_day)` keeping that day's latest completion. A completion is
  evidence-complete when `session_id` is non-empty, it has a `turn` (or an
  external `agent:` session id), `detail` is non-empty, and the detail is not
  the mechanical status-only text `/^状态\s*\S+，进度\s*\d+%$/`. The daily value
  is `evidenced / completions`; a day with no completion reads `null`.
- **Missed follow-ups** — `missedFollowups`. Among the same daily
  representative completions, a task is counted when its detail carries a
  follow-up marker (`待办`, `后续`, `下一步`, `遗留`, `剩余`, `跟进`, `尚未`,
  `未做`, or `TODO`), the completion is at least 24 hours before the read (the
  grace window has closed), and no task was created in
  `(completedAt, completedAt + 24h]` as its child (`parent_id = task.id`) or
  sibling (`parent_id = task.parent_id`). Days without completions read `0`.

**Historical backfill.** Rows for days before the ledgers existed are appended
with `pnpm run backfill:timeline`: by default it runs against a temporary
snapshot of the database, and `--write` appends to the live one (`--db`,
`--sessions`, and `--tracker` override the defaults). It only appends —
deterministic `backfill:<hash>` ids plus `INSERT OR IGNORE` leave live rows and
already-snapshotted days untouched, and reconstructed `tree` / `meta` payloads
carry `backfilled: true`. Usage rows come from pairing every `gantt_*` call and
result in `<DSH_HOME>/sessions/*/*/session.vN.jsonl.zstd` and mapping
`gantt_context` reads (overview / focus / drilldown / suggest / cached / error /
view names)
and `gantt_update_task` `moveTo` corrections with the live metric semantics.
Snapshots for each missing task day are rebuilt from the tracker's committed
`TREE.md` versions on or before that day (limited to refs already imported into
`tasks` by then) plus manual tasks created by then. It does not invent
landing-classifier results (`classify` / `resolve`) for days before that
classifier existed, and a deleted manual task leaves no trace, so those days
keep whatever the sources can prove.

**Live refresh.** Every value is computed at request time, so the page's view is only as fresh as its last read. While the Trends page is open and the tab is visible the client re-requests `/api/gantt/health/timeline` every 30 seconds (`TIMELINE_REFRESH_MS` in `src/client/hooks.js`), pauses the timer while the tab is hidden, and refreshes immediately when the tab becomes visible again; the header states the cadence. Tree-quality values still only move at boot and the daily 08:00 snapshot, and the 08:00 scheduler records its snapshot after recomputing the brief; the other series and the change markers update as soon as their sources are written.

**Tracked-model cache hit rates.** `cacheHit.go-cheap`, `cacheHit.go-pro`, and
`cacheHit.fast` (`CACHE_HIT_MODELS` in `src/shared/model-usage.js`) report the
share of billed prompt tokens served from the provider's KV cache on each task
day: `sum(cacheReadTokens) / sum(inputTokens + cacheReadTokens + cacheWriteTokens)`.
The numerator and denominator match DSH's own cache-hit display
(`dsh-client-ui-chat` `billedInputTokens`). They are folded from durable
`assistant/message` events in `<DSH_HOME>/sessions/*/*/session.vN.jsonl.zstd`
by `src/host/model-usage.js`: an event's `source.model` wins over the session's
latest `request/header` / `model/selection` route. The same scanner exposes
`recall()` for the memory-replacement fallback series and shares one in-flight
refresh and cache (`CACHE_VERSION = 2`) with `daily()`. Decompression runs on
the libuv thread pool (`zlib.zstdDecompress`), and per-file rollups are cached
by `(mtimeMs, size)` in `<DSH_HOME>/gantt/model-usage-cache.json` so
steady-state reads only scan changed logs. A mid-write trailing frame, an
unreadable log, or a missing `DSH_HOME` skips the file without failing the
route; days with no calls for a tracked model read `null` and break that
model's line.

**Change markers.** Every host boot appends to the `change_events` ledger
(`src/host/store/changes.js`): one `version` row stamped with the boot
instant the first time a package version goes live, and one `commit` row per
checkout commit, stamped with the commit's author date and carrying the
trailing gantt point number parsed from its subject (`feat(x): … (3.1.3.1.56)`).
The unique `(kind, ref)` index makes restarts and reinstalls of the same
build a no-op. Task completions are not a ledger row: they are read live from
`task_events` `complete` rows with their session id and report detail, so a
deleted task stops contributing markers (its `task_events` rows cascade away).
The boot scan reads the plugin's own package directory, so a `link:` checkout
deployment records commits while a tarball install records versions only —
the commit markers need the git history beside the code.

**Aggregation and comparison.** To keep busy release days legible, both the
chart and the change ledger group markers into time buckets: one task day per
bucket on a 30-day window, widening to consecutive 2–5 day spans when a 90/180-day
axis would place marker centers closer than 18 px. Each bucket renders one dot
on a single top lane, colored by priority `version` > `task_done` > `commit`,
with the marker count inside when more than one change shares the bucket.
Clicking a chart marker or a collapsed ledger row expands the bucket and selects
it, showing the bucket's before/after means anchored on its latest day;
expanding a row also lists every individual marker with its own timestamp,
task link, session title, and individual before/after means. Each comparison is
the selected metric's mean over the seven days before the marker day versus the
marker day plus six after — observational, not causal.
