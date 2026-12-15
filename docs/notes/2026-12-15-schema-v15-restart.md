# Schema v15 mixed-build restart

| Field | Value |
| --- | --- |
| Status | **PASS** (recovery verified; the mixed-build start failed) |
| Date | 2026-12-15 |
| Plugin | `1.9.0` (`main` @ `27ab487`, profile `link:/data/home/ws-plugin/dsh-gantt`) |
| DSH | `0.3.0-rc.2` |
| Node | `v24.24.0` |
| Schema | `15` (`PRAGMA user_version` on the live database) |
| Supersedes | — |

## What happened

- `SCHEMA_VERSION` changed from 14 to 15 in `e49e2a2` (03:39Z). The live plugin
  is a `link:` checkout, so its next boot opened the shared database as v15;
  `PRAGMA user_version` is 15.
- `gantt-mcp` was still running the earlier `1.9.0` release tarball (01:27Z,
  `SCHEMA_VERSION = 14`). The old pod `dsh-5864b5f4c7-ppdxf` showed `gantt-mcp`
  `BackOff` from 04:18:36Z to 05:13:38Z with 288 restarts.
- The sidecar's schema guard refused the newer file. Running the archived old
  tarball against a copy of the live database reproduced the exact startup
  failure:

  ```text
  refusing to open …: schema v15 is newer than this build supports (v14); run the same release for the plugin and gantt-mcp
  ```

- At 05:15:49Z the older 1.9.0 tarball was backed up to
  `backups/20261215-051549/`; the rebuilt same-version
  `releases/dsh-gantt-1.9.0.tgz` (05:15:54Z) carries `SCHEMA_VERSION = 15`. The
  sidecar re-extracted it as `runtime/1.9.0` and restarted.

## Recovery verified

- Pod `dsh-5864b5f4c7-fsqbk`: `2/2 Running`, both containers started at
  05:16:04Z, zero restarts.
- `gantt-mcp` startup log:

  ```text
  [gantt-mcp] installed release 1.9.0 at runtime/1.9.0
  gantt-mcp listening on http://100.83.77.65:18765
  ```

- `dsh` startup log: `dsh web: listening on 192.168.1.5` with no schema error.
- `PRAGMA user_version` = 15; the boot ledger still records plugin `1.9.0`
  (03:49:33Z) and commit `27ab487` (04:16:56Z).

## Cause and rule

The plugin and sidecar must run builds with the same `SCHEMA_VERSION`, even
when the release number is unchanged. A same-version tarball replacement is
skipped when `current` already points at `runtime/<v>`; delete `runtime/<v>`
(or bump the version) before restarting the sidecar, or it keeps serving the
old schema and refuses the migrated database. The guard checks at open, so a
checkout plugin can migrate the shared database before the sidecar is rebuilt.
