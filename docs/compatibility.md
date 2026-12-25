# Compatibility

The contract between `dsh-gantt` and the DSH release it runs on: the supported
set, the harness seams it is allowed to rely on, the rules that keep those seams
valid, and the known limits. This page is **rewritten** when a fact changes. It
is not a release log, a migration manual, or a verification checklist:

- Schema history and data layers: [schema-migrations.md](schema-migrations.md).
- Re-verification procedure: [runbooks/dsh-upgrade.md](runbooks/dsh-upgrade.md).
- Dated evidence: [notes/](notes/README.md).

Paths marked `dsh:` are read from the installed harness package under
`/data/app/node_modules/@deepseek-ai/`; unmarked paths are in this repository.
Source wins over this page. Client packages ship readable `src/`; their
`lib/client.js` is a generated one-line bundle, so client citations name source
symbols, never bundle line numbers.

## 1 · Supported set

| Field | Value |
| --- | --- |
| Verified DSH release | `0.2.2-rc.1` |
| Last full acceptance | 2026-11-16 · plugin `1.5.0` · Node `v24.22.2` · [record](notes/2026-11-16-dsh-0.2.2-rc.1.md) |
| Installed on this host | dsh `0.2.2-rc.5` · plugin `1.9.0` · Node `v24.22.2` · [partial pass at `1.8.9`](notes/2026-11-30-dsh-0.2.2-rc.5.md) |
| Seams re-read | 2026-11-30 · dsh `0.2.2-rc.5` · [partial pass](notes/2026-11-30-dsh-0.2.2-rc.5.md) |
| Re-verify | [runbooks/dsh-upgrade.md](runbooks/dsh-upgrade.md) |

1. **Support dsh `0.2.2-rc.1`.** The plugin has no `engines.dsh` and no
   `@deepseek-ai/dsh*` peer dependency; it declares only `engines.node`
   (`^22.19.0 || >=24.0.0`). DSH `0.2.2-rc.1` itself requires Node
   `>=24.9.0` (`dsh: dsh/package.json:179`), the effective floor when running
   the plugin inside DSH. The installed `0.2.2-rc.5` is newer than the verified
   release and is not part of the supported set until the runbook passes; the
   automated gate alone does not widen it.
2. **Zero runtime dependencies.** The host half uses Node built-ins
   (`node:sqlite`, `node:crypto`, `node:fs`, `node:path`, `node:os`); the client
   half uses the React and harness services supplied by the DSH client module
   loader. Harness packages are platform externals, named only in
   `package.json` `dsh.client.inject` and imported through the loader's
   `require`.
3. **Limitation — one verified line.** There is no compatibility matrix or
   automated multi-version CI. Compatibility is verified manually against the
   installed line (§5); a newer DSH release is unverified until that pass is
   repeated.

## 2 · Harness seams

*What this plugin is allowed to rely on: harness services, the client shell, and the runtime platform.*

1. **Client chunk contract `window.__ModuleLoader__.load({ id, factory })`.**
   The loader is defined by the harness (`dsh:
   dsh-client-modules/lib/index.js:521`) and every client package uses the same
   shape (for example `dsh: dsh-client-locale/lib/client.js:2`).
   The built artifact follows it (`lib/client.js:2`); the loader factory is
   declared once in `scripts/build-client.mjs` around the `src/client/` bundle.
   The package must keep `exports["./client"]` pointing at that artifact: the
   harness resolves it through `clientExportOf` (`dsh:
   dsh-client-modules/lib/index.js:200`) and rejects a package that declares
   `dsh.client` without it.
2. **Host JSON routes through the Connection service.**
   `ctx.connection.fetch.register({ path, methods, requestBody, fetch })`
   registers an exact route on the shared authenticated `/api` channel
   (`dsh: dsh-client-connection/lib/types/rpc.d.ts:119-141`, service declared in
   `dsh-client-connection/lib/types/index.d.ts`; an in-tree usage is
   `dsh-client-file-upload/lib/index.js:179`). The route path is absolute below
   `/api`; `requestBody: 'buffered'` applies the channel's JSON cap; the handler
   returns a `Response`. `src/host/routes/` registers thirty-three endpoints (on
   thirty-two exact paths; GET and POST share `/api/gantt/agents`) this way
   via `src/host/routes/http.js`.
