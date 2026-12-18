# Re-verify a DSH line

Use this runbook when a new `@deepseek-ai/dsh` release is installed, when the
contract looks stale, or when asked "does dsh-gantt still support the
harness?". It is the only procedure that may change the verified line in
[compatibility.md](../compatibility.md).

A pass produces **one dated record** under [notes/](../notes/README.md) and, at
most, edits to the contract's facts (supported release, verified date, seams,
rules, limitations). It never appends a release narrative to the contract, and a
record is never edited into a pass it did not observe.

## 0 · Preconditions

- `main` is clean and the working tree is the one being verified.
- The candidate DSH is installed where the plugin will run: this host uses
  `/data/app/node_modules/@deepseek-ai/dsh/`.
- A disposable `DSH_HOME` is available (`/tmp/dsh-gantt-verify`); never verify
  against the real `~/.dsh`.
- Someone can open the tokenized `dsh web` URL for the live checks (cookie
  handoff and `cordis_inspect_query`).

## 1 · Record the starting state

```sh
git status --short          # must be empty
node -e "console.log(require('./package.json').version)"
dsh --version
node -v
node -e "console.log(require('/data/app/node_modules/@deepseek-ai/dsh/package.json').version)"
```

Put those five values in the record header. If the checkout is not `main`, say
so; a pass from a branch verifies that branch, not the release.

## 2 · Automated gate

```sh
pnpm install
pnpm run verify
pnpm run build
pnpm run check
```

All four must exit 0. `pnpm run check` rebuilds `lib/client.js` and runs lint,
typecheck, per-file coverage, and e2e. Record any test that was skipped or
retried; a flaky pass is a finding, not a pass.

## 3 · Re-read the seams

For every item in [compatibility.md §2](../compatibility.md#2--harness-seams),
open the cited `dsh:` path in the installed package and confirm the face still
exists with the same shape. The citations are evidence, not decoration: a moved
line is a citation update, a changed shape is a **contract change**.

Record drift in the note. Then decide, in the same round:

- keep support and update §2 plus the code that uses the face;
- drop support for that release and say so in §1; or
- add a compatibility shim only if both shapes can be proven (do not guess).

## 4 · Compatibility checks

Run the checks below against the candidate release. The automated parts live in
the gate; the rest use the disposable profile from §5.

| Check | Evidence | Pass condition |
| --- | --- | --- |
| Schema migration | open copies of v2–v10 databases | `GET /api/gantt/meta` returns `schemaVersion: 11`; per-version invariants below hold |
| Dispatch notices | disposable profile + fake `agents` registry; `gantt_delegate` then `report_completion` | one notice row is armed, the drainer steers one message into the dispatching conversation, the row is `steered`; a non-resident conversation stays pending and expires after the cutoff |
| Task-day clock | host in UTC; `/tree`, `/day`, `/brief` `today` fields | the date is `Asia/Shanghai`, not the UTC date; restart with `DSH_GANTT_TZ=UTC` and the fields follow UTC; an invalid override falls back instead of failing |
| Live registrations | `cordis_inspect_query` → Client `Slots.listSubTree` | `sidebar.panellist` shows `gantt`/`today`; `main` shows keys `gantt`/`today` |
| Install and host API | disposable-profile acceptance (§5) | install composes, `meta` reports 11 and 28 endpoints, and every route in the pass answers |
| Assistant tools | `tests/host/tools.spec.js` + a native conversation | six tool definitions register; a focused conversation decomposes a task and the trajectory carries its session id and turn; a round with no tree write records `track` |
| Background context | a focused native conversation | the `gantt:protocol` section and a `gantt:focus` snapshot appear; an unchanged focus does not append a new snapshot; without `systemPrompt` the plugin still starts and the API works |
| Rendering | manual GUI checklist (§6) | every item passes in both locales and themes, desktop down to ~390 px |

Schema-migration invariants: a v2 copy materializes the imported tree once and
does not duplicate `(kind, ref)` rows; a v3 copy keeps `tasks` unchanged and
only gains `daily_briefs`; a v4 copy keeps the tree and reports and only gains
`task_events` plus its two indexes; a v5 copy keeps every row and gains
`work_sessions` plus the rebuilt `task_events` with the `track` action; a v6
copy keeps every row while gaining `cancelled`, the write-back columns, and
`tags`; a v7 copy keeps every row while gaining the write-back columns, the
`agents` table, and `tags`; a v8 copy keeps every row and gains only `tags`; a
v9 copy keeps every row and gains `knowledge_entries`; a v10 copy keeps
every row and gains only `dispatch_notices`. Every copy also gains the additive
`focus` table. `/api/gantt/brief` must compute and cache today's report, and
`/api/gantt/trajectory` must return an empty `events` array before any
assistant-tool write.

## 5 · Disposable-profile acceptance

Follow [development.md "Install and host acceptance"](../development.md#install-and-host-acceptance-disposable-profile)
with a throwaway home:

```sh
export DSH_HOME=/tmp/dsh-gantt-verify
dsh plugin --profile web add /absolute/path/to/dsh-gantt
dsh --profile web --dump-config | grep -A2 gantt
dsh web --no-open
```

Open the printed tokenized URL once, copy the session cookie (its name carries
a per-instance suffix, `dsh-auth-<suffix>`), and run the pass. Two values in
that page go stale as the schema grows: `meta` must return
`schemaVersion: 16`, and the endpoint catalog must contain 32 route paths.

## 6 · Manual GUI checklist

Run [development.md "Manual GUI checklist"](../development.md#manual-gui-checklist).
It covers paint, layout, both locales and themes, and the long-tree case that
jsdom cannot prove.

## 7 · Record and update the contract

1. Write `docs/notes/YYYY-MM-DD-dsh-<release>.md` with the header from §1, the
   status (`PASS` / `PARTIAL` / `FAIL`), what was run, the seam drift, and the
   link to the record it supersedes.
2. Update [compatibility.md](../compatibility.md) §1: the verified release, the
   pass date, and the record link. Edit §2–§4 only where the pass proved a real
   change.
3. Add the record to the index in [notes/README.md](../notes/README.md).
4. Commit the contract, the runbook changes (if any), and the record together;
   a verification with no record is not a verified line.

## 8 · Failure and rollback

A failed check does **not** delete history:

- `FAIL` keeps the previous verified release in §1 and adds the failure to the
  record; do not widen the supported set.
- A schema refusal (`schema v… is newer than this build supports`) means the
  plugin and `gantt-mcp` are different releases. Reinstall the matching pair
  from one tarball; do not hand-edit `PRAGMA user_version`.
- A missing optional service (`betterSidebar`, `systemPrompt`, `tools`,
  `agents`) is degradation, not failure: the full pages and API must still work
  and the record says which optional checks were skipped.
