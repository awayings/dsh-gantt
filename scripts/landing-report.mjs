#!/usr/bin/env node
// Landing calibration report: run the leave-one-out replay and the curated
// cases over the exported tree fixture and print the metrics against the
// committed baseline. `--update-baseline` re-records the current numbers
// (only together with a deliberate threshold or case-list change — the
// vitest spec gates regressions against the committed baseline).
// Usage: node scripts/landing-report.mjs [--update-baseline]

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLandingBaseline, loadLandingTree, replayLeaveOneOut, runLandingCases } from '../tests/helpers/landing.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const tree = loadLandingTree()
if (tree === null) {
  console.error('tests/fixtures/landing-tree.json is missing: run scripts/export-landing-fixture.mjs first.')
  process.exit(1)
}
const { metrics } = replayLeaveOneOut(tree.rows)
const cases = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/landing-cases.json'), 'utf8')).cases
const caseResults = runLandingCases(tree.rows, cases)

const lines = [
  `fixture: ${tree.rows.length} rows, exported ${tree.exportedAt}`,
  '',
  'replay metrics (current → baseline):',
]
const baseline = loadLandingBaseline()
for (const [key, value] of Object.entries(metrics)) {
  const recorded = baseline?.metrics?.[key]
  lines.push(`  ${key.padEnd(16)} ${String(value).padStart(6)}  ${recorded === undefined ? '—' : recorded}`)
}
lines.push('', 'cases:')
for (const item of caseResults) {
  lines.push(`  ${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : ` — got ${item.actual}, expected ${item.expected}`}`)
}
const failed = caseResults.filter(item => !item.ok).length
lines.push('', `cases: ${caseResults.length - failed}/${caseResults.length} passing`)
console.log(lines.join('\n'))

if (process.argv.includes('--update-baseline')) {
  const fixtureSha256 = createHash('sha256')
    .update(readFileSync(path.join(root, 'tests/fixtures/landing-tree.json')))
    .digest('hex')
  const next = {
    fixtureSha256,
    exportedAt: tree.exportedAt,
    rows: tree.rows.length,
    metrics,
    updatedAt: new Date().toISOString(),
  }
  writeFileSync(path.join(root, 'tests/fixtures/landing-baseline.json'), `${JSON.stringify(next, null, 1)}\n`)
  console.log(`baseline updated: tests/fixtures/landing-baseline.json (${fixtureSha256.slice(0, 12)})`)
}
if (failed > 0) process.exit(1)
