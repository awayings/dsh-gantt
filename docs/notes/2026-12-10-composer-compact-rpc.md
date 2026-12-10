# Compact button — from claim gate to the commands Remote

| Field | Value |
| --- | --- |
| Status | **ACCEPTED** (corrects a seam choice in [the quick-actions record](./2026-12-10-composer-quick-actions.md)) |
| Date | 2026-12-10 |
| Plugin | `1.8.10` (`main`, working tree) |
| DSH | `0.2.2-rc.5` installed; verified line stays `0.2.2-rc.1` per [compatibility §5](../compatibility.md) |
| Node | `v24.22.2` |
| Schema | `11` (unchanged) |
| Contract | [compatibility §2 item 15](../compatibility.md) |

## Symptom

Clicking **压缩 / Compact** showed the in-flight title and then the inline hint
"压缩命令没有启动，请重试" (`composer.compact.failed`). Nothing ever ran, so no
command node appeared in the transcript.

## Cause

The earlier record gated the button on
`InputTriggerController.resolveClaim('/compact', signal)`, resolved per click as
`ctx.get('inputTriggers')`. That lookup returns the **root service**
`InputTriggerService`, whose only members are `registerSource` and
`sessionOf(actx)` (`dsh-client-ui-input-trigger/src/client/service.ts:31-120`);
`resolveClaim` lives on the per-session `InputTriggerController`, reachable only
through a session-scoped Context. The call therefore threw
`TypeError: triggers.resolveClaim is not a function`, and the `catch` reported
the generic failure hint — a self-inflicted error, not a host condition.

Two independent reasons make the claim gate wrong even with the controller in
hand:

1. `/compact` declares no `input` (`dsh-command-compact/src/index.ts:103`), and
   `claimOf` returns `undefined` for any host command without one (`dsh:
   dsh-client-ui-commands/src/client/service.ts:295-301`). A bare command can
   never be claimed, so the gate could only ever refuse.
2. `resolveClaim` is the *chip-restore* seam: it resolves a persisted command
   chip's claim without acting on it (`.../contract/input.ts:124-129`). Nothing
   about restoring a chip is involved in a one-click invocation.

## Fix

The row now fires the host command directly through the commands Remote:

```
remote.commands.execute(session.sessionId, '/compact', [])
```

This is the same RPC the composer's own submit transaction ends on (`dsh:
dsh-client-ui-commands/src/client/service.ts:423`, bare-enter shortcut
`runDetached` at `:466`), and `dsh-client-ui-plan` already drives a command this
way from a composer slot (`.../src/client/index.ts:122`, the plan chip's exit
action). Namespace services are registered as `remote.<namespace>` (`dsh:
dsh-api-gateway/src/client/index.ts:765-767`), so the plugin reaches it through
the existing `ctx.get` per-click resolver, exactly like `remote.skills`.

Host-side (`dsh: dsh-commands/src/index.ts:361`) the call parses the line,
resolves the definition, appends `command/run`/`command/done`, and runs the
handler, so the transcript renders the same command node a typed `/compact`
would. Three answers are distinguished in the UI:

| Host answer | Meaning | Row shows |
| --- | --- | --- |
| `!result.ok` | transport/admission failure | `composer.compact.failed` |
| `ok`, `value === undefined` | neither syntax nor name resolved; nothing ran, nothing logged | `composer.compact.unavailable` |
| `ok`, `result.kind === 'error'` | handler refusal (`busy`, `changed`, `summary`, …) | the host text, verbatim |

The verbatim host text follows the shell's error-surface policy — those strings
are deliberately not localized (`dsh-client-ui-plan/src/client/index.ts:130`).

Consequences worth noting:

- The composer draft and its attachments are no longer touched, so the
  "clear the composer first" guard and its string are gone; a half-typed message
  now survives a compaction. `useInput` subscriptions drop to `phase` alone.
- Nothing can fall through to a plain message: the refusal path never mutates the
  draft, and an unknown name is reported instead of submitted.
- `matchEnter` would also have worked for a bare draft submit (`dsh:
  dsh-client-ui-commands/src/client/service.ts:363-365`) but sends the literal
  `/compact` as a user message when the name is unknown. The RPC answers the
  existence question directly, which is why it is preferred.

## What ran

- `tests/client/composer-actions.spec.js` (27 cases): the command is fired once
  with `['/compact', []]` and the composer actions stay untouched; each of the
  three host answers maps to its own hint; a transport rejection and a thrown
  execute report the failure hint; a missing `remote.commands`, a missing
  `ctx.get`, a running agent and a busy submission each refuse without calling
  the host; the draft no longer disables the button; the in-flight press is
  ignored. `src/client/composer-actions.js` reads 100 % on all four coverage
  axes.
- `pnpm run check` (lint, typecheck, per-file coverage, e2e) — see the commit.

## Not covered here

- No browser-level drive from this side: the live page is verified by the user
  clicking the button after a reload. The RPC shape, the namespace service key,
  and the host lifecycle appends are verified by the installed-source read above.
- The row still refuses while `session.running` or `phase !== 'plain'`; the host
  would answer `busy` anyway, and refusing earlier keeps the transcript clean.
