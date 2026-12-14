// Shared landing-calibration harness: the leave-one-out replay over the
// exported tree fixture, the curated case runner, and the metrics summary.
// Both the vitest spec (tests/store/landing-replay.spec.js) and the report
// script (scripts/landing-report.mjs) drive the same code, so the numbers a
// human reads are the numbers the gate asserts.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suggestLanding } from '../../src/host/tree/classify.js'

/** @typedef {import('../../src/host/tree/classify.js').LandingRow} LandingRow */
/** @typedef {import('../../src/host/tree/classify.js').LandingDecision} LandingDecision */
/** @typedef {import('../../src/host/tree/classify.js').LandingEmpty} LandingEmpty */
/** The fixture rows carry the full task-row shape (numbers, refs, dates).
 * @typedef {import('../../src/host/tree.js').TreeTask} LandingTreeRow */

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

/**
 * Load the exported tree fixture; null when it has not been generated on this
 * machine (the fixture carries real task content and stays gitignored).
 * @param {string} [file]
 * @returns {{ exportedAt: string, rows: LandingTreeRow[] } | null}
 */
export function loadLandingTree(file = 'tests/fixtures/landing-tree.json') {
  const target = path.join(ROOT, file)
  if (!fs.existsSync(target)) return null
  const parsed = JSON.parse(fs.readFileSync(target, 'utf8'))
  return { exportedAt: parsed.exportedAt, rows: parsed.rows }
}

/**
 * Load the committed replay baseline (metrics only, no task content).
 * @param {string} [file]
 * @returns {{ fixtureSha256: string, rows: number, metrics: Record<string, number>, updatedAt: string } | null}
 */
export function loadLandingBaseline(file = 'tests/fixtures/landing-baseline.json') {
  const target = path.join(ROOT, file)
  if (!fs.existsSync(target)) return null
  return JSON.parse(fs.readFileSync(target, 'utf8'))
}

/**
 * The child-map, number, and label lookups of one tree.
 * @param {LandingTreeRow[]} rows
 */
export function treeIndex(rows) {
  const byId = new Map(rows.map(row => [row.id, row]))
  const childrenOf = new Map()
  for (const row of rows) {
    if (row.parentId === null) continue
    const list = childrenOf.get(row.parentId)
    if (list) list.push(row)
    else childrenOf.set(row.parentId, [row])
  }
  for (const list of childrenOf.values()) {
    list.sort((left, right) => left.sortOrder - right.sortOrder
      || left.createdAt.localeCompare(right.createdAt)
      || left.id.localeCompare(right.id))
  }
  /** @type {Map<string, string>} */
  const numbers = new Map()
  /** @param {LandingTreeRow} row @returns {string} */
  const number = (row) => {
    const known = numbers.get(row.id)
    if (known !== undefined) return known
    const slot = row.parentId === null ? '' : `${number(/** @type {LandingTreeRow} */ (byId.get(row.parentId)))}.${row.sortOrder + 1}`
    const value = slot === '' ? String(row.sortOrder + 1) : slot
    numbers.set(row.id, value)
    return value
  }
  for (const row of rows) number(row)
  /** @param {string} id @returns {string} */
  const label = (id) => {
    const row = byId.get(id)
    return row === undefined ? id : row.ref === '' ? number(row) : row.ref
  }
  return { byId, childrenOf, numbers, number, label }
}

/**
 * A row's subtree: itself plus every descendant.
 * @param {Map<string, LandingTreeRow[]>} childrenOf
 * @param {string} id
 * @returns {Set<string>}
 */
export function subtreeOf(childrenOf, id) {
  const out = new Set([id])
  const queue = [id]
  while (queue.length > 0) {
    const current = queue.shift()
    for (const child of childrenOf.get(current) ?? []) {
      if (!out.has(child.id)) {
        out.add(child.id)
        queue.push(child.id)
      }
    }
  }
  return out
}

/**
 * How one replay item landed:
 * - autoExact / autoNear / autoMiss — the classifier wrote the landing itself
 *   (decisive): the real parent, one step around it, or wrong.
 * - covered — round two carries the real parent in its candidates.
 * - unreached — neither the write nor the candidates name the real parent.
 * - reuse / orphan — a near-duplicate hint or a weak no-cover answer; both
 *   hand the decision to the model with no single ground truth to check.
 * @param {LandingDecision | LandingEmpty} decision
 * @param {LandingTreeRow} row the deleted task
 * @param {Map<string, LandingTreeRow>} byId
 * @returns {'autoExact' | 'autoNear' | 'autoMiss' | 'covered' | 'unreached' | 'reuse' | 'orphan'}
 */
function verdictOf(decision, row, byId) {
  const realParentId = row.parentId
  const realParent = realParentId === null ? null : byId.get(realParentId) ?? null
  if (decision.decision === 'reuse') return 'reuse'
  if (decision.decision === 'orphan') return 'orphan'
  const namesReal = decision.attachId === realParentId
    || decision.candidates.some(candidate => candidate.id === realParentId)
  if (namesReal) return decision.decisive ? 'autoExact' : 'covered'
  if (decision.decisive && decision.attachId !== null && realParent !== null) {
    const attachParent = byId.get(decision.attachId)?.parentId ?? null
    const realGrandParent = realParent.parentId
    // One step around the real parent: its parent, its child, or its sibling
    // (a shared grandparent) all land the new work in the same family.
    if (attachParent === realParentId || decision.attachId === realGrandParent
      || (attachParent !== null && attachParent === realGrandParent)) return 'autoNear'
  }
  return decision.decisive ? 'autoMiss' : 'unreached'
}

