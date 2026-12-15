// Usage telemetry and the health report behind the monitor page. Every
// assistant tool call that reads context, runs the landing classifier, or
// resolves a refused landing records one row in `usage_events`; the report is
// derived at read time (never cached) so the page always reflects the window
// the caller asked for. No model calls and no writes to the task tree here.

import { randomUUID } from 'node:crypto'
import { GanttError } from '../errors.js'

/** Time window selectable from the health page, in days. */
const DAY_MS = 86_400_000
/** A second-pass write only pairs with a refusal from the same turn or within
 * this window; a much later unrelated write is not evidence of a retry. */
const PAIR_WINDOW_MS = 30 * 60 * 1000
/** A refused landing older than this with no follow-up write is a stalled
 * placement worth surfacing as a risk. */
const UNRESOLVED_AGE_MS = 5 * 60 * 1000
/** Candidate distribution buckets: 0, 1, 2, and 3-or-more options. */
const BUCKETS = ['0', '1', '2', '3']

/** @typedef {import('../store.js').GanttStore} GanttStore */
/** @typedef {import('../store.js').TaskRow} TaskRow */
/** @typedef {object} UsageInput
 * @property {unknown} kind
 * @property {unknown} [tool]
 * @property {unknown} [sessionId]
 * @property {unknown} [turn]
 * @property {unknown} [taskId]
 * @property {unknown} [result]
 * @property {Record<string, unknown>} [meta]
 * @property {unknown} [at]
 */
/** @typedef {object} UsageEvent
 * @property {string} id
 * @property {string} kind
 * @property {string} tool
 * @property {string} sessionId
 * @property {number | null} turn
 * @property {string} taskId
 * @property {string} result
 * @property {string} createdAt
 * @property {Record<string, any>} meta
 */
/** @typedef {object} ClassificationStats
 * @property {number} attempts
 * @property {number} unique
 * @property {number} multi
 * @property {number} reuse
 * @property {number} empty
 * @property {number} autoWrites
 * @property {number} autoCreated
 * @property {number} corrected
 * @property {number} candidateTotal
 * @property {Record<string, number>} candidates
 * @property {Record<string, number>} decisions
 * @property {number} resolved
 * @property {number} covered
 * @property {number} top1
 * @property {number} unresolved
 * @property {string | null} oldestUnresolvedAt
 * @property {number} avgCandidates
 * @property {number | null} uniqueRate
 * @property {number | null} multiRate
 * @property {number | null} reuseRate
 * @property {number | null} emptyRate
 * @property {number | null} correctionRate
 * @property {number | null} resolvedRate
 * @property {number | null} candidateHitRate
 * @property {number | null} top1Rate
 * @property {number | null} observedAccuracy
 * @property {{ total: number, unique: number, multi: number, reuse: number, empty: number }} advice
 */
/** @typedef {object} ContextStats
 * @property {number} calls
 * @property {number} focus
 * @property {number} overview
 * @property {number} drilldown
 * @property {number} suggest
 * @property {number} errors
 * @property {number} unchanged
 * @property {number} nonEmptyDrilldown
 * @property {number} emptyDrilldown
 * @property {number} turns
 * @property {number} traversalTurns
 * @property {number} focusOnlyTurns
 * @property {number} maxDrilldownsPerTurn
 * @property {Record<string, number>} turnBuckets
 */
/** @typedef {object} HealthAlert
 * @property {string} code
 * @property {'high' | 'warn'} severity
 * @property {Record<string, number | null>} values
 * @property {string} [sessionId]
 */
/** @typedef {object} SessionHealth
 * @property {string} sessionId
 * @property {string} lastActivity
 * @property {number} events
 * @property {Record<string, number>} tools
 * @property {ClassificationStats} classification
 * @property {ContextStats} context
 * @property {HealthAlert[]} alerts
 */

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
 * Parse the JSON meta column defensively; a damaged row must not break the
 * monitor page.
 * @param {string} text
 * @returns {Record<string, any>}
 */
