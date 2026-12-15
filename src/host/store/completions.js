// Completion-window task search: resolve an inclusive task-day range in the
// configured task-day zone (DSH_GANTT_TZ, default Asia/Shanghai) to a UTC ISO
// window over `task_events.action = 'complete'`, deduplicate per task keeping
// the latest completion and its in-window count, and optionally intersect with
// the whole-tree keyword search.

import { taskTimeZone, zonedParts } from '../clock.js'
import { GanttError } from '../errors.js'
import { addDays, flattenTree, isoToDay } from '../tree.js'
import { focusChain } from '../tree/chain.js'
import { collectSearchMatches } from '../tree/search.js'
import { normalizeLimit, assertDate } from './tasks.js'
import { normalizeOptionalStatus, normalizeSearchKeyword } from './search.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */

/** Completion-window query input.
 * @typedef {{ q?: unknown, completedSince?: unknown, completedUntil?: unknown,
 * status?: unknown, limit?: unknown }} CompletionSearchInput */

/** One deduplicated completion hit.
 * @typedef {{ id: string, number: string, ref: string, title: string,
 * status: import('../tree/refs.js').TaskStatus, completedAt: string, sessionId: string,
 * turn: number | null, detail: string, completions: number,
 * chain: Array<{ number: string, title: string }>, trackId: string, trackName: string }} CompletionSearchRow */

/** Resolved task-day bounds and their half-open UTC ISO window `[sinceIso, untilIso)`.
 * @typedef {{ since: string | null, until: string | null, timeZone: string,
 * sinceIso: string | null, untilIso: string | null }} CompletionWindow */

const DAY_MS = 86_400_000
const MAX_WINDOW_DAYS = 366

/**
 * Validate an optional `YYYY-MM-DD` bound; omitted or blank stays unbounded.
 * @param {unknown} value
 * @param {string} field
 * @returns {string | null}
 */
function optionalDay(value, field) {
  const candidate = typeof value === 'string' ? value.trim() : value
  if (candidate === undefined || candidate === null || candidate === '') return null
  return assertDate(candidate, field)
}

/**
 * The UTC instant (`00:00:00.000` wall clock in `timeZone` on `isoDate`) as a
 * canonical ISO string. Two passes settle zones whose offset differs between
 * UTC midnight and local midnight.
 * @param {string} isoDate
 * @param {string} timeZone
 * @returns {string}
 */
function dayStartIso(isoDate, timeZone) {
  const wall = isoToDay(isoDate)
  let instant = wall
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = zonedParts(new Date(instant), timeZone)
    const localWall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
    const next = wall - (localWall - Math.floor(instant / 1000) * 1000)
    if (next === instant) break
    instant = next
  }
  return new Date(instant).toISOString()
}

/**
 * Validate the task-day bounds and convert them into a half-open UTC window.
 * At least one bound is required, the inclusive span is capped at 366 days,
 * and the upper bound covers the whole `completedUntil` task day.
 * @param {CompletionSearchInput} input
 * @returns {CompletionWindow}
 */
export function completionWindow(input) {
  const since = optionalDay(input.completedSince, 'completedSince')
  const until = optionalDay(input.completedUntil, 'completedUntil')
  if (since === null && until === null) throw new GanttError('completedSince or completedUntil is required')
  if (since !== null && until !== null) {
    if (since > until) throw new GanttError('completedSince must not be after completedUntil')
    if (isoToDay(until) - isoToDay(since) >= MAX_WINDOW_DAYS * DAY_MS) {
      throw new GanttError(`completion window must span at most ${MAX_WINDOW_DAYS} days`)
    }
  }
  const timeZone = taskTimeZone()
  return {
    since,
    until,
    timeZone,
    sinceIso: since === null ? null : dayStartIso(since, timeZone),
    untilIso: until === null ? null : dayStartIso(addDays(until, 1), timeZone),
  }
}

/**
 * List tasks completed inside the task-day window, newest completion first.
 * When `q` is also supplied, only tasks matching the keyword over title,
 * description, or doneWhen survive (intersection before `limit` is applied).
 * @param {GanttStore} store
 * @param {CompletionSearchInput} [input]
 * @returns {{ q: string, since: string | null, until: string | null, timeZone: string,
 * total: number, tasks: CompletionSearchRow[] }}
 */
export function searchCompletions(store, input = {}) {
  const q = normalizeSearchKeyword(input.q, false)
  const window = completionWindow(input)
  const status = normalizeOptionalStatus(input.status)
  const limit = normalizeLimit(input.limit)
  const conditions = ["action = 'complete'"]
  /** @type {string[]} */
  const params = []
  if (window.sinceIso !== null) {
    conditions.push('created_at >= ?')
    params.push(window.sinceIso)
  }
  if (window.untilIso !== null) {
    conditions.push('created_at < ?')
    params.push(window.untilIso)
  }
  const events = /** @type {Array<{ taskId: string, sessionId: string, turn: number | null, detail: string, completedAt: string }>} */ (
    store.db.prepare(
      `SELECT task_id AS taskId, session_id AS sessionId, turn, detail, created_at AS completedAt
       FROM task_events WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, rowid DESC`,
    ).all(...params)
  )
  const tree = store.tree()
  const byId = new Map(flattenTree(tree).map(task => [task.id, task]))
  const matchedIds = q === '' ? null : new Set(collectSearchMatches(tree, q).map(entry => entry.task.id))
  /** @type {Map<string, CompletionSearchRow>} */
  const found = new Map()
  for (const event of events) {
    const existing = found.get(event.taskId)
    if (existing !== undefined) {
      existing.completions += 1
      continue
    }
    const task = byId.get(event.taskId)
    if (task === undefined) continue
    if (status !== null && task.status !== status) continue
    if (matchedIds !== null && !matchedIds.has(task.id)) continue
    const chain = focusChain(tree, task)
    const root = chain[0]
    found.set(task.id, {
      id: task.id,
      number: task.number,
      ref: task.ref,
      title: task.title,
      status: task.status,
      completedAt: event.completedAt,
      sessionId: event.sessionId,
      turn: event.turn,
      detail: event.detail,
      completions: 1,
      chain: chain.slice(0, -1).map(node => ({ number: node.number, title: node.title })),
      trackId: root.id,
      trackName: root.title,
    })
  }
  const all = [...found.values()].sort((left, right) => (
    right.completedAt.localeCompare(left.completedAt) || left.id.localeCompare(right.id)
  ))
  return {
    q,
    since: window.since,
    until: window.until,
    timeZone: window.timeZone,
    total: all.length,
    tasks: all.slice(0, limit),
  }
}