3. **A sidebar entry id selects the keyed `main` page.** The sidebar renders
   `sidebar.panellist` entries and calls `ctx.layout.selectPanel(id)`
   (`dsh: dsh-client-ui-sidebar/src/client/index.ts:83`); the layout renders
   the `main` slot with `entryKey: panelId`
   (`dsh: dsh-client-ui-layout/src/client/AppFrame.tsx:49`) and `selectPanel`
   throws when no `main` entry has that key
   (`dsh: dsh-client-ui-layout/src/client/service.ts:74`). The two registrations
   therefore must use the same id: `gantt`/`gantt` and `today`/`today`.
4. **Client services `slots` and `locale`.**
   `ctx.slots` is the renderer-owned `SlotRegistry` (`dsh:
   dsh-client-ui-renderer/lib/types/client/index.d.ts:27`, `register`/`inject`
   at `.../client/registry.d.ts:85,111`). `sidebar.panellist` is rendered by the
   sidebar (`dsh: dsh-client-ui-sidebar/src/client/PanelIcon.tsx:11`), `main` by
   the layout (`dsh: dsh-client-ui-layout/src/client/AppFrame.tsx:49`). The locale service
   provides `register`/`bind`/`getSnapshot`/`subscribe` (`dsh:
   dsh-client-locale/lib/types/client/index.d.ts:136-219`). The client half
   injects these two services, and `package.json` `dsh.client.inject` names the
   three platform packages that must arrive first. It also injects the optional
   `betterSidebar` service at runtime (item 9); that package is not required for
   the full pages.
5. **`node:sqlite`.** `src/host/store/db.js` opens `DatabaseSync` from
   `node:sqlite`; the
   module is a Node built-in, so no dependency is declared. WAL and
   `foreign_keys = ON` are set on open; the file is created under
   `$DSH_HOME/gantt/tasks.db` (or `DSH_GANTT_DB`). The schema is versioned with
   `PRAGMA user_version`; the history and per-version steps are in
   [schema-migrations.md](schema-migrations.md).
6. **The importer reads the task-tracker directory from the local filesystem.**
   `POST /api/gantt/plan/import` reads `SCHEDULE.md`, `TREE.md`, and
   `daily/YYYY-MM-DD.md` under the configured directory and writes only to
   SQLite. This is a deliberate, explicit pull: no file watch, no write-back,
   and no network access. The default path is this host's layout
   (`/data/home/clawd/projects/task-tracker`); other machines must set
   `DSH_GANTT_TRACKER_DIR` or pass `dir`.
7. **No external listener, token, or CORS setup.** All data routes ride the
   harness's existing `/api` cookie authentication; the plugin never binds a
   port or reads a credential. Treating the cookie as a credential is
   documented in `docs/api.md`.
8. **Assistant tools (host).** `src/host/tools.js` registers the eight task-tree
   assistant tools on the host **tools service** through `ctx.get('tools')`:
   `gantt_context`, `gantt_search`, `gantt_suggest_landing`, `gantt_create_task`,
   `gantt_update_task`, `gantt_decompose`, `gantt_delete_task`, and `gantt_batch`;
   the knowledge quartet, plan tool, and delegation pair register alongside them
   for fifteen model-facing tools. The service is optional — when
   it is absent (unit harnesses, headless profiles) registration is a no-op and
   the rest of the plugin keeps working. The plugin never calls an LLM itself;
   the model is the normal DSH conversation, and the tools are how it reads and
   writes the tree. Writes go through the store's normal validation and
   `BEGIN IMMEDIATE` transactions, so they need no shell/filesystem approval;
   tool references accept the internal id, the external `ref`, or the rendered
   dotted number. Tools are registered globally but their context is per
   conversation: each execution reads the session id from the execution context
   and looks up the `focus` row. Focus rows live in SQLite, so they survive a
   host restart and are removed by the foreign-key cascade when the task is
   deleted. Every tool write also appends to `task_events` with the session id
   and turn index, so task history is traceable without a separate logging call;
   the optional `summary` argument becomes the event detail.
   The same host entry registers the knowledge quartet (`gantt_knowledge_save`,
   `gantt_knowledge_suggest`, `gantt_knowledge_query`, `gantt_knowledge_delete`),
   the plan tool (`gantt_plan`), and the delegation pair
   (`gantt_agents`, `gantt_delegate`) on that global tools service. The tools
   are globally visible; the save tool rejects ordinary conversations and only
   the `gantt-long-run` preset writes knowledge directly, while ordinary
   conversations use `gantt_knowledge_suggest` and the user confirms the pending
   row. A profile's toolbox layer can defer any of them (the standard
   deployment's `dsh-lazy-tools` keeps the whole `gantt` group lazy). The
   dispatch manual skill remains scoped to the `gantt-long-run` preset. The
   complete inventory, arguments, returns, and closed-loop flows are in
   [tools.md](tools.md).
