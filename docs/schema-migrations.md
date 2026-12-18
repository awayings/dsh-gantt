# Schema migrations and data layers

The SQLite schema ships with the plugin and upgrades in place when the host
opens the database. `PRAGMA user_version` is the database's version;
`SCHEMA_VERSION` in `src/host/store/db.js` is the current build's version (16).
A database newer than the build is refused, so the plugin and `gantt-mcp` must
ship from the same release (the release-tarball contract in
[deployment.md](deployment.md)).

This page is the history: what each version added and how an older database
reaches the current one. The domain model and rationale are in
[personal-task-system.md](personal-task-system.md); the supported harness line
and its limits are in [compatibility.md](compatibility.md).

## Data layers

| Layer | Tables | Read by |
| --- | --- | --- |
| Working tree | `tasks` | Gantt page (`/tree`), Today page (`/day` nodes/tracks), context export |
| Import snapshot | `tracks`, `nodes` | Importer only (idempotency and provenance) |
| Time grid | `plan_blocks`, `day_plans` | Today page (`/day`) |
| Daily brief reports | `daily_briefs` | `/brief`, `/tree` `dailyBrief`, `/day` `brief`, context `## 今日窗口` |
| Conversation focus | `focus` | Right-rail tab (`/focus` routes), assistant `gantt_context` |
| Task trajectory | `task_events` | `/trajectory`, `gantt_context` `## 任务轨迹（会话与轮次）`, right-rail panel |
| Work sessions | `work_sessions` | Workbench tab, `/work` routes, assistant tools |
| Operators | `agents` | Task write-back fields, completion reports, `/agents` |
| Task knowledge | `knowledge_entries` | The globally registered knowledge tools and focus context |
| Pending knowledge | `knowledge_suggestions` | Ordinary-conversation knowledge suggestions awaiting user confirmation |
| Dispatch notices | `dispatch_notices` | The delegation drainer (`notify.js`) |
| Usage telemetry | `usage_events` | Health page (`/api/gantt/health`), health report aggregation |
| Change ledger | `change_events` | Timeline page (`/api/gantt/health/timeline`), boot provenance (`store/changes.js`) |
| Tree-quality snapshots | `metric_snapshots` | Timeline page tree series, 08:00 scheduler and boot refresh |

`tracks`/`nodes` are import snapshots, not a second tree. The daily brief is a
derived snapshot, not a second task tree. Schema version 3 unified the two
previous datasets into one working tree and every later read surface follows
that rule.

## Migrating an existing database

1. Stop `dsh web`, then copy the database aside:
   `cp "$DSH_HOME/gantt/tasks.db" /tmp/tasks.v3.db` (also copy `-wal`/`-shm` if
   present, or run `sqlite3 tasks.db 'PRAGMA wal_checkpoint(TRUNCATE)'` first).
2. Start the new build / restart `dsh web`. No separate migration command
   exists; opening the store performs it.
3. Verify with `GET /api/gantt/meta`: `schemaVersion` is `16` and `taskCount`
   is unchanged on an additive upgrade. `GET /api/gantt/tree` still has the same
   tree and now carries `dailyBrief`; `GET /api/gantt/brief` computes and caches
   today's report; `GET /api/gantt/trajectory` returns an empty `events` array
   until the first assistant-tool write.
4. On a v2 upgrade, run the import once (`POST /api/gantt/plan/import`); it must
   report the same track/node counts as the snapshot and must not duplicate rows
   (the unique `(kind, ref)` index would reject a second copy).
5. The upgrade is one-way. If it fails, restore the copy from step 1 and report
   the error; do not hand-edit `PRAGMA user_version`.

## Version history

Schema version 16 adds `knowledge_suggestions`: the pending queue behind ordinary-conversation knowledge proposals (`id`, `kind` CHECK `lesson`/`feedback`/`note`, `title`, `content`, `task_id` referencing `tasks` with `ON DELETE SET NULL`, JSON `tags`, session/turn provenance, `created_at`, `expires_at`). It is created by the unconditional `CREATE_SCHEMA` pass; the migration only bumps `PRAGMA user_version` to 16, touching no existing row, and the queue is pruned to 20 rows with a 14-day expiry by the knowledge facade. Schema version 15 adds the append-only `change_events` table (which build went live when, and which checkout commits it carried: `kind` checking `version`/`commit`, a unique `(kind, ref)` index that makes re-recording the same build a no-op, `subject`, `at`, JSON `meta` carrying the parsed task point number) and the `metric_snapshots` table (one tree-quality row per task day, upserted by the 08:00 scheduler and every boot). Both are created by the unconditional `CREATE_SCHEMA` pass and the migration only bumps `PRAGMA user_version` to 15, touching no existing row; a completion marker instead reads `task_events` live, so a deleted task simply stops contributing markers. Schema version 14 adds the append-only `usage_events` table behind the health monitor (`kind`, `tool`, `session_id`, `turn`, `task_id`, `result`, `meta`, `created_at`, plus session/kind indexes). It has no foreign key to `tasks`, so aggregates survive task deletion; the unconditional `CREATE_SCHEMA` pass creates it at open and the migration only bumps `PRAGMA user_version` to 14, touching no existing row. Schema version 13 adds the `waiting` status to the `tasks` and `dispatch_notices` CHECK constraints and the `blocked_reason` task column; schema version 12 normalizes the `sort_order` slots that permanent point
numbers derive from; schema version 11 adds the `dispatch_notices` ledger behind the remote
completion notice; schema version 10 adds the `knowledge_entries` table behind
the knowledge tool pair; schema version 9 adds the task
`tags` column (a JSON array of manual labels); version 8 adds the task
write-back columns `operator_id`, `completed_by_id`, and `report` plus the
`agents` operator registry; version 7 widens the task status vocabulary with
`cancelled`; version 6 adds the task ⇄ content-dedicated conversation mapping
and the `track` trajectory action; version 5 had added the append-only task
trajectory; version 4 had added the persisted daily brief report; version 3 had
already unified the plugin's two previous datasets into one working tree.

