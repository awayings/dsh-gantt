#!/usr/bin/env node

// Inner-loop check: static analysis plus the unit tests that statically depend on
// the source/test files changed in the working tree. No coverage thresholds and no
// e2e: those stay on the outer gate (`pnpm run check`), which is run once before
// pushing and reused from its stamp by `.husky/pre-push` and the release script.
//
//   pnpm run check:fast                    # changed files in the working tree
//   pnpm run check:fast -- src/host/x.js   # related tests for explicit files
//
// Config and doc edits (package.json, README, …) are not test targets; package.json
// in particular is read by nearly every test, so passing it to vitest would select
// the whole unit suite and defeat the purpose of this lane.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

/** Run git and return trimmed, non-empty output lines. */
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' })
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
}

/** Files changed in the working tree: staged, unstaged, and untracked. */
function workingTreeChanges() {
  return [
    ...new Set([
      ...git(['diff', '--name-only', '--cached', '--diff-filter=ACMR']),
      ...git(['diff', '--name-only', '--diff-filter=ACMR']),
      ...git(['ls-files', '--others', '--exclude-standard']),
    ]),
  ]
}

/** Only code and spec files can pull in unit tests. */
function codeFiles(files) {
  return files.filter(file =>
    existsSync(file)
    && /\.(?:js|mjs|ts|tsx)$/.test(file)
    && /^(?:src|tests|bin)\//.test(file))
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const explicit = process.argv.slice(2)
const candidates = explicit.length > 0 ? explicit : workingTreeChanges()
const targets = codeFiles(candidates).filter(file => !file.startsWith('tests/e2e/'))
const e2eChanged = candidates.some(file => file.startsWith('tests/e2e/'))

console.log('==> check:fast: static + unit tests related to changed source/test files (not the outer gate)')
run(pnpm, ['run', 'static'])

if (e2eChanged) {
  console.log('==> check:fast: e2e specs are not part of the inner loop; run `pnpm run e2e` or `pnpm run check` for them.')
}

if (targets.length === 0) {
  console.log('==> check:fast: no changed source or test files; run `pnpm run check` before pushing.')
  process.exit(0)
}

console.log(`==> check:fast: related tests for ${targets.length} file(s): ${targets.join(', ')}`)
run(pnpm, [
  'exec', 'vitest', 'related', '--run',
  '--project', 'host', '--project', 'client',
  '--passWithNoTests',
  ...targets,
])
console.log('==> check:fast passed. Before pushing, run `pnpm run check` once for the full gate.')
