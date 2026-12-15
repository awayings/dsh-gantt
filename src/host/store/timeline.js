// The health timeline read model: per-day metric series over the usage
// ledger and the tree-quality snapshots, beside the change markers (versions,
// commits, task completions) that explain the movements. Everything is
// derived at read time in the task-day zone; nothing is written here.

import { addDays, flattenTree, todayIso } from '../tree.js'
import { CACHE_HIT_MODELS, cacheHitMetricKey } from '../../shared/model-usage.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */
/** @typedef {import('../model-usage.js').DailyModelUsage} DailyModelUsage */
/** @typedef {import('../session-recall.js').DailyRecallUsage} DailyRecallUsage */
/**
 * @typedef {object} CompletionSample
 * @property {string} taskId
 * @property {string | null} parentId
 * @property {string} sessionId
 * @property {number | null} turn
 * @property {string} detail
 * @property {number} completedMs
 * @property {string} day
 */

/** Milliseconds in one day. */
const DAY_MS = 86_400_000
/** Mechanical status-only completion detail, not real completion evidence. */
const MECHANICAL_DETAIL_PATTERN = /^状态\s*\S+，进度\s*\d+%$/
/** Follow-up markers in a completion summary that call for a tracked task. */
const FOLLOWUP_PATTERN = /待办|后续|下一步|遗留|剩余|跟进|尚未|未做|\bTODO\b/i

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
    focusChars: /** @type {number[]} */ ([]),
    drilldownChars: /** @type {number[]} */ ([]),
    contextChars: /** @type {number[]} */ ([]),
    completed: 0,
    evidenced: 0,
    missedFollowups: 0,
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
    const meta = parseJson(row.meta)
    // `gantt_search` logs `mode: 'search'`; never fold it into focus or
    // drill-down payload sizes, only into the overall context read size.
    const mode = typeof meta.mode === 'string' && meta.mode !== ''
      ? meta.mode
      : row.tool === 'gantt_search'
        ? 'search'
        : row.result === 'focus' || row.result === 'drilldown' ? row.result : ''
    if (meta.cached !== true && typeof meta.chars === 'number' && Number.isFinite(meta.chars) && meta.chars >= 0) {
      state.contextChars.push(meta.chars)
      if (mode === 'focus') state.focusChars.push(meta.chars)
      else if (mode === 'drilldown') state.drilldownChars.push(meta.chars)
    }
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
 * A completion carries auditable evidence when it names its session (with a
 * turn, or an external `agent:` identity), has a non-empty human summary, and
 * is not the mechanical status-only fallback text.
 * @param {{ sessionId: string, turn: number | null, detail: string }} row
 * @returns {boolean}
 */
export function hasCompletionEvidence(row) {
  if (row.sessionId === '') return false
  if ((row.turn === null || row.turn === undefined) && !row.sessionId.startsWith('agent:')) return false
  if (typeof row.detail !== 'string') return false
  const detail = row.detail.trim()
  return detail !== '' && !MECHANICAL_DETAIL_PATTERN.test(detail)
}

/**
 * Index task creation times by parent so follow-up checks stay O(1) per
 * completion. Unparseable creation timestamps are ignored.
 * @param {GanttStore} store
 * @returns {Map<string, number[]>}
 */
function creationTimesByParent(store) {
  /** @type {Map<string, number[]>} */
  const byParent = new Map()
  const rows = /** @type {any[]} */ (store.db.prepare('SELECT id, parent_id AS parentId, created_at AS createdAt FROM tasks').all())
  for (const row of rows) {
    const createdMs = Date.parse(row.createdAt)
    if (Number.isNaN(createdMs) || row.parentId === null) continue
    const list = byParent.get(row.parentId) ?? []
    list.push(createdMs)
    byParent.set(row.parentId, list)
  }
  return byParent
}

/**
 * Whether a child or sibling task was created in `(completedAt, completedAt + 24h]`.
 * @param {Map<string, number[]>} byParent
 * @param {{ taskId: string, parentId: string | null }} completion
 * @param {number} completedMs
 * @returns {boolean}
 */
