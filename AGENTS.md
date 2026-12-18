# dsh-gantt

A DeepSeek Harness plugin: a hierarchical task Gantt page in the Web UI, backed
by a local SQLite database and an authenticated JSON API.

## Shape

- Host `src/host/`: `index.js` owns the store lifecycle, the 08:00 scheduler, and
  route/tool/prompt registration; `routes/` holds thirty-two route specs incl.
  `focus.js`/trajectory, `work.js`, and `agents.js` (plumbing in `http.js`);
  `store/` owns SQLite, briefs, `task_events`, the agent registry, the task ⇄
  work-conversation mapping, the long-run knowledge table, the
  dispatch-notice ledger, the boot-stamped change ledger with the daily
  tree-quality snapshots (`changes.js`), and the metric timeline read model
  (`timeline.js`); `model-usage.js` incrementally folds tracked-model prompt
  usage from session JSONL logs off the event loop; `tracker/` parses the tracker markdown; `tree/` holds pure
  tree/brief/context/chain/overview helpers; `clock.js` resolves task-day dates; `daily/`
  builds the daily report; `tools.js` declares the eight assistant tools (`gantt_search`
  built in `tool-search.js`, completion-window lookup in `store/completions.js`) and
  records provenance; `knowledge.js` declares the knowledge trio and its
  ordinary-session confirmation gate;
  `dispatch.js` declares the delegation pair (`gantt_agents`,
  `gantt_delegate`); the host entry registers both globally for every
  conversation, while a profile's toolbox layer may defer them;
  `dispatch.js` sits over an endpoint-scheme transport table
  whose ssh entry (`dispatch-ssh.js`) rides `remote.js`/`remote-guard.js` (the
  shared guarded-SSH mechanics the manual `scripts/remote-exec.mjs` CLI also
  uses; a daemon transport that connects back to the server is planned);
  `notify.js` drains completed dispatch notices by steering the delegating
  conversation through the live `agents` service;
  `dispatch-skill.js` registers the packaged dispatch manual
  (`skills/gantt-dispatch-flow/SKILL.md`) as a bundled skill in the gantt-long-run
  preset's layer, so the manual ships with the plugin tarball, only that preset
  lists it, and a same-named local skill outranks it; `long-run.js` is that
  preset's plugin entry (declared in `cordis.patch.yml`) and registers only
  that skill; `mcp.js` is the external-agent JSON-RPC server behind
  `bin/gantt-mcp.js`. Four facades keep the public surface stable for tests.
- Client `src/client/`: ESM modules (plugin entry, Gantt/Today/Trends pages,
  the right-rail `panel` tab and `gantt-work` workbench tab, work-mode navigation,
  active-page restore across client reloads, page-state restore across visits
  (timeline view, highlight, work panel), dialogs, styles) bundled by
  `scripts/build-client.mjs` (rolldown) into gitignored `lib/client.js` — one
  classic script registered through `window.__ModuleLoader__.load`, React from
  the factory `require`. DSH derives the artifact revision from
  `exports["./client"]` metadata only; rebuild after client edits, never commit
  `lib/`.
- One working tree: imported tracks/nodes, manual tasks, and decomposed tasks
  live in `tasks`; `tracks`/`nodes` are import snapshots only. `daily_briefs` is
  a morning snapshot; `focus` stores one task per conversation; `work_sessions` maps a task to its
  content-dedicated main conversation; `task_events` is the append-only
  session/turn trajectory (`create`/`update`/`complete`/`decompose`/`track`);
  `change_events` is the boot-stamped version/commit ledger and
  `metric_snapshots` one tree-quality row per task day, both behind the
  metric timeline page;
  `knowledge_entries` is the task-judgment store, task-linked and unlinked
  (never deleted) when its task goes. Details in
  `docs/personal-task-system.md`.
- Harness behavior: read the installed `@deepseek-ai/dsh` package under
  `/data/app/node_modules/@deepseek-ai/` (`README.*`, `lib/`) before deciding
  anything; never guess a seam. `docs/compatibility.md` owns the supported set.
  When a seam or the installed line changes, run `docs/runbooks/dsh-upgrade.md`
  and record the pass under `docs/notes/`; the contract changes only for facts
  that pass proves.

## Docs

`docs/README.md` is the index. Ownership: `compatibility.md` is the contract
(supported DSH set, seams, rules, limits) — rewrite it, never append a release
log; `schema-migrations.md` owns schema history; `runbooks/dsh-upgrade.md` owns
re-verification; `notes/` holds dated append-only records; `development.md`,
`api.md`, `tools.md`, and `mcp.md` own setup, routes, the assistant tool
surface, and the worker surface. `docs/` is
lowercase and links stay valid; language per Rules (Chinese `README.md`,
English `docs/` pages unless a task rewrites them).

## Gates

No pull requests: work commits straight to `main`, gated by two local hooks.

- `pre-commit` → `pnpm run static` (lint + typecheck, ~3 s).
- Iterate with `pnpm run check:fast`: static + the unit tests affected by the
  changed source/test files (`scripts/check-fast.mjs` runs `vitest related`, no coverage/e2e). It is an
  inner loop, not a gate; coverage and e2e stay on the full gate.
- `pre-push` → `pnpm run check`: static + coverage + e2e in parallel (~75-80 s
  cold; e2e rebuilds `lib/client.js`). Run it explicitly before pushing: a
  green run is cached in `.tmp/check.stamp` for 60 min, the hook reuses it and
  refuses a push unless the stamp matches the tree, so commit or stash first.
  `--full` forces a run. Release reuses the same stamp instead of forcing one.
