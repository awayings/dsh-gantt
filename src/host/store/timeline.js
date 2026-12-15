// The health timeline read model: per-day metric series over the usage
// ledger and the tree-quality snapshots, beside the change markers (versions,
// commits, task completions) that explain the movements. Everything is
// derived at read time in the task-day zone; nothing is written here.

import { addDays, flattenTree, todayIso } from '../tree.js'
import { CACHE_HIT_MODELS, cacheHitMetricKey } from '../../shared/model-usage.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */
/** @typedef {import('../model-usage.js').DailyModelUsage} DailyModelUsage */

/** Milliseconds in one day. */
const DAY_MS = 86_400_000

/**
 * Fresh per-day accumulator for the series.
 */
function createDayState() {
  return {
    sessions: /** @type {Set<string>} */ (new Set()),
    attempts: 0,
    unique: 0,
    multi: 0,
    resolves: 0,
    corrections: 0,
    calls: 0,
    focus: 0,
    drilldown: 0,
    errors: 0,
  }
}

/**
 * Parse a JSON column defensively; a damaged row must not break the timeline.
 * @param {string} text
 * @returns {Record<string, any>}
 */
function parseJson(text) {
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/**
 * Count one usage event into its day bucket. The semantics mirror the health
 * report: write classifications count as attempts with decisive answers as
 * unique, refusals as multi (near-duplicates and empty trees sit outside both
 * rates), and advice answers are not counted.
 * @param {ReturnType<typeof createDayState>} state
 * @param {any} row
 */
function applyUsage(state, row) {
  if (row.sessionId !== '') state.sessions.add(row.sessionId)
  if (row.kind === 'context') {
    state.calls += 1
    if (row.result === 'focus') state.focus += 1
    else if (row.result === 'drilldown') state.drilldown += 1
    else if (row.result === 'error') state.errors += 1
  } else if (row.kind === 'classify') {
    const meta = parseJson(row.meta)
    const purpose = typeof meta.purpose === 'string' ? meta.purpose : 'write'
    if (purpose !== 'write') return
    state.attempts += 1
    const decision = typeof meta.decision === 'string' ? meta.decision : 'unknown'
    if (meta.decisive === true) state.unique += 1
    else if (decision !== 'reuse' && decision !== 'empty') state.multi += 1
  } else if (row.kind === 'resolve') {
    state.resolves += 1
  } else if (row.kind === 'correction') {
    state.corrections += 1
  }
}

/**
 * The complete metric timeline for the last `days` days: the continuous day
 * axis, per-day usage metrics (null when a day has no denominator), the
 * tree-quality series from the daily snapshots, and the change markers of the
 * window with their task-day keys and resolved task links.
 * @param {GanttStore} store
 * @param {{ days?: number, now?: Date, modelUsage?: DailyModelUsage }} [options]
 */
export function healthTimeline(store, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const days = Number.isInteger(options.days) ? /** @type {number} */ (options.days) : 90
  const endDay = todayIso(now)
  const startDay = addDays(endDay, -(days - 1))
  const since = new Date(now.getTime() - days * DAY_MS).toISOString()
  const axis = Array.from({ length: days }, (_, index) => addDays(startDay, index))
  const states = new Map(axis.map(day => [day, createDayState()]))

  const rows = /** @type {any[]} */ (store.db.prepare(
    `SELECT kind, session_id AS sessionId, result, meta, created_at AS createdAt
     FROM usage_events WHERE created_at >= ? ORDER BY created_at ASC, rowid ASC`,
  ).all(since))
  for (const row of rows) {
    const at = Date.parse(row.createdAt)
    if (Number.isNaN(at)) continue
    const state = states.get(todayIso(new Date(at)))
    // The UTC window can start mid-local-day; such a leading partial day is
    // outside the axis and simply does not exist in the series.
    if (state !== undefined) applyUsage(state, row)
  }

  /** @type {Map<string, Record<string, any>>} */
  const snapshots = new Map()
  for (const row of /** @type {any[]} */ (store.db.prepare('SELECT day, tree FROM metric_snapshots WHERE day >= ?').all(startDay))) {
    snapshots.set(row.day, parseJson(row.tree))
  }

  /** The axis is built from the map's keys, so the lookup always resolves.
   * @param {string} day */
  const stateOf = day => /** @type {ReturnType<typeof createDayState>} */ (states.get(day))
  /** @type {Record<string, (number | null)[]>} */
  const metrics = {
    sessions: axis.map(day => stateOf(day).sessions.size),
    attempts: axis.map(day => stateOf(day).attempts),
    uniqueRate: axis.map(day => ratio(stateOf(day).unique, stateOf(day).attempts)),
    multiRate: axis.map(day => ratio(stateOf(day).multi, stateOf(day).attempts)),
    resolves: axis.map(day => stateOf(day).resolves),
    corrections: axis.map(day => stateOf(day).corrections),
    calls: axis.map(day => stateOf(day).calls),
    focus: axis.map(day => stateOf(day).focus),
    drilldown: axis.map(day => stateOf(day).drilldown),
    errors: axis.map(day => stateOf(day).errors),
    treeTotal: axis.map(day => numberOf(snapshots.get(day)?.total)),
    doneWhenCoverage: axis.map(day => numberOf(snapshots.get(day)?.doneWhenCoverage)),
  }
  const modelUsage = options.modelUsage ?? {}
  for (const model of CACHE_HIT_MODELS) {
    metrics[cacheHitMetricKey(model)] = axis.map((day) => {
      const bucket = modelUsage[day]?.[model]
      if (bucket === undefined) return null
      return ratio(bucket.read, bucket.input + bucket.read + bucket.write)
    })
  }

  /** The flattened tree, built only when a marker needs task links. */
  /** @type {Map<string, any> | null} */
  let byId = null
  /** @type {Map<string, any> | null} */
  let byNumber = null
  /** @returns {{ byId: Map<string, any>, byNumber: Map<string, any> }} */
  const treeIndex = () => {
    if (byId === null || byNumber === null) {
      const nodes = flattenTree(store.tree())
      byId = new Map(nodes.map(node => [node.id, node]))
      byNumber = new Map(nodes.map(node => [node.number, node]))
    }
    return { byId, byNumber }
  }

  /** @type {any[]} */
  const changes = []
  const ledger = /** @type {any[]} */ (store.db.prepare(
    `SELECT id, kind, ref, subject, at, meta FROM change_events WHERE at >= ?
     ORDER BY at DESC, rowid DESC`,
  ).all(since))
  for (const row of ledger) {
    const at = Date.parse(row.at)
    if (Number.isNaN(at)) continue
    const meta = parseJson(row.meta)
    const taskNumber = typeof meta.taskNumber === 'string' ? meta.taskNumber : null
    changes.push(withTaskLinks({
      id: row.id,
      kind: /** @type {'version' | 'commit'} */ (row.kind),
      at: row.at,
      day: todayIso(new Date(at)),
      ref: row.ref,
      subject: row.subject,
      taskNumber,
    }, treeIndex))
  }

  const completes = /** @type {any[]} */ (store.db.prepare(
    `SELECT e.id, e.task_id AS taskId, e.session_id AS sessionId, e.detail, e.created_at AS at, t.title
     FROM task_events e JOIN tasks t ON t.id = e.task_id
     WHERE e.action = 'complete' AND e.created_at >= ?
     ORDER BY e.created_at DESC, e.rowid DESC`,
  ).all(since))
  for (const row of completes) {
    const at = Date.parse(row.at)
    if (Number.isNaN(at)) continue
    changes.push(withTaskLinks({
      id: row.id,
      kind: /** @type {'task_done'} */ ('task_done'),
      at: row.at,
      day: todayIso(new Date(at)),
      ref: row.taskId,
      subject: row.title,
      sessionId: row.sessionId,
      detail: row.detail,
    }, treeIndex))
  }
  // Markers tie on `at` when a boot stamps several commits at once; `ref` is
  // the stable tie-break (a version string or a commit hash, never a uuid).
  changes.sort((left, right) => right.at.localeCompare(left.at) || left.ref.localeCompare(right.ref))

  return {
    generatedAt: now.toISOString(),
    days,
    since,
    series: { days: axis, metrics },
    changes,
  }
}

/**
 * Attach the live task id and title to one marker when its point number still
 * resolves in the tree; the task_done marker also gains its task number.
 * @param {any} change
 * @param {() => { byId: Map<string, any>, byNumber: Map<string, any> }} treeIndex
 */
function withTaskLinks(change, treeIndex) {
  const { byId, byNumber } = treeIndex()
  if (change.kind === 'task_done') {
    // The completion JOIN guarantees the task row, and the tree index is
    // built from the same table in this read, so the lookup always resolves.
    const node = byId.get(change.ref)
    change.taskNumber = node.number
    change.taskId = node.id
    change.taskTitle = node.title
    return change
  }
  if (change.taskNumber !== null) {
    const node = byNumber.get(change.taskNumber)
    if (node !== undefined) {
      change.taskId = node.id
      change.taskTitle = node.title
    }
  }
  return change
}

/**
 * Non-null ratio of two counts.
 * @param {number} numerator
 * @param {number} denominator
 * @returns {number | null}
 */
function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null
}

/**
 * A JSON number read defensively, or null.
 * @param {unknown} value
 * @returns {number | null}
 */
function numberOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