function hasFollowupTask(byParent, completion, completedMs) {
  const endMs = completedMs + DAY_MS
  const pools = completion.parentId === null
    ? [byParent.get(completion.taskId)]
    : [byParent.get(completion.taskId), byParent.get(completion.parentId)]
  for (const pool of pools) {
    if (pool !== undefined && pool.some(createdMs => createdMs > completedMs && createdMs <= endMs)) return true
  }
  return false
}

/**
 * The complete metric timeline for the last `days` days: the continuous day
 * axis, per-day usage metrics (null when a day has no denominator), the
 * tree-quality series from the daily snapshots, and the change markers of the
 * window with their task-day keys and resolved task links.
 * @param {GanttStore} store
 * @param {{ days?: number, now?: Date, modelUsage?: DailyModelUsage, recallUsage?: DailyRecallUsage }} [options]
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
    `SELECT kind, tool, session_id AS sessionId, result, meta, created_at AS createdAt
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

  const completes = /** @type {any[]} */ (store.db.prepare(
    `SELECT e.id, e.task_id AS taskId, e.session_id AS sessionId, e.turn, e.detail, e.created_at AS at, t.title, t.parent_id AS parentId
     FROM task_events e JOIN tasks t ON t.id = e.task_id
     WHERE e.action = 'complete' AND e.created_at >= ?
     ORDER BY e.created_at ASC, e.rowid ASC`,
  ).all(since))

  // Follow-up capture is evaluated per (task, task day), keeping the latest
  // completion of that day. A completion still inside its 24-hour follow-up
  // grace window is not yet counted as missed.
  const byParent = creationTimesByParent(store)
  /** @type {Map<string, CompletionSample>} */
  const representativeCompletes = new Map()
  for (const row of completes) {
    const completedMs = Date.parse(row.at)
    if (Number.isNaN(completedMs)) continue
    const day = todayIso(new Date(completedMs))
    if (!states.has(day)) continue
    representativeCompletes.set(`${row.taskId}\n${day}`, {
      taskId: row.taskId,
      parentId: row.parentId,
      detail: row.detail,
      completedMs,
      day,
      sessionId: row.sessionId,
      turn: row.turn,
    })
  }
  for (const completion of representativeCompletes.values()) {
    const state = stateOf(completion.day)
    state.completed += 1
    if (hasCompletionEvidence(completion)) state.evidenced += 1
    if (completion.completedMs + DAY_MS <= now.getTime()
      && FOLLOWUP_PATTERN.test(completion.detail)
      && !hasFollowupTask(byParent, completion, completion.completedMs)) {
      state.missedFollowups += 1
    }
  }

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
  metrics.contextCharsP50 = axis.map(day => percentileOf(stateOf(day).contextChars, 0.5))
  metrics.contextCharsP95 = axis.map(day => percentileOf(stateOf(day).contextChars, 0.95))
  metrics.focusCharsP50 = axis.map(day => percentileOf(stateOf(day).focusChars, 0.5))
  metrics.focusCharsP95 = axis.map(day => percentileOf(stateOf(day).focusChars, 0.95))
  metrics.drilldownCharsP50 = axis.map(day => percentileOf(stateOf(day).drilldownChars, 0.5))
  metrics.drilldownCharsP95 = axis.map(day => percentileOf(stateOf(day).drilldownChars, 0.95))
  const recallUsage = options.recallUsage ?? {}
  metrics.recallFallbackRate = axis.map((day) => {
    const bucket = recallUsage[day]
    if (bucket === undefined) return null
    return ratio(bucket.fallbackSessions, bucket.ganttSessions)
  })
  metrics.completionEvidenceRate = axis.map(day => ratio(stateOf(day).evidenced, stateOf(day).completed))
  metrics.missedFollowups = axis.map(day => stateOf(day).missedFollowups)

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

/**
 * Linear-interpolated percentile of a numeric sample (`p` in `[0, 1]`), or
 * null when the sample is empty.
 * @param {number[]} samples
 * @param {number} p
 * @returns {number | null}
 */
export function percentileOf(samples, p) {
  if (samples.length === 0) return null
  const sorted = [...samples].sort((left, right) => left - right)
  const index = (sorted.length - 1) * p
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  const low = sorted[lower]
  if (lower === upper) return low
  return low + (sorted[upper] - low) * (index - lower)
}
