# Verification records

Dated, append-only records of compatibility work: one file per pass or
investigation, named `YYYY-MM-DD-<topic>.md`. They are the evidence behind
[compatibility.md](../compatibility.md). The contract is rewritten when a fact
changes; a record is never rewritten to look better — a correction is a new
record or a dated line in the existing one.

## What belongs here

- A DSH re-verification pass ([runbooks/dsh-upgrade.md](../runbooks/dsh-upgrade.md)).
- A seam investigation that changes how a cited `dsh:` path is read.
- A compatibility incident, for example a schema refusal after a mixed install.

## What does not

- Product behavior, setup, and API reference (`development.md`, `api.md`).
- Plans that outlive the round: keep them in the task system, or add
  `docs/proposed/YYYY-MM-DD-<topic>.md` on first use. Empty directories are not
  created ahead of need.
- A copy of a record inside the contract.

## Record header

| Field | Value |
| --- | --- |
| Status | `PASS` / `PARTIAL` / `FAIL` |
| Date | `YYYY-MM-DD` |
| Plugin | the checkout's `package.json` version |
| DSH | `dsh --version` |
| Node | `node -v` |
| Schema | `SCHEMA_VERSION` in `src/host/store/db.js` |
| Supersedes | link to the previous record, or `—` |

## Index

| Date | DSH | Plugin | Status | Summary |
| --- | --- | --- | --- | --- |
| 2026-11-16 | 0.2.2-rc.1 | 1.5.0 | PASS (historical) | Automated gate plus disposable-profile host acceptance through the 1.5.0 round; reconstructed from the old `compatibility.md` header |
| 2026-11-29 | 0.2.2-rc.5 | 1.8.9 | PARTIAL | Automated gate passes; docs audit fixed stale copies; client seam citations need re-location; full acceptance pending |
| 2026-11-30 | 0.2.2-rc.5 | 1.8.9 | PARTIAL | Gate, disposable install, all 28 routes, schema 11, and timezone overrides pass; client citations moved to `src/`; GUI, live slots, and native prompt context not run |
| 2026-12-10 | 0.2.2-rc.5 | 1.8.10 | ACCEPTED (scoped) | New client seam `conversation.input.dock` for the composer shortcut row; gate green, seam verified by installed-source read plus 25 unit cases; no upgrade pass rerun |
| 2026-12-10 | 0.2.2-rc.5 | 1.8.10 | ACCEPTED (scoped) | Dock placement refinement: order 30 → 15 (queue dock owns the card tuck), row re-anchored to the composer card's width axis; gate green, 27 unit cases, `< 20` order pinned by test |
| 2026-12-10 | 0.2.2-rc.5 | 1.8.10 | ACCEPTED (scoped) | Compact button moved from the chip-restore claim gate to `remote.commands.execute` (the old lookup targeted the root trigger service, threw, and reported a bogus failure); 27 unit cases, draft no longer touched |
| 2026-12-10 | 0.2.2-rc.5 | 1.8.10 | ACCEPTED (scoped) | Previous/next Session arrows in the same row: `WorkspaceView.sessionIds` order plus the Session catalog, selection through `uiWorkspace.openSession`; 10 + 11 unit cases, both files at 100% coverage |
| 2026-12-10 | 0.2.2-rc.5 | 1.8.10 | ACCEPTED (scoped) | Same arrows revised: order read from the sidebar rows themselves (`data-row-key="session:<id>"` under `[data-sidebar-list-area]`), resolved per click instead of per render, catalog recency order as the fallback when no row is painted; 19 + 39 unit cases |
| 2026-12-10 | 0.2.2-rc.5 | 1.8.10 | ACCEPTED (scoped) | Arrows gain visible 「前」「后」 words for a wider press target, plus a `+ 新` button calling `uiWorkspace.startSession()` (same call as the sidebar's own New Session); 45 unit cases, five labels pinned in order |
| 2026-12-15 | 0.3.0-rc.2 | 1.9.0 | PASS (recovered) | Schema 15 restart: old 1.9.0 sidecar (schema 14) refused the v15 database, `gantt-mcp` BackOff 288 restarts; same-version tarball rebuilt with schema 15 and `runtime/1.9.0` re-extracted; pod `2/2` Running |