function parseMeta(text) {
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/**
 * Validate and record one usage event. A missing conversation id is allowed
 * (manual harnesses and routes without a session); reports simply group it
 * under the empty session id and the route's title lookup ignores it.
 * @param {GanttStore} store
 * @param {UsageInput} entry
 * @returns {UsageEvent}
 */
export function recordUsage(store, entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new GanttError('usage entry must be an object')
  const kind = typeof entry.kind === 'string' ? entry.kind.trim() : ''
  if (kind === '') throw new GanttError('usage kind is required')
  const tool = typeof entry.tool === 'string' ? entry.tool : ''
  const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId.trim() : ''
  if (sessionId.length > 200) throw new GanttError('sessionId must be at most 200 characters')
  /** @type {number | null} */
  let turn = null
  if (entry.turn !== undefined && entry.turn !== null) {
    if (typeof entry.turn !== 'number' || !Number.isInteger(entry.turn) || entry.turn < 0) {
      throw new GanttError('turn must be a non-negative integer')
    }
    turn = entry.turn
  }
  const taskId = typeof entry.taskId === 'string' ? entry.taskId : ''
  const result = typeof entry.result === 'string' ? entry.result : ''
  const meta = entry.meta === undefined ? {} : entry.meta
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw new GanttError('usage meta must be an object')
  const createdAt = typeof entry.at === 'string' && entry.at !== '' ? entry.at : new Date().toISOString()
  const id = randomUUID()
  const serialized = JSON.stringify(meta)
  store.db.prepare(
    `INSERT INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, kind, tool, sessionId, turn, taskId, result, serialized, createdAt)
  return { id, kind, tool, sessionId, turn, taskId, result, createdAt, meta: /** @type {Record<string, any>} */ (meta) }
}

/**
 * Fresh per-session accumulator.
 * @param {string} sessionId
 */
function createSessionState(sessionId) {
  return {
    sessionId,
    lastActivity: '',
    events: 0,
    tools: /** @type {Record<string, number>} */ ({}),
    classification: {
      attempts: 0,
      unique: 0,
      multi: 0,
      reuse: 0,
      empty: 0,
      autoWrites: 0,
      autoCreated: 0,
      corrected: 0,
      candidateTotal: 0,
      candidates: /** @type {Record<string, number>} */ ({ '0': 0, '1': 0, '2': 0, '3': 0 }),
      decisions: /** @type {Record<string, number>} */ ({ child: 0, sibling: 0, ambiguous: 0, line: 0, orphan: 0, reuse: 0, empty: 0 }),
      resolved: 0,
      covered: 0,
      top1: 0,
      pending: /** @type {{ createdAt: string, turn: number | null, candidates: any[] }[]} */ ([]),
      advice: { total: 0, unique: 0, multi: 0, reuse: 0, empty: 0 },
    },
    context: {
      calls: 0,
      focus: 0,
      overview: 0,
      drilldown: 0,
      suggest: 0,
      errors: 0,
      unchanged: 0,
      nonEmptyDrilldown: 0,
      emptyDrilldown: 0,
      turns: /** @type {Map<number, { calls: number, focus: number, drilldown: number }>} */ (new Map()),
    },
  }
}

/**
 * @param {Record<string, number>} tools
 * @param {string} tool
 */
function bumpTool(tools, tool) {
  if (tool !== '') tools[tool] = (tools[tool] ?? 0) + 1
}

/**
 * Count one context read into its session accumulator.
 * @param {ReturnType<typeof createSessionState>} state
 * @param {UsageEvent} event
 */
function applyContext(state, event) {
  const ctx = state.context
  const meta = event.meta
  ctx.calls += 1
  if (meta.cached === true) ctx.unchanged += 1
  /** @type {{ calls: number, focus: number, drilldown: number } | null} */
  let turn = null
  if (event.turn !== null) {
    const existing = ctx.turns.get(event.turn)
    if (existing === undefined) {
      turn = { calls: 0, focus: 0, drilldown: 0 }
      ctx.turns.set(event.turn, turn)
    } else {
      turn = existing
    }
    turn.calls += 1
  }
  if (event.result === 'focus') {
    ctx.focus += 1
    if (turn !== null) turn.focus += 1
  } else if (event.result === 'drilldown') {
    ctx.drilldown += 1
    if (turn !== null) turn.drilldown += 1
    if (typeof meta.childCount === 'number' && meta.childCount > 0) ctx.nonEmptyDrilldown += 1
    else ctx.emptyDrilldown += 1
  } else if (event.result === 'overview') {
    ctx.overview += 1
  } else if (event.result === 'suggest') {
    ctx.suggest += 1
  } else if (event.result === 'error') {
    ctx.errors += 1
  }
}

/**
 * Count one classifier answer; write-path answers count towards attempts and
 * the pending second-pass queue, advice answers go to their own bucket.
 * @param {ReturnType<typeof createSessionState>} state
 * @param {UsageEvent} event
 * @param {Map<string, ReturnType<typeof createSessionState>>} autoCreated
 */
function applyClassify(state, event, autoCreated) {
  const meta = event.meta
  const purpose = typeof meta.purpose === 'string' ? meta.purpose : 'write'
  const decision = typeof meta.decision === 'string' ? meta.decision : 'unknown'
  const decisive = meta.decisive === true
  const candidates = Array.isArray(meta.candidates) ? meta.candidates : []
  const cl = state.classification
  if (purpose !== 'write') {
    cl.advice.total += 1
    if (decision === 'reuse') cl.advice.reuse += 1
    else if (decision === 'empty') cl.advice.empty += 1
    else if (decisive) cl.advice.unique += 1
    else cl.advice.multi += 1
    return
  }
  cl.attempts += 1
  cl.decisions[decision] = (cl.decisions[decision] ?? 0) + 1
  const targetCount = decision === 'empty' ? 0 : decisive ? 1 : candidates.length
  const bucket = String(Math.min(3, targetCount))
  cl.candidates[bucket] += 1
  if (decision === 'reuse') {
    cl.reuse += 1
  } else if (decision === 'empty') {
    cl.empty += 1
  } else if (decisive) {
    cl.unique += 1
    cl.autoWrites += 1
    if (typeof meta.createdTaskId === 'string' && meta.createdTaskId !== '') {
      cl.autoCreated += 1
      autoCreated.set(meta.createdTaskId, state)
    }
  } else {
    cl.multi += 1
    cl.candidateTotal += candidates.length
    cl.pending.push({ createdAt: event.createdAt, turn: event.turn, candidates })
  }
}

/**
 * Pair an explicit write with an earlier refused landing in the same session
 * when it belongs to the same turn or arrives within the pairing window.
 * @param {ReturnType<typeof createSessionState>} state
 * @param {UsageEvent} event
 */
function applyResolve(state, event) {
  const cl = state.classification
  const index = cl.pending.findIndex((pending) => {
    const sameTurn = pending.turn !== null && event.turn !== null && pending.turn === event.turn
    return sameTurn || Date.parse(event.createdAt) - Date.parse(pending.createdAt) <= PAIR_WINDOW_MS
  })
  if (index === -1) return
  const [pending] = cl.pending.splice(index, 1)
  const meta = event.meta
  const chosen = meta.purpose === 'track' ? meta.targetId : meta.attachId
  const candidates = pending.candidates
  const hit = candidates.some(candidate => candidate.id === chosen)
  cl.resolved += 1
  if (hit) cl.covered += 1
  if (candidates.length > 0 && candidates[0].id === chosen) cl.top1 += 1
}

/**
 * Mark the auto-created landing corrected when the task later moves to another
 * parent. The correction is attributed to the session whose landing was wrong.
 * @param {UsageEvent} event
 * @param {Map<string, ReturnType<typeof createSessionState>>} autoCreated
 */
function applyCorrection(event, autoCreated) {
  const original = autoCreated.get(event.taskId)
  if (original === undefined) return
  original.classification.corrected += 1
  autoCreated.delete(event.taskId)
}

/**
 * Turn one accumulated session into the public session record.
 * @param {any} state
 * @returns {SessionHealth}
 */
function finalizeSession(state) {
  const cl = state.classification
  const ctx = state.context
  const pending = cl.pending
  const oldestUnresolvedAt = pending.length > 0 ? pending[0].createdAt : null
  /** @type {Record<string, number>} */
  const turnBuckets = { '0': 0, '1': 0, '2': 0, '3': 0 }
  // turnBuckets is keyed by drill-down count buckets 0..3
  let maxDrilldownsPerTurn = 0
  let traversalTurns = 0
  let focusOnlyTurns = 0
  for (const turn of ctx.turns.values()) {
    const bucket = String(Math.min(3, turn.drilldown))
    turnBuckets[bucket] += 1
    if (turn.drilldown > maxDrilldownsPerTurn) maxDrilldownsPerTurn = turn.drilldown
    if (turn.drilldown > 0) traversalTurns += 1
    else if (turn.focus > 0) focusOnlyTurns += 1
  }
  const autoWritesDenominator = cl.autoWrites + cl.resolved
  const observedNumerator = cl.autoWrites - cl.corrected + cl.covered
  return {
    sessionId: state.sessionId,
    lastActivity: state.lastActivity,
    events: state.events,
    tools: state.tools,
    classification: {
      attempts: cl.attempts,
      unique: cl.unique,
      multi: cl.multi,
      reuse: cl.reuse,
      empty: cl.empty,
      autoWrites: cl.autoWrites,
      autoCreated: cl.autoCreated,
      corrected: cl.corrected,
      candidateTotal: cl.candidateTotal,
      candidates: cl.candidates,
      decisions: cl.decisions,
      resolved: cl.resolved,
      covered: cl.covered,
      top1: cl.top1,
      unresolved: pending.length,
      oldestUnresolvedAt,
      avgCandidates: cl.multi > 0 ? cl.candidateTotal / cl.multi : 0,
      uniqueRate: ratio(cl.unique, cl.attempts),
      multiRate: ratio(cl.multi, cl.attempts),
      reuseRate: ratio(cl.reuse, cl.attempts),
      emptyRate: ratio(cl.empty, cl.attempts),
      correctionRate: ratio(cl.corrected, cl.autoCreated),
      resolvedRate: ratio(cl.resolved, cl.multi),
      candidateHitRate: ratio(cl.covered, cl.resolved),
      top1Rate: ratio(cl.top1, cl.resolved),
      observedAccuracy: ratio(observedNumerator, autoWritesDenominator),
      advice: cl.advice,
    },
    alerts: [],
    context: {
      calls: ctx.calls,
      focus: ctx.focus,
      overview: ctx.overview,
      drilldown: ctx.drilldown,
      suggest: ctx.suggest,
      errors: ctx.errors,
      unchanged: ctx.unchanged,
      nonEmptyDrilldown: ctx.nonEmptyDrilldown,
      emptyDrilldown: ctx.emptyDrilldown,
      turns: ctx.turns.size,
      traversalTurns,
      focusOnlyTurns,
      maxDrilldownsPerTurn,
      turnBuckets,
    },
  }
}

/**
 * Sum classification metrics over the sessions.
 * @param {SessionHealth[]} sessions
 */
function aggregateClassification(sessions) {
  /** @type {Record<string, any>} */
  const total = {
    attempts: 0,
    unique: 0,
    multi: 0,
    reuse: 0,
    empty: 0,
    autoWrites: 0,
    autoCreated: 0,
    corrected: 0,
    candidateTotal: 0,
    candidates: /** @type {Record<string, number>} */ ({ '0': 0, '1': 0, '2': 0, '3': 0 }),
    decisions: /** @type {Record<string, number>} */ ({ child: 0, sibling: 0, ambiguous: 0, line: 0, orphan: 0, reuse: 0, empty: 0 }),
    resolved: 0,
    covered: 0,
    top1: 0,
    unresolved: 0,
    advice: { total: 0, unique: 0, multi: 0, reuse: 0, empty: 0 },
  }
  for (const session of sessions) {
    const cl = session.classification
    total.attempts += cl.attempts
    total.unique += cl.unique
    total.multi += cl.multi
    total.reuse += cl.reuse
    total.empty += cl.empty
    total.autoWrites += cl.autoWrites
    total.autoCreated += cl.autoCreated
    total.corrected += cl.corrected
    total.candidateTotal += cl.candidateTotal
    total.resolved += cl.resolved
    total.covered += cl.covered
    total.top1 += cl.top1
    total.unresolved += cl.unresolved
    for (const key of BUCKETS) total.candidates[key] += cl.candidates[key]
    for (const [key, value] of Object.entries(cl.decisions)) total.decisions[key] = (total.decisions[key] ?? 0) + value
    total.advice.total += cl.advice.total
    total.advice.unique += cl.advice.unique
    total.advice.multi += cl.advice.multi
    total.advice.reuse += cl.advice.reuse
    total.advice.empty += cl.advice.empty
  }
  const denominator = total.autoWrites + total.resolved
  return {
    ...total,
    avgCandidates: total.multi > 0 ? total.candidateTotal / total.multi : 0,
    uniqueRate: ratio(total.unique, total.attempts),
    multiRate: ratio(total.multi, total.attempts),
    reuseRate: ratio(total.reuse, total.attempts),
    emptyRate: ratio(total.empty, total.attempts),
    correctionRate: ratio(total.corrected, total.autoCreated),
    resolvedRate: ratio(total.resolved, total.multi),
    candidateHitRate: ratio(total.covered, total.resolved),
    top1Rate: ratio(total.top1, total.resolved),
    observedAccuracy: ratio(total.autoWrites - total.corrected + total.covered, denominator),
  }
}

/**
 * Sum context metrics over the sessions plus the global session distribution.
 * @param {SessionHealth[]} sessions
 */
function aggregateContext(sessions) {
  /** @type {Record<string, any>} */
  const total = {
    calls: 0,
    focus: 0,
    overview: 0,
    drilldown: 0,
    suggest: 0,
    errors: 0,
    unchanged: 0,
    nonEmptyDrilldown: 0,
    emptyDrilldown: 0,
    sessionsWithContext: 0,
    focusSessions: 0,
    traversalSessions: 0,
    focusOnlySessions: 0,
    turns: 0,
    traversalTurns: 0,
    focusOnlyTurns: 0,
    maxDrilldownsPerTurn: 0,
    turnBuckets: /** @type {Record<string, number>} */ ({ '0': 0, '1': 0, '2': 0, '3': 0 }),
    sessionBuckets: /** @type {Record<string, number>} */ ({ '0': 0, '1': 0, '2': 0, '3': 0 }),
  }
  for (const session of sessions) {
    const ctx = session.context
    total.calls += ctx.calls
    total.focus += ctx.focus
    total.overview += ctx.overview
    total.drilldown += ctx.drilldown
    total.suggest += ctx.suggest
    total.errors += ctx.errors
    total.unchanged += ctx.unchanged
    total.nonEmptyDrilldown += ctx.nonEmptyDrilldown
    total.emptyDrilldown += ctx.emptyDrilldown
    total.turns += ctx.turns
    total.traversalTurns += ctx.traversalTurns
    total.focusOnlyTurns += ctx.focusOnlyTurns
    if (ctx.maxDrilldownsPerTurn > total.maxDrilldownsPerTurn) total.maxDrilldownsPerTurn = ctx.maxDrilldownsPerTurn
    for (const key of BUCKETS) total.turnBuckets[key] += ctx.turnBuckets[key]
    if (ctx.calls > 0) {
      total.sessionsWithContext += 1
      const bucket = String(Math.min(3, ctx.drilldown))
      total.sessionBuckets[bucket] += 1
    }
    if (ctx.focus > 0) {
      total.focusSessions += 1
      if (ctx.drilldown > 0) total.traversalSessions += 1
      else total.focusOnlySessions += 1
    }
  }
  return {
    ...total,
    avgCallsPerSession: total.sessionsWithContext > 0 ? total.calls / total.sessionsWithContext : 0,
    avgDrilldownPerSession: total.sessionsWithContext > 0 ? total.drilldown / total.sessionsWithContext : 0,
    traversalSessionRate: ratio(total.traversalSessions, total.focusSessions),
    focusOnlySessionRate: ratio(total.focusOnlySessions, total.focusSessions),
    drilldownFindRate: ratio(total.drilldown - total.emptyDrilldown, total.drilldown),
  }
}

/**
 * Sum tool call counts across sessions.
 * @param {SessionHealth[]} sessions
 * @returns {Record<string, number>}
 */
function aggregateTools(sessions) {
  /** @type {Record<string, number>} */
  const tools = {}
  for (const session of sessions) {
    for (const [tool, count] of Object.entries(session.tools)) tools[tool] = (tools[tool] ?? 0) + count
  }
  return tools
}

/**
 * Tree-quality facts from the tasks table: the data the classifier reads.
 * The daily snapshot and the health report share this derivation.
 * @param {TaskRow[]} rows
 */
export function treeHealth(rows) {
  /** @type {TaskRow[]} */
  const rowList = rows
  const children = new Map()
  for (const row of rowList) {
    if (row.parentId !== null) {
      children.set(row.parentId, (children.get(row.parentId) ?? 0) + 1)
    }
  }
  /** @param {TaskRow} row @returns {number} */
  const depthOf = (row) => {
    const byId = new Map(rowList.map(entry => [entry.id, entry]))
    let depth = 1
    /** @type {Set<string>} */
    const seen = new Set()
    let parentId = row.parentId
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId)
      const parent = byId.get(parentId)
      if (parent === undefined) break
      depth += 1
      parentId = parent.parentId
    }
    return depth
  }
  /** @type {Record<string, number>} */
  const kinds = {}
  /** @type {Map<string, number>} */
  const titles = new Map()
  let leaves = 0
  let leavesWithDoneWhen = 0
  let maxDepth = 0
  let deepTasks = 0
  for (const row of rowList) {
    kinds[row.kind] = (kinds[row.kind] ?? 0) + 1
    const title = row.title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
    if (title !== '') titles.set(title, (titles.get(title) ?? 0) + 1)
    const depth = depthOf(row)
    if (depth > maxDepth) maxDepth = depth
    if (depth > 4) deepTasks += 1
    if (!children.has(row.id)) {
      leaves += 1
      if (typeof row.doneWhen === 'string' && row.doneWhen.trim() !== '') leavesWithDoneWhen += 1
    }
  }
  let duplicateGroups = 0
  let duplicateTasks = 0
  for (const count of titles.values()) {
    if (count > 1) {
      duplicateGroups += 1
      duplicateTasks += count
    }
  }
  return {
    total: rowList.length,
    kinds,
    leaves,
    leavesWithDoneWhen,
    doneWhenCoverage: ratio(leavesWithDoneWhen, leaves),
    maxDepth,
    deepTasks,
    duplicateTitleGroups: duplicateGroups,
    duplicateTitleTasks: duplicateTasks,
  }
}

/**
 * One alert descriptor.
 * @param {string} code
 * @param {'high' | 'warn'} severity
 * @param {Record<string, number | null>} values
 */
function alertOf(code, severity, values) {
  return { code, severity, values }
}

/**
 * Session-level risk rules. Thresholds are deliberately explicit and shown in
 * docs/health-monitor.md; a session only alerts when it is above both the
 * absolute risk bar and (where applicable) its peer baseline.
 * @param {SessionHealth} session
 * @param {{ classification: ReturnType<typeof aggregateClassification>, context: ReturnType<typeof aggregateContext> }} overall
 * @param {number} nowMs
 */
function alertsForSession(session, overall, nowMs) {
  const alerts = []
  const cl = session.classification
  const ctx = session.context
  if (cl.corrected > 0) alerts.push(alertOf('landing_corrected', 'high', { count: cl.corrected }))
  const globalCl = /** @type {any} */ (overall.classification)
  const globalAttempts = globalCl.attempts
  const base = globalAttempts > 0 ? globalCl.multi / globalAttempts : 0
  if (cl.attempts >= 2 && cl.multi * 5 >= cl.attempts * 3) {
    const multiRate = cl.multi / cl.attempts
    const high = cl.multi * 5 >= cl.attempts * 4 || multiRate - base >= 0.4
    alerts.push(alertOf('landing_second_pass', high ? 'high' : 'warn', { rate: multiRate, base }))
  }
  if (cl.multi >= 2 && cl.avgCandidates >= 2.5) alerts.push(alertOf('landing_candidates', 'warn', { avg: cl.avgCandidates }))
  if (cl.oldestUnresolvedAt !== null && nowMs - Date.parse(cl.oldestUnresolvedAt) > UNRESOLVED_AGE_MS) {
    alerts.push(alertOf('landing_unresolved', 'warn', { count: cl.unresolved }))
  }
  if (ctx.focus > 0 && ctx.drilldown >= 2 && (ctx.drilldown >= 3 || ctx.maxDrilldownsPerTurn >= 2)) {
    const high = ctx.drilldown >= 5 || ctx.maxDrilldownsPerTurn >= 3
    alerts.push(alertOf('context_traversal', high ? 'high' : 'warn', { count: ctx.drilldown, maxTurn: ctx.maxDrilldownsPerTurn }))
  }
  const meanCalls = overall.context.avgCallsPerSession
  if (ctx.calls >= 8 || (ctx.calls >= 6 && ctx.calls >= meanCalls * 1.5)) {
    const high = ctx.calls >= 12 || (ctx.calls >= 8 && ctx.calls >= meanCalls * 2)
    alerts.push(alertOf('context_calls', high ? 'high' : 'warn', { count: ctx.calls, mean: meanCalls }))
  }
  if (ctx.overview >= 2 && ctx.focus === 0) alerts.push(alertOf('context_no_focus', 'warn', { count: ctx.overview }))
  if (ctx.drilldown >= 2 && ctx.emptyDrilldown >= 2) alerts.push(alertOf('context_empty', 'warn', { count: ctx.emptyDrilldown }))
  if (ctx.errors > 0) alerts.push(alertOf('context_error', ctx.errors >= 2 ? 'high' : 'warn', { count: ctx.errors }))
  return alerts
}

/**
 * Build the complete health report for the last `days` days.
 * @param {GanttStore} store
 * @param {{ days?: number, now?: Date }} [options]
 */
export function healthReport(store, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const days = Number.isInteger(options.days) ? /** @type {number} */ (options.days) : 30
  const since = new Date(now.getTime() - days * DAY_MS).toISOString()
  const rows = store.db.prepare(
    `SELECT id, kind, tool, session_id AS sessionId, turn, task_id AS taskId, result, meta, created_at AS createdAt
     FROM usage_events WHERE created_at >= ? ORDER BY created_at ASC, rowid ASC`,
  ).all(since)
  /** @type {Map<string, ReturnType<typeof createSessionState>>} */
  const states = new Map()
  const autoCreated = new Map()
  for (const row of rows) {
    const event = /** @type {UsageEvent} */ ({ ...row, meta: parseMeta(/** @type {string} */ (row.meta)) })
    let state = states.get(event.sessionId)
    if (state === undefined) {
      state = createSessionState(event.sessionId)
      states.set(event.sessionId, state)
    }
    state.events += 1
    state.lastActivity = event.createdAt
    if (event.kind === 'context') {
      applyContext(state, event)
      bumpTool(state.tools, event.tool)
    } else if (event.kind === 'classify') {
      applyClassify(state, event, autoCreated)
      if (event.meta.purpose !== 'context_for') bumpTool(state.tools, event.tool)
    } else if (event.kind === 'resolve') {
      applyResolve(state, event)
      bumpTool(state.tools, event.tool)
    } else if (event.kind === 'correction') {
      applyCorrection(event, autoCreated)
      bumpTool(state.tools, event.tool)
    }
  }
  const sessions = [...states.values()].map(state => finalizeSession(state))
  sessions.sort((left, right) => right.lastActivity.localeCompare(left.lastActivity) || left.sessionId.localeCompare(right.sessionId))
  const classification = aggregateClassification(sessions)
  const context = aggregateContext(sessions)
  const overall = { classification, context }
  for (const session of sessions) {
    session.alerts = alertsForSession(session, overall, now.getTime())
  }
  const alerts = []
  for (const session of sessions) {
    for (const alert of session.alerts) alerts.push({ ...alert, sessionId: session.sessionId })
  }
  /** @type {Record<string, number>} */
  const rank = { high: 0, warn: 1 }
  alerts.sort((left, right) => {
    const leftSession = String(left.sessionId)
    const rightSession = String(right.sessionId)
    return rank[left.severity] - rank[right.severity] || left.code.localeCompare(right.code) || leftSession.localeCompare(rightSession)
  })
  return {
    generatedAt: now.toISOString(),
    days,
    since,
    tree: treeHealth(store.listRows()),
    classification,
    context,
    tools: aggregateTools(sessions),
    sessions,
    alerts,
  }
}
