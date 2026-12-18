# Contributing to dsh-gantt

`dsh-gantt` is a DeepSeek Harness Web UI plugin: a hierarchical task Gantt page
backed by SQLite and an authenticated JSON API. Bug reports, compatibility
reports, and patches are welcome.

[AGENTS.md](AGENTS.md) is the engineering policy and wins over this page on any
conflict. [docs/development.md](docs/development.md) covers setup, the
toolchain, and verification in depth.

## Setup

- Node satisfying `engines.node` in `package.json` (`^22.19.0 || >=24.0.0`; the
  DSH releases we support need `>=24.9.0`), plus `git` and `pnpm`.
- A DeepSeek Harness install to check the plugin in the real UI; the verified
  set is the contract in [docs/compatibility.md](docs/compatibility.md), backed
  by the dated records in [docs/notes/](docs/notes/README.md).
- `pnpm install`, then `pnpm run check --full` once to confirm the toolchain.
- Read the doc that governs what you are touching: [docs/api.md](docs/api.md)
  for routes, [docs/compatibility.md](docs/compatibility.md) for harness seams
  and supported versions, [docs/schema-migrations.md](docs/schema-migrations.md)
  for schema changes, [README.md](README.md) for user-visible behavior.

## Workflow

`main` is the only long-lived branch and the working branch — there is no pull
request step. `main` blocks force-pushes and deletion.

1. Edit the source under `src/host/` or `src/client/`. Host modules run as-is
   from the checkout; after `src/client/` edits run `pnpm run build` (rolldown
   writes the gitignored `lib/client.js`, the single browser artifact).
2. `pnpm run static` runs on every commit (lint + typecheck, ~3 s).
3. While iterating, `pnpm run check:fast` runs static plus the unit tests that
   depend on the changed source/test files (`scripts/check-fast.mjs` wraps
   `vitest related`; no coverage or e2e): seconds, not the full gate. Coverage thresholds and e2e
   stay at the outer gate.
4. Before pushing, run `pnpm run check` explicitly: lint, typecheck, unit
   coverage thresholds, and the end-to-end suite in parallel, ~75-80 s cold.
   A green run is cached in `.tmp/check.stamp`; the `pre-push` hook reuses it
   for the exact pushed tree (and refuses a tree that does not match), so the
   push does not re-run the gate. `--full` forces a run.
5. Commit with [Conventional Commits](https://www.conventionalcommits.org/)
   (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`), English,
   imperative subject, one concern per commit, then `git push`.
6. When the change belongs to a Gantt task — the task focused in the Gantt tab,
   or the task the session is working under — end the subject with its point
   number:

   ```text
   <type>(<scope>): <imperative subject> (<point number>)

   feat(today): keep the plan row bold on hover (1.8.1)
   fix(api): reject progress above 100 (3.5.4)
   docs(workflow): describe the pinned-profile dev loop (3.5.4)
   ```

   The point number is the only stable handle that ties a commit to the task
   tree, the trajectory, and the Gantt page; a bare commit cannot be traced
   back. Omit it for work that is not on the tree (tooling, release chores).
7. Never use `--no-verify`, never force-push `main`, and never push a red or
   uncommitted tree — the hook refuses it anyway.

If you only have read access, fork and open a pull request; it is reviewed and
squash-merged under the same gate.

## What a change needs

- **Tests.** Behavior changes need tests; hostile input and validation failures
  count as behavior. Run the narrowest spec first
  (`pnpm exec vitest run tests/<area>/<name>.spec.js -t "<case>"`). When a
  change crosses a real seam — the module-loader artifact, a request over the
  wire, persistence across a restart — extend `tests/e2e/` too
  (`pnpm run e2e`), and keep that suite small.
- **UI changes** also need the manual checklist in `docs/development.md`
  (desktop down to ~390 px, both locales, light and dark, a long tree) and a
  screenshot attached to the issue or commit.
- **Compatibility.** Do not change the JSON API, the DB schema, or user-visible
  behavior in a breaking way. When a change is compatibility-relevant, update
  `docs/compatibility.md` in the same commit; it is a contract, so rewrite the
  facts that changed instead of appending a release note. A DSH re-verification
  is a dated record under `docs/notes/` (procedure:
  [docs/runbooks/dsh-upgrade.md](docs/runbooks/dsh-upgrade.md)). Keep one
  working tree: new read surfaces use `tasks` (tracks/nodes are import
  snapshots), and a schema change
  needs an append-only migration plus the one-time backfill rule. The daily
  report is a stored snapshot refreshed by recompute, a native conversation's
  assistant tools write through the store where validation is the guard, and
  "today"/08:00 resolve in the task-day zone (`DSH_GANTT_TZ`, default
  `Asia/Shanghai`), not the host zone.
- **i18n.** `src/client/i18n/en.js` and `src/client/i18n/zh.js` must contain the
  same keys with no unused entries.
- **File size.** Every source and test file stays under 1000 lines; split by
  concern when a file grows. The browser artifact is produced by the existing
  `scripts/build-client.mjs` (rolldown) — `lib/` is build output and stays
  gitignored.
- **Docs.** Keep `docs/` lowercase, written in English, with valid relative
  links. There is no `Docs/` directory.

## Releasing

Releases are cut from a clean, synced `main` by a maintainer:

1. Bump `version` in `package.json` in a `chore(release): X.Y.Z` commit and push
   it through the normal gate.
2. `pnpm run release X.Y.Z --dry-run` validates the repository (clean tree,
   `main` synced with the remote, version matches the tag) and runs `verify` and
   the stamp-aware gate (a pre-push stamp for the exact tree is reused).
3. `pnpm run release X.Y.Z --push` creates the annotated tag, pushes it, and
   waits for `.github/workflows/release.yml`: it re-runs lint, typecheck,
   coverage, and e2e, rejects a tag that does not match the package version,
   packages the release tarball (`pnpm run package`), and creates the GitHub
   Release with generated notes plus the tarball and its `SHA256SUMS` attached.

The profile that serves the UI links the working tree rather than a copy, so a
release needs no reinstall: `pnpm run deploy --check` confirms the link, then
smoke-test the Gantt page before announcing the release.

The package is private and not published to npm; a release is installed either
from the repository path (a checkout) or from the tarball attached to the GitHub
Release.
