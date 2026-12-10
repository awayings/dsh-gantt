# Composer quick actions — dock column placement

| Field | Value |
| --- | --- |
| Status | **ACCEPTED** (refines [compatibility §2 item 15](../compatibility.md); no new seam) |
| Date | 2026-12-10 |
| Plugin | `1.8.10` (`main`, working tree) |
| DSH | `0.2.2-rc.5` installed; verified line stays `0.2.2-rc.1` per [compatibility §5](../compatibility.md) |
| Node | `v24.22.2` |
| Schema | `11` (unchanged) |
| Contract | [compatibility §2 item 15](../compatibility.md) |

Supersedes two facts in
[the earlier record](./2026-12-10-composer-quick-actions.md): the dock entry now
registers at `order: 15`, not `30`, and its row no longer spans the whole column.

## What changed

- **Order 30 → 15.** The dock is a single flex column shared with the shell's
  todo, goal, and queue docks. The queue dock (order 20) ends with
  `margin-bottom: -(stack-gap + 3px)` (`dsh:
  dsh-client-ui-conversation/src/client/queue/QueueDock.module.css:21`) so its
  panel tucks under the input card as one attached surface. That tuck belongs to
  the *last* dock item; registering after it pulled this row up underneath the
  queue panel. Order 15 puts the row between the goal bar (10) and the queue (20),
  which is still immediately above the card whenever the queue is empty (the
  queue renders nothing without items).
- **Row on the card's width axis.** The stack spans the whole column, so a
  full-width row hugged the pane edge, far left of the card. The row now
  reproduces the card's own axis: `width: calc(100% - 2 * clearance)` capped by
  the card cap, `margin: 0 auto` — the card's left stroke, in both the docked and
  the hero stack and in the embedded variant.
- The skills menu is width-capped (`min(420px, 100%)`) instead of stretching to
  the card width, and stays in flow.

## What was read (installed rc.5 sources)

- The stack: `.composerStack` is `display: flex; flex-direction: column` with a
  `6px` gap (`.../skeleton/ConversationRoot.module.css:419-427`); the dock slot is
  rendered inside it (`.../skeleton/ConversationContent.tsx:169`).
- The width axis the card itself uses: `--dsh-composer-card-max-width` /
  `--dsh-composer-side-clearance` / `--dsh-composer-dock-inset` declared on
  `.body` (`.../skeleton/ConversationRoot.module.css:472-474`, embedded overrides
  at `:480-482`), consumed by the card (`.../skeleton/InputBar.module.css:10,44`)
  and by every dock card (`.../skeleton/TodoPanel.module.css:6,15`;
  `.../queue/QueueDock.module.css:5-21`).
- Dock item orders and their geometry assumptions: todo `0`
  (`.../skeleton/TodoPanel.tsx:116-117`), goal `10`
  (`dsh: dsh-client-ui-goal/src/client/index.ts:102-105`), queue `20`
  (`.../queue/QueueDock.tsx:397-401`).
- A `list` slot renders its winners sorted ascending by `order`, each behind a
  `display: contents` anchor, so the dock items are direct flex children of the
  stack (`dsh: dsh-client-ui-renderer/src/client/scoped-slots.tsx:1498-1511`).
  Consequences used here: siblings stack (the row can never cover the todo panel),
  and a sibling's negative margin lands on whatever sorts next.

## What ran

- **Gate.** `pnpm run check`: lint, typecheck, per-file client coverage, e2e.
- **Unit.** `tests/client/composer-actions.spec.js` (27 cases): two new cases pin
  the row's width axis and the in-flow contract (no `position`/`z-index` on the
  row or the menu; `flex: none` on the row; capped menu width).
  `tests/client/sidebar.spec.js` asserts `order: 15` and, explicitly,
  `order < 20` — the queue dock's tuck is a harness invariant this plugin must
  respect, so a future edit that re-sorts the row after the queue fails the gate.

## Not covered here

- No browser-level drive. The left-edge alignment is computed from the card's own
  width axis rather than measured in a live page; the visual check is loading the
  live page after `pnpm run deploy`.
- The interaction with a *populated* queue strip is reasoned from
  `QueueDock.module.css:21` plus the registry sort order, not observed.
