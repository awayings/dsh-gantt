# Composer quick actions — new client seam

| Field | Value |
| --- | --- |
| Status | **ACCEPTED** (scoped: one new client seam, no upgrade pass) |
| Date | 2026-12-10 |
| Plugin | `1.8.10` (`main`, working tree) |
| DSH | `0.2.2-rc.5` installed; verified line stays `0.2.2-rc.1` per [compatibility §5](../compatibility.md) |
| Node | `v24.22.2` |
| Schema | `11` (unchanged) |
| Contract | [compatibility §2 item 15](../compatibility.md) |

## What changed

One new client seam: the plugin now occupies `conversation.input.dock` to render
a shortcut row above the main composer (one-click `/compact` plus a dropdown of
the Session's user-invocable skills). No host route, tool, MCP surface, or schema
changed, so the API/MCP contracts and the worker guide are untouched.

## What was read (installed rc.5 sources)

- `conversation.input.dock` is a full-width **list** slot, scope `session`, owner
  `InputZone` — declared at `dsh-client-ui-conversation/src/client/contract/slots.ts:305`
  and `.../src/client/apply.ts:352`, rendered by the zone at
  `.../src/client/skeleton/ConversationContent.tsx:169`.
- Session standard props for the dock: `useConversation`, `useInput`,
  `inputActions` (`.../contract/slots.ts:395-402`); `InputZone` owner values are
  `{ session, input }` (`.../contract/slots.ts:449`).
- `InputActions` verb set (`.../contract/input.ts:264-293`): `insertText(text,
  span)`, `setDraft(text)`, `captureInsertion()`, `submit()`.
- `InputState` fields used for gating (`.../contract/input.ts:306-326`): `draft`,
  `phase`, `attachmentIds`.
- `InputTriggerController.resolveClaim(token, signal)` (`.../contract/input.ts:129`)
  — resolves the claim a command chip names without acting on it; this is what
  makes the compact button safe (an unclaimed draft submit would otherwise fall
  through to a plain message).
- `remote.skills.list({ sessionId }, signal)` (`dsh-client-ui-skill/src/client/index.ts:129-132`)
  — the same call the built-in `/` menu makes; the host filters to
  user-invocable skills.

## What ran

- **Gate.** `pnpm run check`: lint, typecheck, per-file client coverage,
  e2e 13 files / 41 tests. Passed; tree `b5692b79e094`.
- **Unit.** `tests/client/composer-actions.spec.js` (25 cases) covers the claim
  gate, the 5 s claim timeout, every disabled reason, the skill menu lifecycle
  (loading/ready/empty/unavailable/error + retry), stale-settlement abort,
  unmount abort, Escape/outside-press closing, and the degraded host without a
  service resolver. `src/client/composer-actions.js` reads 100 % on all four
  coverage axes.
- **Registration contract.** `tests/client/sidebar.spec.js` now asserts the five
  registrations including the dock entry (`order: 30`).

## Not covered here

- No browser-level drive of the real shell. The dock entry was verified by the
  installed-source read above; the visual row is verified by loading the live
  page after `pnpm run deploy` and reloading.
- The seam is registered unconditionally; when `inputTriggers` or
  `remote.skills` is missing the affected action refuses with an inline hint
  instead of the entry vanishing. That degradation path is unit-tested, not
  observed on a host that actually lacks those services.