9. **Right-rail tab (client).** The conversation sidebar is provided by the
   optional `dsh-better-sidebar` plugin. `src/client/index.js` injects
   `betterSidebar` with `ctx.inject(['betterSidebar'], …)` and calls
   `ctx.betterSidebar.registerTab({ id: 'gantt', title, description, order: 22,
   single: true, component })`; `single: true` keeps one tab per conversation,
   and the returned disposer is wrapped in `ctx.effect`. When the injection
   never resolves (host without the sidebar plugin) the tab is simply absent and
   the full `/gantt` page still works; nothing in the host depends on it. The
   tab's task clicks write the conversation focus through the focus routes.
10. **Task-day clock.** This deployment's host process runs in UTC
   (`/etc/timezone` `Etc/UTC`), while the tracker's plan dates and the 08:00
   recompute are the user's wall clock. `src/host/clock.js` resolves "today" and the
   next 08:00 with `Intl.DateTimeFormat` in an explicit IANA zone:
   `DSH_GANTT_TZ` when it names a usable zone, else `Asia/Shanghai`. An invalid
   or blank override falls back to the default instead of failing reads, and
   the default zone has no DST. The helpers are re-exported through
   `src/host/tree.js`, `src/host/daily.js`, and `src/host/store.js`, so every
   `today` field, default task date,
   `持续` end, and the scheduler agree with the browser rather than with the
   host clock.
11. **Assistant protocol context (optional `systemPrompt`).** The plugin
   declares the dependency lazily with `ctx.inject(['systemPrompt'], …)` and
   contributes a static prompt section (`gantt:protocol`, order `700`)
   plus a dynamic runtime context (`gantt:focus`, order `530`). The section
   states the completion / partial-decompose / decompose-only protocol and that
   provenance is automatic; the context is emitted only while the conversation
   has a focus and carries the focused ancestor chain, focus detail, and recent
   trajectory. `ctx.systemPrompt.section({ name, order, text })` and
   `ctx.systemPrompt.context({ name, order, text })` are the registry calls
   (`dsh: dsh-system-prompt/lib/types/index.d.ts:256,275`). Runtime context is
   materialized as a durable user-role snapshot; DSH appends a new snapshot only
   when the rendered text changes, so an unchanged focus keeps the cache prefix
   stable. Without the service the plugin registers neither piece and keeps
   working.
