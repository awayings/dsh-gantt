import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadLandingBaseline, loadLandingTree, replayLeaveOneOut, runLandingCases } from '../helpers/landing.js'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const tree = loadLandingTree()

// The fixture carries real task content, so it stays gitignored and is
// regenerated wherever the live database is
// (`node scripts/export-landing-fixture.mjs`). Without it the replay and the
// case gate skip: only the synthetic rule tests
// (tests/store/landing-classify.spec.js) run everywhere.
describe.skipIf(tree === null)('landing replay over the exported tree fixture', () => {
  // The callback still runs when the suite is skipped; return before touching
  // the private fixture so a checkout without it collects cleanly.
  if (tree === null) return
  const baseline = loadLandingBaseline()
  const fixture = tree
  const { metrics } = replayLeaveOneOut(fixture.rows)
  const cases = JSON.parse(readFileSync(path.join(ROOT, 'tests/fixtures/landing-cases.json'), 'utf8')).cases
  const caseResults = runLandingCases(fixture.rows, cases)

  it('records the baseline the gates compare against', () => {
    expect(baseline).not.toBe(null)
    const recorded = /** @type {NonNullable<typeof baseline>} */ (baseline)
    const sha256 = createHash('sha256').update(readFileSync(path.join(ROOT, 'tests/fixtures/landing-tree.json'))).digest('hex')
    // A regenerated fixture must be re-baselined deliberately:
    // `node scripts/landing-report.mjs --update-baseline`.
    expect(sha256, 'fixture changed since the baseline; run scripts/landing-report.mjs --update-baseline').toBe(recorded.fixtureSha256)
    expect(metrics.total).toBe(recorded.metrics.total)
  })

  it('keeps the auto-write quality above the recorded floor', () => {
    const recorded = /** @type {NonNullable<typeof baseline>} */ (baseline)
    expect(metrics.autoExact).toBeGreaterThanOrEqual(recorded.metrics.autoExact)
    expect(metrics.autoNear).toBeGreaterThanOrEqual(recorded.metrics.autoNear)
    expect(metrics.autoMiss).toBeLessThanOrEqual(recorded.metrics.autoMiss)
  })

  it('keeps round two reachable: covered floors hold, unreached ceilings hold', () => {
    const recorded = /** @type {NonNullable<typeof baseline>} */ (baseline)
    expect(metrics.covered).toBeGreaterThanOrEqual(recorded.metrics.covered)
    expect(metrics.unreached).toBeLessThanOrEqual(recorded.metrics.unreached)
  })

  it('passes every curated landing case', () => {
    const failed = caseResults.filter(item => !item.ok)
    expect(failed.map(item => `${item.name}: ${item.actual} ≠ ${item.expected}`)).toEqual([])
  })
})