/**
 * The leave-one-out replay: delete every task/node and its subtree, classify
 * its own title plus doneWhen, and compare the suggestion with its real
 * parent. Tracks and root rows are skipped: a root row's real parent is the
 * root level, which the classifier never suggests.
 * @param {LandingTreeRow[]} rows
 * @returns {{ items: Array<{ row: LandingTreeRow, decision: LandingDecision | LandingEmpty,
 * verdict: string }>, metrics: Record<string, number> }}
 */
export function replayLeaveOneOut(rows) {
  const { byId, childrenOf } = treeIndex(rows)
  /** @type {Array<{ row: LandingTreeRow, decision: LandingDecision | LandingEmpty, verdict: string }>} */
  const items = []
  for (const row of rows) {
    if (row.kind === 'track' || row.parentId === null) continue
    const decision = suggestLanding(rows, { title: row.title, doneWhen: row.doneWhen }, { exclude: subtreeOf(childrenOf, row.id) })
    items.push({ row, decision, verdict: verdictOf(decision, row, byId) })
  }
  const counts = { autoExact: 0, autoNear: 0, autoMiss: 0, covered: 0, unreached: 0, reuse: 0, orphan: 0 }
  for (const item of items) {
    counts[/** @type {'autoExact' | 'autoNear' | 'autoMiss' | 'covered' | 'unreached' | 'reuse' | 'orphan'} */ (item.verdict)] += 1
  }
  const total = items.length
  const share = value => Math.round((value / total) * 1000) / 10
  const auto = counts.autoExact + counts.autoNear + counts.autoMiss
  return {
    items,
    metrics: {
      total,
      autoExact: counts.autoExact,
      autoNear: counts.autoNear,
      autoMiss: counts.autoMiss,
      autoShare: share(auto),
      autoExactShare: auto === 0 ? 100 : share(counts.autoExact),
      autoGoodShare: auto === 0 ? 100 : share(counts.autoExact + counts.autoNear),
      covered: counts.covered,
      coveredShare: share(counts.covered),
      unreached: counts.unreached,
      unreachedShare: share(counts.unreached),
      reuse: counts.reuse,
      orphan: counts.orphan,
    },
  }
}

/**
 * @typedef {object} LandingCase
 * @property {string} name
 * @property {string} [title] free-text query; or set `replay` instead
 * @property {string} [doneWhen]
 * @property {string} [description]
 * @property {string[]} [exclude] labels of nodes to pretend away
 * @property {string} [replay] label of an existing row: query with its own
 * title and doneWhile while pretending the row and its subtree away — the
 * case then locks how a repeat of that work re-lands
 * @property {{ decision: string, attach?: string, candidatesInclude?: string[] }} expect
 */
/**
 * Run the curated case list against the fixture tree. Every case answers
 * with pass/fail plus the actual decision, so a failing case prints what the
 * classifier did. Labels are the rendered point numbers (or refs) of the
 * exported tree.
 * @param {LandingTreeRow[]} rows
 * @param {LandingCase[]} cases
 * @returns {Array<{ name: string, ok: boolean, actual: string, expected: string }>}
 */
export function runLandingCases(rows, cases) {
  const { byId, childrenOf, label } = treeIndex(rows)
  const idOfLabel = new Map(rows.map(row => [label(row.id), row.id]))
  return cases.map((item) => {
    /** @type {Set<string>} */
    const exclude = new Set()
    for (const reference of item.exclude ?? []) {
      const id = idOfLabel.get(reference)
      if (id === undefined) continue
      for (const row of subtreeOf(childrenOf, id)) exclude.add(row)
    }
    const anchor = item.replay === undefined ? undefined : byId.get(idOfLabel.get(item.replay) ?? '')
    const title = anchor === undefined ? item.title : anchor.title
    const doneWhen = anchor === undefined ? item.doneWhen : anchor.doneWhen
    if (anchor !== undefined) for (const row of subtreeOf(childrenOf, anchor.id)) exclude.add(row)
    const decision = suggestLanding(rows, { title, doneWhen, description: item.description }, { exclude })
    const actual = `${decision.decision}${decision.attachId !== null ? ` → ${label(decision.attachId)}` : ''}`
    const checks = [decision.decision === item.expect.decision]
    if (item.expect.attach !== undefined) checks.push(decision.attachId === idOfLabel.get(item.expect.attach))
    for (const reference of item.expect.candidatesInclude ?? []) {
      checks.push(decision.candidates.some(candidate => candidate.id === idOfLabel.get(reference)))
    }
    const expected = `${item.expect.decision}${item.expect.attach !== undefined ? ` → ${item.expect.attach}` : ''}`
    return { name: item.name, ok: checks.every(Boolean), actual, expected }
  })
}