- Never `--no-verify`, never push a red or uncommitted tree, no history rewrites.
- Coverage floors live in `vitest.config.ts`: 90% per file (statements, branches,
  functions, lines) for `src/host/**`, `src/shared/**` and `src/client/**`.
  Changing one needs a recorded decision in `docs/development.md`.
- Landing classifier changes (anything under
  `src/host/tree/classify.js`, its thresholds, or the no-focus write flow in
  `tools.js`) must keep the landing suite fully green:
  `pnpm exec vitest run tests/store/landing-classify.spec.js tests/store/landing-replay.spec.js`,
  plus `pnpm run landing` (regenerate the fixture first with
  `pnpm run landing:fixture` after the live tree changes, then
  `--update-baseline` deliberately). Workflow and current numbers:
  `docs/landing-attribution.md`.
- CI runs the same gate only on `v*` release tags
  (`.github/workflows/release.yml`); branches have no CI.

## Rules

- UX, data accuracy, and data integrity first; never trade them for refactors,
  speed, or convenience. Verify with real tests, not assumptions.
- SQLite is the source of truth. One working tree in `tasks`; `tracks`/`nodes`
  are import snapshots, never a second UI tree. Hierarchy numbers, stats,
  frontier/next, and context markdown are derived at read time, never stored.
  Parent rollups are a cache: a parent that loses its last child keeps its last
  rolled-up values (known limitation in `docs/compatibility.md`). The daily
  report is a snapshot, not live state; assistant tools write through the store
  (validation is the guard) and append `task_events` with the session and turn;
  the plugin never calls an LLM, and optional `systemPrompt` carries the
  protocol/focus context. Dates and the 08:00 recompute resolve in the task-day
  zone (`DSH_GANTT_TZ`, default `Asia/Shanghai`), not the host time zone.
- Multi-row writes use one `BEGIN IMMEDIATE` transaction; validate before
  mutating (dates, status, progress, parent existence, cycles). The client
  refetches after every write and shows an error banner, never stale data.
- Smallest change that fully solves it; reuse existing helpers; no abstraction
  with a single caller, no unused option; delete dead code and old tests.
- All source and test files < 1000 lines; split by concern when a file grows.
- Tests: `tests/store|host|client` (unit, Node/jsdom) and `tests/e2e` (real
  artifact → real HTTP → real SQLite; small, behavior only). Narrowest run
  first: `pnpm exec vitest run tests/<area>/<file>.spec.js -t "<case>"`.
  Cover hostile input and validation failures.
- English only in code, comments, tests, and commits. Docs may be Chinese:
  `README.md` is maintained in Chinese; `docs/` pages stay English unless a
  task rewrites them. UI copy: `en` + `zh` dictionaries complete and in parity,
  every string through `t()`.
- After a large feature lands, check `README.md`'s major modules — database
  (data source), JSON API, model tools, flow features (preset, gates) — for
  updates the change requires, then the Docs map above.
- Docs: contract pages are rewritten, records are appended. A compatibility
  pass adds one dated `docs/notes/` record, updates the contract's verified
  line, and never copies the record into the contract.
- JSDoc on exported types/functions; prose comments only for non-obvious
  platform constraints (e.g. the artifact revision rule), never line narration.
- Temp files only in `.tmp` (gitignored); delete them after use.
- No leaks on either side; no unbounded polling or duplicate refreshes.
- Layout: the pane is the shell's center column; use container queries, not
  viewport breakpoints. Fold, never crush; verify desktop → ~390 px, both
  locales and themes, a long tree.
- Zero runtime dependencies (Node built-ins + loader-provided React); dev
  tooling is pinned and locked (rolldown builds the browser half).
- `tools.register` must keep its service receiver: capture
  `const register = tools.register.bind(tools)` before use; a detached call
  throws on the real `ToolsService` while plain-object test stubs pass.
- Client markdown renders only through `renderMarkdown` in
  `src/client/markdown.js` (zero runtime dependencies); never add
  `react-markdown` or another markdown library.
- Conventional Commits, English, imperative subject, one concern per commit.
  When the work belongs to a Gantt task (the focused task, or the task this
  session is working under), end the subject with its point number —
  `feat(today): keep the plan row bold (1.8.1)`; template in
  `CONTRIBUTING.md`, enforced for remote workers by the MCP `get_worker_guide`.
- Release: `pnpm run release X.Y.Z --push` (validates a clean, synced `main` and
  its version, runs the stamp-aware gate — a pre-push stamp for the exact tree
  is reused — packages, tags, pushes, waits for the workflow). The artifact is
  `pnpm run package`: one tarball for both deployment
  units (plugin bundle + MCP sidecar) plus `SHA256SUMS`, attached to the GitHub
  Release. Private package, never published to npm.

## Runbook

- `pnpm install` (the `prepare` hook builds the browser half); `pnpm run build`
  after client edits; `pnpm run verify` syntax-checks every source and test.
- Live UI: start `dsh web`, open the printed `http://127.0.0.1:3080/?token=…`
  URL once (it sets the session cookie). DB: `$DSH_HOME/gantt/tasks.db`,
  override with `DSH_GANTT_DB`; task-day zone `DSH_GANTT_TZ` (default
  `Asia/Shanghai`).
- Install with `pnpm run deploy` (`--check`, `--uninstall`) or GUI
  `plugin_manager install_bundle`; restart for host changes, rebuild+reload for client.
  The deployed profile pins the release tarball (`file:`), so this checkout is
  not live there: re-link with `pnpm run deploy` before iterating and repackage
  to ship (`docs/development.md`, "Iterating against a pinned deployment").