12. **The selected global `main` panel is shell state, and a client reload
   drops it.** The shell renders one keyed `main` entry (`dsh:
   dsh-client-ui-layout/src/client/AppFrame.tsx:49`) and keeps the selection in the
   layout store's memory; it resets a selection whose key is no longer
   registered (`retainMainPanels`, `dsh: dsh-client-ui-layout/src/client/index.ts:180-189`).
   client-hmr replaces an entry when its bundle is rebuilt (`dsh:
   dsh-client-hmr/src/client/index.ts:54` → `dsh: dsh-client-modules/src/client/entries.ts:137`),
   and a full browser reload starts with no selection. `src/client/panel-session.js`
   relies on two public faces to survive both: `ctx.get("layout").panelInfo`
   snapshots (read the selected id) and `layout.selectPanel(id)` (select the
   remembered `gantt`/`today` key once the keyed entries are registered again).
   Both are also the sidebar's faces (`dsh:
   dsh-client-ui-sidebar/src/client/index.ts:83`), so they stay within the
   supported set; a host without a usable layout service keeps the conversation,
   and a stale marker (older than 15 s) is dropped instead of restoring an old
   page.
13. **Gantt page state is client-only `localStorage`.** `src/client/page-state.js`
    keeps the page's own view state in `localStorage` under `gantt.pageState`,
    schema version 4: tree depth, the encoded label selection (`labels`, preset
    and tag entries), collapsed rows, both task-pane scroll offsets, the
    timeline scale and window anchor, the highlighted task, the in-page work
    panel's task and sub-tab, and the work-mode switch. It uses no shell
    service, so no harness face has to be verified for it. The record is per
    browser origin, not per conversation. Older records migrate forward: v1/v2
    records keep depth, status filter (as one predefined label), collapse and
    scroll; a v3 record converts its status filter and tag filter into the
    label list (its AND becomes the row's union). The old standalone
    `gantt.workMode` key is read once into the new record and removed on the
    next write. A missing, blocked, malformed, or unknown-version record falls
    back to the page defaults instead of failing the page.
14. **Dispatch notices steer through the `agents` service (host).** The
    completion notice for a delegated remote task is delivered inside the DSH
    host process: `ctx.inject(['agents'], …)` resolves the live-agent registry
    the scheduler itself uses (`dsh: dsh-schedule/src/index.ts:224` —
    `static inject = ['agents', 'sessions', …]`; the same registry backs
    scheduled reminders' in-process notices, `dsh:
    dsh-schedule/src/index.ts:698-720`). `agents.get(sessionId)` returns the
    live Agent of a resident conversation or `undefined` for one not
    activated in this process; `agent.steer(message)` submits steering for the
    nearest step and wakes an idle agent (`dsh:
    dsh-agent/src/runtime-types.ts:252-261`). The steered message is a frozen
    literal `{ id, role: 'user', content, source }` with the plugin producer
    source `{ kind: 'dsh-gantt', form: 'relay' }`, built without importing
    `@deepseek-ai/dsh-llm`: the package's `createUserMessage` supplies
    `role: 'user'` and `createMessage` returns
    `deepFreeze(structuredClone({ …input, id }))` (`dsh:
    dsh-llm/src/message.ts:221-228,246-254`), so a locally built frozen literal
    is shape-identical, and the source map is merge-extensible by design — "user
    messages carry any producer's kind, and consumers fall through unknown
    kinds" (`dsh: dsh-llm/src/message.ts:112-116`). A host without the
    `agents` service never resolves the injection: the drainer is absent and
    armed notices simply wait in SQLite, exactly like the optional
    `systemPrompt`/`tools` seams.

15. **Composer quick actions ride `conversation.input.dock` (client).** The
    harness declares that slot as a list above the composer card, scope
    `session`, owner `InputZone` (`dsh:
    dsh-client-ui-conversation/src/client/contract/slots.ts:305`, rendered by the
    zone at `.../src/client/skeleton/ConversationContent.tsx:169`).
    `src/client/index.js` registers one entry (`gantt-composer-actions`,
    order 15) and `src/client/composer-actions.js` renders the row: Compact, the
    skills dropdown, and the previous/next Session arrows. Every face below is
    resolved through `ctx.get`, so an absent service refuses one action instead
    of failing the entry:
    - The dock is **one flex column** above the card, shared with the shell's own
      todo (`order 0`, `.../skeleton/TodoPanel.tsx:116`), goal (`order 10`,
      `dsh: dsh-client-ui-goal/src/client/index.ts:102`) and queue (`order 20`,
      `.../queue/QueueDock.tsx:397`) docks; `list` renders its winners sorted
      ascending by `order` behind `display: contents` anchors
      (`dsh: dsh-client-ui-renderer/src/client/scoped-slots.tsx:1498-1511`), so
      the dock items are siblings in that column
      (`.../skeleton/ConversationRoot.module.css:419-427`). Items therefore
      stack and cannot cover each other, but a sibling's negative margin lands on
      whatever sorts next: the queue dock tucks itself under the card with
      `margin-bottom: -(stack-gap + 3px)`
      (`.../queue/QueueDock.module.css:21`), which only works while it stays
      last — **this entry must keep sorting before `order 20`**, and
      `tests/client/sidebar.spec.js` pins that.
    - The row reproduces the card's width axis rather than the column's: the card
      is `min(100% - 2·clearance, card-cap)` centered by its own root
      (`.../skeleton/InputBar.module.css:10,44`, variables declared on `.body` at
      `.../skeleton/ConversationRoot.module.css:472-474`, embedded overrides at
      `:480-482`), so the row uses the same two variables to land on the card's
      left stroke. Every dock card uses that axis too, inset by its own insets
      (`.../skeleton/TodoPanel.module.css:6,15`; `.../queue/QueueDock.module.css:5-21`).
    - Compact fires the bare host command straight through the Remote
      namespace: `remote.commands.execute(sessionId, '/compact', [])` (`dsh:
      dsh-commands/lib/typert.remote-client.d.ts`). Every mounted Remote
      namespace is registered as the Cordis service `remote.<namespace>` (`dsh:
      dsh-api-gateway/src/client/index.ts:765-767`), so it resolves through
      `ctx.get` exactly like `remote.skills` below. This is the RPC the
      composer's own submit transaction ends on (`dsh:
      dsh-client-ui-commands/src/client/service.ts:423`; its bare-enter
      shortcut is `runDetached` at `:466`), and the host
      appends `command/run`/`command/done` itself (`dsh:
      dsh-commands/src/index.ts:361`), so the transcript renders the command
      node a typed invocation would produce while the composer draft is never
      touched. Three answers are distinguished: `!ok` = transport failure; `ok`
      with `value === undefined` = the host resolved neither syntax nor name, so
      nothing ran and nothing was logged ("no `/compact` here"); `ok` with an
      `error` result = the host's refusal text, surfaced verbatim because the
      shell's error-surface policy keeps command failures unlocalized (`dsh:
      dsh-client-ui-plan/src/client/index.ts:130`).
    - The composer's own path is deliberately unused. `/compact` declares no
      `input` (`dsh: dsh-command-compact/src/index.ts:103`), so it never
      produces a `leadingInput` claim (`dsh:
      dsh-client-ui-commands/src/client/service.ts:295-301`), and
      `resolveClaim` (`dsh: dsh-client-ui-conversation/src/client/contract/input.ts:129`)
      lives on the per-session controller reachable only through
      `inputTriggers.sessionOf(actx)` (`dsh:
      dsh-client-ui-input-trigger/src/client/service.ts:90`) — never on
      `ctx.get('inputTriggers')`, which is the root registry
      (`registerSource`/`sessionOf`). A bare draft submit would work
      (`matchEnter` consumes the token and runs it detached, `dsh:
      dsh-client-ui-commands/src/client/service.ts:363-365`) but falls through to
      a plain message when the name is unknown; the RPC answers that question
      instead of guessing. `useInput` (`.../contract/slots.ts:399`) subscribes to
      `phase` and the owner `session.running` (`.../contract/slots.ts:449`) to
      disable the button while the composer or the agent is mid-flight.
    - `remote.skills.list({ sessionId }, signal)` (`dsh:
      dsh-client-ui-skill/src/client/index.ts:129-132`) fills the dropdown with
      exactly the set the built-in `/` menu offers; a pick only inserts the
      `/name ` literal and never sends.
    - The two trailing arrows walk the order the Workspace sidebar displays,
      resolved on every click (no render state, no subscription: the pair is
      read when the button is pressed, so a reorder is picked up immediately).
      First source is the rendering itself — the browser paints one row per
      Session as `data-row-key="session:<id>"` inside `[data-sidebar-list-area]`
      (`dsh: dsh-client-ui-workspace/src/client/rows/Rows.tsx:657`,
      `.../rows/WorkspaceBrowser.tsx:1354`), so the rows in document order are
      the displayed order for every grouping, fold state and manual drag
      position. The sidebar's view state (`groupBy`/`orderBy`/drag order,
      `.../src/client/stores.ts:19-23`, persisted as `dsh.workspace.view.v5`) is
      browser-local and unreadable from another plugin, which is why the order is
      read off the rendering rather than re-derived. When no row is painted
      (narrow layout, folded group holding the current Session), the pair falls
      back to `ctx.get('workspaces')` (service name at `dsh:
      dsh-api-workspace-controller/src/client/service.ts:126`: membership
      `WorkspaceView.sessionIds`, `dsh: .../src/types.ts:25`, plus archive and pin
      sets) and `ctx.get('sessions')` (`dsh:
      dsh-api-session-controller/src/client/sessions/service.ts:303`, a
      `reflect.provide`), reproducing that browser's default recency section:
      pinned rows lead, then newest `updatedAt` first, while archived rows and
      direct-parent subagents are skipped and only the current blank Session
      counts as a row (`dsh: dsh-client-ui-workspace/src/client/tree.ts:
      241-245,270-284`). Selection uses the Workspace UI's own navigation verb
      `uiWorkspace.openSession(id)` (`dsh:
      dsh-client-ui-workspace/src/client/navigation.ts:47,201,302`), so a
      neighbour opens exactly like a sidebar row click — the Session catalog
      itself declares "navigation belongs to view owners" and offers none.
      `src/client/session-neighbours.js` owns both sources; a boundary click
      reports through the row's hint (the buttons are never disabled).
    - The last button starts a Session: `uiWorkspace.startSession()` with no
      workspace and no options (`dsh:
      dsh-client-ui-workspace/src/client/navigation.ts:91,337`). That is the same
      verb and the same argument shape the sidebar's own New Session button
      calls (`.../rows/WorkspaceBrowser.tsx:568`), so the current Workspace is
      resolved by the service itself (falling back to the most recent one), the
      Workspace's existing blank Session is reused — an unsent draft survives —
      and the Host default preset applies. A host whose Workspace UI lacks the
      verb, or a refused creation, reports through the row's hint.
    - Every button shows a visible word beside its glyph (Compact / Skills /
      前 / 后 / 新), so the press target is the whole pill rather than a narrow
      glyph; the full sentence stays in `title` and `aria-label`. Buttons are
      direct children of the one toolbar row so the row wraps as a unit.
    The docked composer contains fixed overlays (`.../contract/slots.ts:333-336`),
    so the menu expands in flow rather than portalling one.

## 3 · Rules

1. **The client artifact stays one file; its sources are modules.** DSH derives
   the client artifact revision from `exports["./client"]` metadata only —
   mtime, ctime, size (`dsh: dsh-client-modules/lib/index.js:222-228`) — and serves
   chunks with `public, max-age=31536000, immutable` (`dsh:
   dsh-client-modules/lib/index.js:188`). Splitting the *entry* into
   runtime-loaded chunks would leave the revision unchanged and the browser on
   old bytes. The plugin therefore keeps one entry artifact, `lib/client.js`,
   and gets small files on the source side instead: `scripts/build-client.mjs`
   (rolldown) bundles `src/client/` into that single classic script, React left
   external for the loader-injected `require`. The artifact is gitignored build
   output: `prepare`, `pnpm run build`, `pnpm run deploy`, and `pnpm run e2e`
   all rebuild it, and the e2e artifact spec pins the single-loader /
   no-module-syntax contract. The build skips the write when the rendered
   bundle equals the current file, because client-hmr reacts to mtime/size:
   rewriting identical bytes would reload every open page, and the check gate
   rebuilds on every run. The former 4800-line ratchet cap is retired in
   favour of the <1000-line per-file rule (decision in
   `docs/development.md`).
2. **One SQLite writer per database file.** One `GanttStore` is opened per DSH
   process in `apply()` and closed through `ctx.effect`. WAL allows concurrent
   readers, not concurrent writers: two DSH processes sharing one `$DSH_HOME`
   and one `tasks.db` can hit `SQLITE_BUSY`/`database is locked`. There is no
   cross-process arbitration; run one DSH process per database file or give each
   instance its own `DSH_GANTT_DB`.
3. **One working tree; the snapshots are provenance.** The Gantt page, the day
   bundle, and the context export read the unified tree in `tasks`
   (`kind='track' | 'node' | 'task'`). `tracks` and `nodes` keep the imported
   snapshot and the `(kind, ref)` upsert key; they are never rendered as a
   second tree. The daily brief is a derived snapshot in `daily_briefs`, not a
   second task tree. A new read surface must follow the same rule, otherwise the
   two-dataset split that schema v3 removed comes back.
4. **Locale dictionaries stay complete and in parity.** `DICT_EN` and `DICT_ZH`
   are registered once through `ctx.locale.register(NS, DICTS)` and every
   visible string goes through `t(...)`/`ctx.locale.bind(NS)`. Both
   dictionaries carry the same keys with no unused entries — the client test
   suite asserts parity; a missing key silently falls back, so a parity gap is a
   bug, not a graceful degradation.
5. **Errors are JSON, never HTML.** Every route returns
   `{ok:false,error}` with a 4xx/5xx status and `cache-control: no-store`; a
   non-Gantt throw maps to 500. The page shows an error banner plus a retry
   action instead of stale data.
6. **No second listener and no auth bypass.** Do not add a static server, a
   WebSocket, or an unauthenticated route to make development easier; the host
   half must stay inside the harness's `/api` channel on every release.
7. **Theme through tokens.** Colors and surfaces come from the harness's
   `--dsw-alias-*` theme tokens (plus `color-mix` for tints), so light/dark
   themes and host theme changes are inherited without a plugin theme state.
8. **Limitation — stale parent rollups.** `recomputeAncestors()` persists
   derived `start_date`/`end_date`/`progress`/`status` into every ancestor row,
   but `buildTree()` re-derives a node only while it *currently* has children.
   When the last child of a parent is moved away or deleted, the now-childless
   parent keeps the last rolled-up values (for example `done`/100% with no
   children), and the authored values it had before its first child are
   overwritten and unrecoverable. The behavior is pinned by
   `tests/store/crud.spec.js` ("retains the last rolled-up values when the final
   child moves away"). A fix needs a schema/design change and is not scheduled;
   do not rely on authored parent values surviving their first child.
9. **Assistant tools write, and the store is the guard.** The conversation
   model can create children (`gantt_decompose`), append a sibling
   (`gantt_create_task`), record an unshaped idea through `gantt_create_task`
   with `inspiration` and no `doneWhen`, record a round association without a
   tree write (summary-only `gantt_update_task`), change a task including dates and full metadata
   (`gantt_update_task`), delete a task subtree (`gantt_delete_task`), read
   plan/health views (`gantt_context` views), and change plan blocks or import
   the tracker (`gantt_plan`) directly. The guard is not an approval prompt but the
   store: status vocabulary, date ranges, hierarchy rules, and one
   transaction per write all still apply, and tools return the resulting message
   to the model. Each write also appends a `task_events` row with the session id
   and turn, so the task remains traceable; task deletion cascades to its events.
   The plugin itself calls no model; its protocol contribution is prompt text,
   not a model call.

10. **Point numbers are permanent slots.** A task's dotted number derives from
    its `sort_order` slot under its parent, assigned on create or move and never
    revised: an insert appends after the current siblings, a delete leaves the
    slot empty forever, and a re-import keeps every existing row's slot. A v11
    database is normalized once to contiguous `0..n-1` slots in exactly the
    order the old index-based renderer showed, so no visible number changes.

## 4 · Limitations

- **No auto-scheduler.** The tracker's scheduling meta-tasks M1–M3 are frozen
  (`RULES.md:341-351`). The daily brief productises the M3 direction only as a
  deterministic heuristic for today's windows; there is no ranking model, no
  direction scoring, and no week-level optimiser. `decompose` and `schedule`
  still place only the nodes the user names into the day the user names.
- **The stored daily brief is a morning snapshot.** Until a manual recompute or
  the next 08:00 run, the report reflects the tree as it was when generated, so
  later status edits do not move its picks. This is deliberate (the report is a
  plan for the day, not a live view) but it can look stale after edits.
- **No windows for an unknown day kind without blocks.** The template covers
  `workday` and `weekend`; an `unknown` day with no plan blocks yields an empty
  window list plus a diagnostic note. Import the day plan or classify the day to
  get picks.
- **The 08:00 recompute needs the host running.** The scheduler is an in-process
  `setTimeout` to the next 08:00 in the task-day zone, unref'ed and disposed
  with the plugin. A host that is down at 08:00 misses that run; the manual
  recompute route is the fallback, and nothing recomputes in the background.
- **The daily brief is a heuristic, not a solver.** It can leave windows
  unfilled (reported in `unfilled`, with English diagnostics in `notes`) and it
  cannot reorder the week or score directions. Rotation fairness only looks at
  the stored reports the database still has (up to 30).
- **Depth is not capped.** A task tree may nest as deep as the work needs;
  only the 100-children-per-write cap remains. The tracker's prose still says
  depth is not meant to exceed 3 levels below a track ("深度不设上限，但不超过
  3 层…再深说明 1.8.3 本身没想清，回头拆它"), which is authoring guidance, not
  a store guard.
- **Stale tracker rows with children survive re-import.** A `(kind, ref)` row
  that no longer exists in the markdown is removed only when none of its
  children survive the same import. If the user decomposed it, the row and its
  children stay, with the last imported content — the import will not delete
  user work.
- **Imported nodes have no landing/estimate/category/inspiration.** The
  tracker's node table only carries id, track, title, state, dates, `dep`, and
  `done_when`; the extra tree metadata is a plugin-side extension. It starts
  empty on import and is filled by an update or a decomposition, so do not
  expect a fresh import to reproduce those fields from the tracker.
- **`持续` means today.** The tracker writes an open-ended end as `持续`; the
  parser stores no end date and materialization ends the row at the import day,
  so the bar ends at today. It only advances when the tracker is imported
  again.
- **User status survives unless the tracker state changed.** Re-import rewrites
  content fields always, but `status`/`progress` are overwritten only when the
  raw tracker `state` changed since the previous import; `links` is never
  written by the importer. This keeps UI status clicks and links intact across
  imports.
- **Task-created plan blocks are not re-imported.** A block created by
  `task/decompose` or `task/schedule` has `source='task'`; the import only
  rewrites `source='schedule'` rows. Mark its status on the Today page like any
  other block; only deleting the block itself removes it.
- **The tracker import is a pull, not a sync.** The page shows the state as of
  the last import; `SCHEDULE.md` right-shifts daily in the source system, so a
  stale page is expected until **Import plan** runs again. Failures are a
  readable `400`, never a partial import (one transaction).
- **The import follows the tracker's markdown shape.** Headings, column order,
  and the `MM/DD 周X` day-heading convention are the contract; a format change
  in the tracker degrades to fewer parsed blocks rather than an error. The
  markdown itself is never modified.
- **The right-rail tab needs `dsh-better-sidebar`.** A host without that plugin
  never resolves the `betterSidebar` injection, so the compact tree tab does
  not appear; the full `/gantt` page and every route still work. The tab is not
  a second application: it is a registered sidebar tab component.
- **Assistant tools need a host tools service.** A host without the `tools`
  service simply gets no assistant tools; the HTTP API and pages still work.
  Tool registration is global, but the context is per conversation via the
  `focus` row, so a conversation without focus gets the whole-tree fallback.
- **Assistant tool writes are not separately approved.** They are normal store
  calls over SQLite; `gantt_plan { action: "import" }` also reads the tracker
  markdown directory, as the HTTP import route does, but there is no shell
  access. The store's validation and transactions are the guard. A model with
  tool access can modify or delete tasks; treat the model's tool permissions as
  the real control surface.
- **No trajectory backfill.** `task_events` starts empty when the feature is
  installed; tasks created or changed before that have no recorded session/turn
  provenance. Events are append-only and are deleted with their task.
- **Stale parent rollups** when a parent loses its last child (§3.8).
- **Concurrent DSH processes must not share one SQLite file** (§3.2).
- **i18n is `en` + `zh` only.** The harness may offer more UI languages; plugin
  strings fall back to the registered English dictionary.
- **No npm publication.** The package is `private` and `UNLICENSED`; releases
  are GitHub tags/releases, and installation is by repository path.
- **Rendering is not covered by automated tests.** jsdom proves behavior;
  paint, layout, and theme inheritance need the manual GUI checklist in
  `docs/development.md`.

## 5 · Re-verification

A DSH upgrade is not supported until [runbooks/dsh-upgrade.md](runbooks/dsh-upgrade.md)
passes and a dated record is added under [notes/](notes/README.md). The record
carries the versions, the checks run, the result, and any seam drift; this page
then gets only the facts that changed (verified release, date, and any seam,
rule, or limitation edit).
