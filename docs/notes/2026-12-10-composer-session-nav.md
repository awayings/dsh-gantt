# Previous/next Session arrows in the composer quick actions

| Field | Value |
| --- | --- |
| Status | **ACCEPTED** (scoped; adds a feature to the row recorded in [the quick-actions record](./2026-12-10-composer-quick-actions.md)) |
| Date | 2026-12-10 |
| Plugin | `1.8.10` (`main`, working tree) |
| DSH | `0.2.2-rc.5` installed; verified line stays `0.2.2-rc.1` per [compatibility §5](../compatibility.md) |
| Node | `v24.22.2` |
| Schema | `11` (unchanged) |
| Contract | [compatibility §2 item 15](../compatibility.md) |

## Request

Two arrows beside **压缩 / Compact** and **技能 / Skills** that move to the
previous and next Session of the current Workspace.

## Seam

The Session catalog offers no navigation at all: `ISessions` says so outright —
"Host catalog and local reference-source counts; **navigation belongs to view
owners**" (`dsh: dsh-api-session-controller/src/client/contract/sessions.ts:66-69`).
The Workspace browser is the owner, and it does not publish its rows: the
grouping/order derivation is internal to `dsh-client-ui-workspace`
(`.../src/client/tree.ts`), and its `manual | updated` order preference is
browser-local store state (`.../src/client/stores.ts:19,24`) no other plugin can
read.

What *is* published:

| Face | What it answers | Citation |
| --- | --- | --- |
| `ctx.get('workspaces').list` | Workspace rows, membership, Host manual order, archive and pin sets | `dsh: dsh-api-workspace-controller/src/client/service.ts:126` (service name), `.../src/types.ts:25` (`sessionIds`) |
| `ctx.get('sessions').list` | one row per catalogued Session: `id`, `displayTitle`, `origin`, `blank` | `dsh: dsh-api-session-controller/src/client/sessions/service.ts:303` (`reflect.provide('sessions')`) |
| `ctx.get('uiWorkspace').openSession(id)` | select a Session and show its Conversation as one navigation action | `dsh: dsh-client-ui-workspace/src/client/navigation.ts:47,201,302` |

`WorkspaceView.sessionIds` is documented as "Sessions accounted to this Workspace
in **manual order**", and the sidebar renders pinned rows ahead of that order
inside each group (`.../tree.ts:270-284`). That pair is enough to reproduce what
the row needs, which is the *previous/next member*, not a full browser.

## Decision

`src/client/session-neighbours.js` derives the pair; the row only renders it.

- The owning Workspace is the first one whose `sessionIds` include the current
  Session. No owner (or a row that has not been pulled yet) means no neighbours —
  the buttons disable rather than fall back to a global list, because the request
  scopes navigation to the Workspace.
- Membership copies the sidebar's top-level rules (`.../tree.ts:241-245`):
  archived rows are skipped, `origin === 'subagent'` rows are reached through
  their parent, and only the *current* blank Session counts as a row.
- Order is the Host manual order with pinned rows leading, matching that
  browser's default grouping.
- Selection calls `uiWorkspace.openSession`, so a neighbour opens exactly like a
  sidebar row click, including draft handoff and selection persistence.
- Both catalogs are **subscribed**, not sampled on click: a boundary therefore
  reads as a disabled button instead of a click that silently does nothing. The
  pair keeps its object identity when the ids and labels are unchanged, so
  unrelated catalog traffic does not re-render the row.

## Deliberate limits

- A browser switched to the `updated` order setting still gets the Host manual
  order from these arrows — that preference is not readable from a plugin. The
  arrows are a second, coarser path, not a mirror of that browser.
- Neighbours never cross Workspace boundaries, and subagent Sessions are never
  neighbours.
- No keyboard shortcut is registered: the request asked for buttons, and a
  global binding would collide with the shell's own catalog.

## What ran

- `tests/client/session-neighbours.spec.js` (10 cases): manual order and both
  boundaries, archived/subagent/blank filtering (including the current blank),
  pin-led order, a Session outside every Workspace, a hidden current row, a
  member whose catalog row has not arrived, and a second Workspace's members.
- `tests/client/composer-actions.spec.js` (38 cases, 11 new): the arrows open
  neighbours once each, disable at a boundary with the localized "why", name
  the target in the tooltip, follow an archive pulse and a rename pulse, degrade
  when either catalog or the selection verb is absent, report a refusing verb,
  unsubscribe on unmount, and label in Chinese.
- Coverage: `composer-actions.js` and `session-neighbours.js` both
  100/100/100/100; `pnpm run check` green (see the commit for the run).
- Not covered: a live browser click-through. The deployed client bundle is not
  reachable from this CLI (`/plugins/.../client.js` answers 404 there), so the
  visual pass is the user's.

## Revision 1 — read the displayed order, per click

Two things above did not survive contact with the real sidebar, and both are
superseded here.

**Order.** The first cut walked the Host manual order (`WorkspaceView.sessionIds`)
with pinned rows leading, on the assumption that this is what the sidebar shows.
It is not: that browser defaults to `orderBy: 'updated'`
(`.../src/client/stores.ts:19,24`), so a Session the user sees right next to the
current one can be far away in membership order — the button then "skips" it
(reported against `session-04a7fc05-29ac-40d2-933b-27750b67fc7d`). The setting is
browser-local (`dsh.workspace.view.v5`), and the whole derivation that applies it
is internal, so no catalog re-implementation can be trusted to agree with it.
What *is* readable is the rendering: the browser paints every Session row as
`data-row-key="session:<id>"` under `[data-sidebar-list-area]`
(`.../src/client/rows/Rows.tsx:657`, `.../rows/WorkspaceBrowser.tsx:1354`), with
no virtualization. Rows in document order are therefore the displayed order for
every grouping mode, fold state and manual drag position, and reading them needs
no knowledge of the view state.

**Timing.** The first cut subscribed to both catalogs and cached the pair per
render, which is also why a boundary had to render as a disabled button. Both are
gone: the click resolves the pair from whatever is on screen at that moment
(`src/client/session-neighbours.js`: `displayedSessionIds` → `clickTarget`), and
a boundary answers with the row's hint instead of a dead button. Read on click,
not per render, the arrows follow reordering, renaming and archive pulses without
any subscription at all.

When no row is painted — narrow layout, or the current Session inside a folded
group — `clickTarget` falls back to the catalog derivation from the first cut
(owning Workspace, pinned first, newest `updatedAt` first), so the arrows still
work where the sidebar is not visible.

### What changed in the tests

- `tests/client/session-neighbours.spec.js` (19 cases): the 11 catalog cases
  stay, plus `displayedSessionIds` (paint order, unmarked root, no rendering,
  non-Session rows) and `clickTarget` (painted order beating catalog order, a
  painted boundary, the folded-row fallback, and the no-rendering fallback in
  both directions).
- `tests/client/composer-actions.spec.js` (39 cases): two new ones paint a real
  `[data-sidebar-list-area]` in the jsdom document — one walks a manual order the
  catalogs cannot reproduce, one reports a painted boundary and then, with the
  list removed, falls back to the catalogs.
- Still not covered: a live browser click-through (the deployed bundle is not
  reachable from this CLI); the visual pass remains the user's.