**v13 → v14 upgrade:** additive only: `usage_events` is created if absent by the base schema pass; no existing table or row is touched, so a v13 database opens unchanged and `schemaVersion` becomes `14`. The first tool call after the upgrade writes the first telemetry row.

**v15 → v16 upgrade:** additive only: `knowledge_suggestions` is created if absent by the base schema pass; no existing table or row is touched, so a v15 database opens unchanged and `schemaVersion` becomes `16`. Pending suggestions start empty and no knowledge entry is rewritten. The 14-day expiry and 20-row cap are enforced by application cleanup, not a trigger; a database opened only by an older build simply ignores the table.

**v14 → v15 upgrade:** additive only: `change_events` and `metric_snapshots` are created if absent by the base schema pass; no existing table or row is touched, so a v14 database opens unchanged and `schemaVersion` becomes `15`. The boot after the upgrade records the running version and (on a checkout deployment) its commits as the first ledger rows, and the first snapshot refresh writes today's tree row. A schema bump under an unchanged release version can leave the MCP sidecar on an earlier `runtime/<v>`; it then refuses the migrated database (`schema v15 is newer than this build supports (v14)`) and crash-loops until the sidecar runtime is re-extracted from a build with `SCHEMA_VERSION = 15` (the [2026-12-15 restart record](notes/2026-12-15-schema-v15-restart.md)).

**v12 → v13 upgrade:** SQLite cannot widen a CHECK constraint in place, so the migration rebuilds both `tasks` (with the `waiting` status and the new `blocked_reason TEXT NOT NULL DEFAULT ''` column) and `dispatch_notices` (status vocabulary `''`/`todo`/`in_progress`/`waiting`/`blocked`/`done`/`cancelled`), copying every column and row and recreating the `(parent_id, sort_order, created_at)` and `(kind, ref)` indexes plus the pending-notice index. Ids are preserved, so the `focus`, `task_events`, `work_sessions`, `knowledge_entries`, and `dispatch_notices` references keep resolving; foreign keys are disabled only for the rebuild, and `PRAGMA foreign_key_check` is empty afterwards. Existing rows read `blocked_reason = ''`: a legacy blocked row is grandfathered (it is still editable, and the next write that makes a task blocked must carry a reason). Because a v2/v6 database passes through the older v7 rebuild first, that rebuild also copies `blocked_reason`, so the v13 copy always finds the column. No status backfill runs.

**v11 → v12 upgrade:** point numbers became permanent slots, derived from
`sort_order` instead of a sibling index, so the migration rewrites every
sibling group (including the roots) to contiguous `0..n-1` slots in exactly the
order the old renderer showed — `(sort_order, created_at, id)`. Gaps and
duplicate slots therefore collapse without changing a single visible number;
no column is added and no row is inserted or deleted. A v11 database whose
slots already happen to be contiguous keeps them byte-for-byte.

**v10 → v11 upgrade:** the base schema creates `dispatch_notices` (`id` primary
key, `task_id` referencing `tasks` with `ON DELETE CASCADE`, `session_id`,
`status` defaulting to the empty arm marker, `agent_name`, `created_at`,
nullable `completed_at`/`delivered_at`, `outcome` checking `steered`/`expired`,
indexed on pending rows). The table is created by the unconditional
`CREATE_SCHEMA` pass at open; the migration only bumps `PRAGMA user_version`
to 11 and touches no existing row. A deleted task cascades its notices away;
the task tree and `task_events` remain the state authority, so a lost or
duplicated notice degrades to the pre-notice behavior (the dispatcher reads
the trajectory) instead of corrupting any state.

**v9 → v10 upgrade:** the base schema creates `knowledge_entries` (`id` primary
key, `kind` CHECK `lesson`/`feedback`/`note`, `title`, `content`, `task_id`
referencing `tasks` with `ON DELETE SET NULL`, `tags` JSON array, `session_id`,
`turn`, timestamps, indexed by task and kind). No existing row is touched; the
migration only bumps `PRAGMA user_version` to 10. Deleting a task clears the
link instead of the row, so a lesson outlives its task. A future `tasks` rebuild
must again disable foreign keys while preserving ids — the v6 → v7 pattern — so
the `knowledge_entries.task_id` links keep resolving.

**v8 → v9 upgrade:** the migration appends `tags TEXT NOT NULL DEFAULT '[]'` to
`tasks` (a JSON array of at most 20 trimmed labels of at most 40 characters
each, de-duplicated in order). Existing rows read as `[]`; no backfill runs and
the tree, trajectory, focus, and work-session rows are untouched. The migration
bumps `PRAGMA user_version` to 9.

**v7 → v8 upgrade:** the base schema creates `agents` (`id` primary key, unique
`name`, `type` CHECK `human`/`ai-agent`, `role`, `description`, `details`,
`endpoint`, timestamps) and the migration appends the three task columns with
empty defaults. Existing task rows, trajectory, focus, and work-session rows are
untouched; the migration bumps `PRAGMA user_version` to 8 with no backfill.

**v6 → v7 upgrade:** the migration rebuilds `tasks` with the status CHECK
widened to `todo`/`in_progress`/`blocked`/`done`/`cancelled`, copying every
column and row and recreating the `(parent_id, sort_order, created_at)` and
`(kind, ref)` indexes. Foreign keys are disabled only for the rebuild so the
`focus`, `task_events`, and `work_sessions` rows that reference `tasks` are not
cascade-deleted; re-enabling them leaves `PRAGMA foreign_key_check` empty. The
migration bumps `PRAGMA user_version` to 7; no status or event backfill runs.
When the same open continues to v9, the rebuild also copies the three write-back
columns and the `tags` column added just before it, so a v6 database reaches v9
intact; it also copies `blocked_reason` (defaulting to `''` when a v2 row has no
such column) so the later v13 rebuild always finds it.

**v5 → v6 upgrade:** the base schema adds `work_sessions` (`task_id` primary
key with `ON DELETE CASCADE`, unique `session_id`, `created_at`, `updated_at`,
indexed by session) and recreates `task_events` with the widened `action`
CHECK (`create`/`update`/`complete`/`decompose`/`track`), copying every row and
recreating both indexes; the migration bumps `PRAGMA user_version` to 6. It
touches neither `tasks` nor the snapshot tables, and there is no backfill.

**v4 → v5 upgrade:** the base schema creates `task_events` (`id`, `task_id`
foreign key with `ON DELETE CASCADE`, `session_id`, `turn`, `action`, `detail`,
`created_at`) with indexes on `(task_id, created_at)` and
`(session_id, created_at)`, and the migration only bumps `PRAGMA user_version`
to 5. It does **not** touch `tasks`, the snapshot tables, `focus`, or
`daily_briefs`, and there is no event backfill: existing tasks start with an
empty trajectory and events accumulate from the next assistant-tool write.

**v3 → v4 upgrade:** the base schema creates the `daily_briefs` table
(`plan_date` primary key, `generated_at`, `source`, `report` JSON) and the
migration only bumps `PRAGMA user_version` to 4. It does **not** re-materialise
the snapshot tables or touch `tasks`: a v3 database keeps its tree byte for
byte, and no report backfill is needed because an absent report is computed on
read. The `focus` table (`session_id` primary key, `task_id` foreign key with
`ON DELETE CASCADE`, `updated_at`) is also created by the base schema's
`CREATE TABLE IF NOT EXISTS`, so existing v4 databases gain it on the next open
without a schema-version bump. Focus rows survive restarts and disappear with
the task they point at.

**v2 → v5 upgrade (append-only, run once when the host opens the database):**

1. The migration adds 12 columns to `tasks` — `kind`, `ref`, `state`, `lane`,
   `dep`, `done_when`, `landing`, `estimate`, `category`, `inspiration`,
   `links`, `source` — each `NOT NULL DEFAULT`, so existing rows stay valid; the
   migration then records the current schema version.
2. It adds the unique index `idx_tasks_ref ON tasks(kind, ref) WHERE ref <> ''`
   that makes `(kind, ref)` the import upsert key.
3. A **one-time backfill** materializes the existing `tracks`/`nodes` rows into
   `tasks`. Without it a real v2 database would have snapshots but no tree: the
   v2 store never wrote task rows for imported data. Track rows become
   `kind='track'` roots (title = name, description = blocker); node rows become
   `kind='node'` children of their dot-id parent (description = `done_when`);
   state, lane, dependency, and `done_when` are copied, and dates that the
   snapshots left `NULL` are filled as `start = today`, `end = today` (or the
   start date when it is in the future).
4. The column/index steps are guarded by their own existence and the backfill
   by `user_version < 3`; the migration handles a v1 empty database, a v2
   imported one, a v3 database (tree kept, reports added), and a v4 database
   (reports kept, trajectory added), and re-opening a v5 database changes
   nothing.
5. The upgrade is one-way. To keep a downgrade path, stop `dsh web` and copy
   `tasks.db` (plus `-wal`/`-shm` if present) before opening the new build.
