import { afterEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'

let store
const NOW = new Date('2026-12-20T12:00:00.000Z')

afterEach(() => {
  store?.close()
  store = undefined
})

/** Record one usage event with test-friendly defaults. */
function add(event, overrides = {}) {
  return store.recordUsage({
    at: '2026-12-20T10:00:00.000Z',
    tool: 'gantt_context',
    ...event,
    ...overrides,
  })
}

/** Record one classifier event. */
function classify(sessionId, decision, options = {}) {
  const { decisive = false, candidates = [], purpose = 'write', tool = 'gantt_create_task', at = '2026-12-20T10:00:00.000Z', turn = 1, ...extra } = options
  return add({
    kind: 'classify',
    tool,
    sessionId,
    turn,
    result: decision,
    at,
    meta: {
      purpose,
      decision,
      decisive,
      weak: false,
      queryTitle: 'query',
      candidates,
      scores: { best: null, parent: null, rival: null, branch: null },
      ...extra,
    },
  })
}

/** Candidate fixture. */
function candidate(id, score = 0.5) {
  return { id, as: 'child', siblingOfId: null, score }
}

/** Record one context event. */
function context(sessionId, result, options = {}) {
  const { tool = 'gantt_context', turn = null, at = '2026-12-20T10:00:00.000Z', meta = {} } = options
  return add({ kind: 'context', tool, sessionId, turn, result, at, meta })
}

describe('usage event storage', () => {
  it('validates and records minimal and complete events', () => {
    store = new GanttStore(':memory:')
    expect(() => store.recordUsage(null)).toThrow('usage entry must be an object')
    expect(() => store.recordUsage('x')).toThrow('usage entry must be an object')
    expect(() => store.recordUsage([])).toThrow('usage entry must be an object')
    expect(() => store.recordUsage({ kind: 5 })).toThrow('usage kind is required')
    expect(() => store.recordUsage({ kind: '   ' })).toThrow('usage kind is required')
    expect(() => store.recordUsage({ kind: 'context', sessionId: 'x'.repeat(201) })).toThrow('sessionId must be at most 200 characters')
    expect(() => store.recordUsage({ kind: 'context', turn: -1 })).toThrow('turn must be a non-negative integer')
    expect(() => store.recordUsage({ kind: 'context', turn: 1.5 })).toThrow('turn must be a non-negative integer')
    expect(() => store.recordUsage({ kind: 'context', turn: '2' })).toThrow('turn must be a non-negative integer')
    expect(() => store.recordUsage({ kind: 'context', meta: null })).toThrow('usage meta must be an object')
    expect(() => store.recordUsage({ kind: 'context', meta: [] })).toThrow('usage meta must be an object')
    expect(() => store.recordUsage({ kind: 'context', meta: 'x' })).toThrow('usage meta must be an object')

    const minimal = store.recordUsage({ kind: 'context' })
    expect(minimal).toMatchObject({ kind: 'context', tool: '', sessionId: '', turn: null, taskId: '', result: '', meta: {} })
    expect(Number.isNaN(Date.parse(minimal.createdAt))).toBe(false)

    const complete = store.recordUsage({
      kind: 'context',
      tool: 'gantt_context',
      sessionId: ' s1 ',
      turn: 2,
      taskId: 't1',
      result: 'focus',
      meta: { cached: true },
      at: '2026-12-20T09:00:00.000Z',
    })
    expect(complete).toMatchObject({
      kind: 'context',
      tool: 'gantt_context',
      sessionId: 's1',
      turn: 2,
      taskId: 't1',
      result: 'focus',
      createdAt: '2026-12-20T09:00:00.000Z',
      meta: { cached: true },
    })
    expect(add({ kind: 'context', sessionId: 's1', at: '', tool: 5, taskId: 4, result: 3 })).toMatchObject({
      tool: '',
      taskId: '',
      result: '',
    })
  })

  it('returns an empty report when nothing was recorded', () => {
    store = new GanttStore(':memory:')
    const report = store.healthReport({ now: NOW, days: 14 })
    expect(report.days).toBe(14)
    expect(report.since).toBe('2026-12-06T12:00:00.000Z')
    expect(report.tree).toMatchObject({ total: 0, leaves: 0, doneWhenCoverage: null, maxDepth: 0 })
    expect(report.classification).toMatchObject({
      attempts: 0,
      avgCandidates: 0,
      uniqueRate: null,
      multiRate: null,
      observedAccuracy: null,
    })
    expect(report.context).toMatchObject({
      calls: 0,
      sessionsWithContext: 0,
      avgCallsPerSession: 0,
      avgDrilldownPerSession: 0,
      traversalSessionRate: null,
      focusOnlySessionRate: null,
      drilldownFindRate: null,
    })
    expect(report.tools).toEqual({})
    expect(report.sessions).toEqual([])
    expect(report.alerts).toEqual([])
    const defaulted = store.healthReport()
    expect(defaulted.days).toBe(30)
    expect(Number.isNaN(Date.parse(defaulted.generatedAt))).toBe(false)
  })
})

describe('landing classification metrics', () => {
  it('aggregates decisive, reuse, empty, multi, second-pass, correction, and advice', () => {
    store = new GanttStore(':memory:')
    add({ kind: 'classify', tool: 'gantt_create_task', sessionId: 's1', turn: 1, result: 'child', meta: { purpose: 'write', decision: 'child', decisive: true, candidates: [], createdTaskId: 'task-1' } })
    add({ kind: 'correction', tool: 'gantt_update_task', sessionId: 's1', turn: 2, taskId: 'task-1', result: 'moved', at: '2026-12-20T10:01:00.000Z', meta: { fromParentId: 'p1', toParentId: 'p2' } })
    add({ kind: 'correction', tool: 'gantt_update_task', sessionId: 's1', turn: 2, taskId: 'unknown', result: 'moved', at: '2026-12-20T10:02:00.000Z', meta: {} })
    classify('s1', 'reuse', { decisive: true, tool: 'gantt_track', turn: 3 })
    classify('s1', 'empty', { turn: 4 })
    classify('s1', 'ambiguous', { candidates: [candidate('c1'), candidate('c2')], turn: 5 })
    add({ kind: 'resolve', tool: 'gantt_create_task', sessionId: 's1', turn: 5, result: 'resolved', at: '2026-12-20T10:03:00.000Z', meta: { purpose: 'create', attachId: 'c1', targetId: '' } })
    classify('s1', 'sibling', { candidates: [candidate('c3')], turn: 6, at: '2026-12-20T10:04:00.000Z' })
    add({ kind: 'resolve', tool: 'gantt_capture', sessionId: 's1', turn: 7, result: 'resolved', at: '2026-12-20T10:05:00.000Z', meta: { purpose: 'capture', attachId: 'other', targetId: '' } })
    classify('s1', 'line', { candidates: [candidate('c4'), candidate('c5'), candidate('c6')], turn: 8, at: '2026-12-20T10:06:00.000Z' })
    add({ kind: 'resolve', tool: 'gantt_track', sessionId: 's1', turn: 9, result: 'resolved', at: '2026-12-20T10:07:00.000Z', meta: { purpose: 'track', targetId: 'c4' } })
    classify('s1', 'orphan', { candidates: [], turn: 10, at: '2026-12-20T10:08:00.000Z' })
    // Advice events cover all four advice outcomes.
    classify('s1', 'reuse', { purpose: 'suggest', decisive: true, tool: 'gantt_suggest_landing', at: '2026-12-20T10:09:00.000Z' })
    classify('s1', 'empty', { purpose: 'suggest', tool: 'gantt_suggest_landing', at: '2026-12-20T10:09:01.000Z' })
    classify('s1', 'child', { purpose: 'suggest', decisive: true, tool: 'gantt_suggest_landing', at: '2026-12-20T10:09:02.000Z' })
    classify('s1', 'ambiguous', { purpose: 'context_for', candidates: [candidate('c1')], tool: 'gantt_context', at: '2026-12-20T10:09:03.000Z' })
    // Raw event with missing meta fields falls back to write/unknown.
    add({ kind: 'classify', tool: 'gantt_create_task', sessionId: 's1', turn: 11, result: '', at: '2026-12-20T10:10:00.000Z', meta: {} })
    const report = store.healthReport({ now: NOW, days: 30 })
    const cl = report.classification
    expect(cl.attempts).toBe(8)
    expect(cl.unique).toBe(1)
    expect(cl.autoWrites).toBe(1)
    expect(cl.autoCreated).toBe(1)
    expect(cl.corrected).toBe(1)
    expect(cl.reuse).toBe(1)
    expect(cl.empty).toBe(1)
    expect(cl.multi).toBe(5)
    expect(cl.decisions).toMatchObject({ child: 1, sibling: 1, ambiguous: 1, line: 1, orphan: 1, reuse: 1, unknown: 1 })
    expect(cl.candidates).toEqual({ '0': 3, '1': 3, '2': 1, '3': 1 })
    expect(cl.candidateTotal).toBe(6)
    expect(cl.avgCandidates).toBe(1.2)
    expect(cl.resolved).toBe(3)
    expect(cl.covered).toBe(2)
    expect(cl.top1).toBe(2)
    expect(cl.candidateHitRate).toBeCloseTo(2 / 3)
    expect(cl.top1Rate).toBeCloseTo(2 / 3)
    expect(cl.correctionRate).toBe(1)
    expect(cl.observedAccuracy).toBeCloseTo((cl.autoWrites - cl.corrected + cl.covered) / (cl.autoWrites + cl.resolved))
    expect(cl.advice).toEqual({ total: 4, unique: 1, multi: 1, reuse: 1, empty: 1 })
    expect(report.tools).toEqual({
      gantt_create_task: 8,
      gantt_update_task: 2,
      gantt_track: 2,
      gantt_capture: 1,
      gantt_suggest_landing: 3,
    })
    const session = report.sessions.find(item => item.sessionId === 's1')
    expect(session.alerts.map(alert => alert.code)).toContain('landing_corrected')
    expect(report.alerts[0]).toMatchObject({ code: 'landing_corrected', severity: 'high', sessionId: 's1' })
  })

  it('pairs a second pass only within the same turn or the time window', () => {
    store = new GanttStore(':memory:')
    classify('t1', 'ambiguous', { candidates: [candidate('a')], turn: 1, at: '2026-12-20T10:00:00.000Z' })
    add({ kind: 'resolve', tool: 'gantt_create_task', sessionId: 't1', turn: 2, result: 'resolved', at: '2026-12-20T10:10:00.000Z', meta: { purpose: 'create', attachId: 'a', targetId: '' } })
    classify('t2', 'ambiguous', { candidates: [candidate('b')], turn: 1, at: '2026-12-20T10:00:00.000Z' })
    add({ kind: 'resolve', tool: 'gantt_create_task', sessionId: 't2', turn: 1, result: 'resolved', at: '2026-12-20T10:40:00.000Z', meta: { purpose: 'create', attachId: 'b', targetId: '' } })
    classify('t3', 'ambiguous', { candidates: [candidate('c')], turn: 1, at: '2026-12-20T10:00:00.000Z' })
    add({ kind: 'resolve', tool: 'gantt_create_task', sessionId: 't3', turn: 2, result: 'resolved', at: '2026-12-20T10:31:00.000Z', meta: { purpose: 'create', attachId: 'c', targetId: '' } })
    // A resolve with no pending refusal is ignored.
    add({ kind: 'resolve', tool: 'gantt_track', sessionId: 't4', turn: 1, result: 'resolved', at: '2026-12-20T10:00:00.000Z', meta: { purpose: 'track', targetId: 'x' } })
    const report = store.healthReport({ now: NOW, days: 30 })
    const byId = new Map(report.sessions.map(session => [session.sessionId, session]))
    expect(byId.get('t1').classification).toMatchObject({ resolved: 1, covered: 1, top1: 1, unresolved: 0 })
    expect(byId.get('t2').classification).toMatchObject({ resolved: 1, covered: 1, top1: 1 })
    expect(byId.get('t3').classification).toMatchObject({ resolved: 0, covered: 0, unresolved: 1 })
    expect(byId.get('t4').classification.attempts).toBe(0)
    expect(byId.get('t3').alerts.map(alert => alert.code)).toContain('landing_unresolved')
  })

  it('alerts on second-pass ratio, candidate spread, and unresolved landings', () => {
    store = new GanttStore(':memory:')
    classify('warn', 'ambiguous', { candidates: [candidate('a')], turn: 1, at: '2026-12-20T10:00:00.000Z' })
    classify('warn', 'ambiguous', { candidates: [candidate('a')], turn: 2, at: '2026-12-20T10:01:00.000Z' })
    classify('warn', 'child', { decisive: true, turn: 3, at: '2026-12-20T10:02:00.000Z' })
    const warnReport = store.healthReport({ now: NOW, days: 30 })
    expect(warnReport.alerts.find(alert => alert.code === 'landing_second_pass')).toMatchObject({
      severity: 'warn',
      sessionId: 'warn',
    })

    store = new GanttStore(':memory:')
    classify('high', 'ambiguous', { candidates: [candidate('a')], turn: 1, at: '2026-12-20T10:00:00.000Z' })
    classify('high', 'ambiguous', { candidates: [candidate('a')], turn: 2, at: '2026-12-20T10:01:00.000Z' })
    const highReport = store.healthReport({ now: NOW, days: 30 })
    expect(highReport.alerts.find(alert => alert.code === 'landing_second_pass')).toMatchObject({ severity: 'high' })

    store = new GanttStore(':memory:')
    classify('dev', 'ambiguous', { candidates: [candidate('a')], turn: 1, at: '2026-12-20T10:00:00.000Z' })
    classify('dev', 'ambiguous', { candidates: [candidate('a')], turn: 2, at: '2026-12-20T10:01:00.000Z' })
    classify('dev', 'child', { decisive: true, turn: 3, at: '2026-12-20T10:02:00.000Z' })
    for (let index = 0; index < 10; index += 1) {
      classify('quiet', 'child', { decisive: true, turn: index, at: '2026-12-20T10:00:00.000Z' })
    }
    const devReport = store.healthReport({ now: NOW, days: 30 })
    expect(devReport.alerts.find(alert => alert.code === 'landing_second_pass' && alert.sessionId === 'dev')).toMatchObject({ severity: 'high' })

    store = new GanttStore(':memory:')
    classify('spread', 'ambiguous', { candidates: [candidate('a'), candidate('b'), candidate('c')], turn: 1 })
    classify('spread', 'ambiguous', { candidates: [candidate('a'), candidate('b')], turn: 2 })
    classify('two-unique', 'child', { decisive: true })
    classify('two-unique', 'child', { decisive: true })
    classify('narrow', 'ambiguous', { candidates: [candidate('a')], turn: 1 })
    classify('narrow', 'ambiguous', { candidates: [candidate('a')], turn: 2 })
    const spreadReport = store.healthReport({ now: NOW, days: 30 })
    expect(spreadReport.alerts.find(alert => alert.code === 'landing_candidates')).toMatchObject({
      severity: 'warn',
      sessionId: 'spread',
    })
    expect(spreadReport.alerts.some(alert => alert.code === 'landing_candidates' && alert.sessionId === 'narrow')).toBe(false)
    expect(spreadReport.alerts.some(alert => alert.code === 'landing_second_pass' && alert.sessionId === 'two-unique')).toBe(false)

    store = new GanttStore(':memory:')
    classify('recent', 'ambiguous', { candidates: [candidate('a')], turn: 1, at: '2026-12-20T11:58:00.000Z' })
    const recentReport = store.healthReport({ now: NOW, days: 30 })
    expect(recentReport.alerts.some(alert => alert.code === 'landing_unresolved')).toBe(false)
  })
})

describe('context metrics and alerts', () => {
  it('aggregates focus, overview, drill-down, suggestions, errors, and turn buckets', () => {
    store = new GanttStore(':memory:')
    context('c1', 'focus', { turn: 1, at: '2026-12-20T10:00:00.000Z' })
    context('c1', 'focus', { turn: 2, at: '2026-12-20T10:01:00.000Z', meta: { cached: true } })
    context('c1', 'drilldown', { turn: 2, at: '2026-12-20T10:02:00.000Z', meta: { childCount: 2 } })
    context('c1', 'drilldown', { turn: 3, at: '2026-12-20T10:03:00.000Z', meta: { childCount: 0 } })
    context('c1', 'overview', { turn: 4, at: '2026-12-20T10:04:00.000Z' })
    context('c1', 'suggest', { turn: 4, at: '2026-12-20T10:05:00.000Z' })
    context('c1', 'error', { turn: null, at: '2026-12-20T10:06:00.000Z', tool: '' })
    context('c1', 'focus', { turn: null, at: '2026-12-20T10:07:00.000Z' })
    context('c1', 'unknown', { turn: 5, at: '2026-12-20T10:08:00.000Z' })
    context('c1', 'drilldown', { turn: null, at: '2026-12-20T10:09:00.000Z', meta: { childCount: 1 } })
    const report = store.healthReport({ now: NOW, days: 30 })
    const ctx = report.context
    expect(ctx).toMatchObject({
      calls: 10,
      focus: 3,
      overview: 1,
      drilldown: 3,
      suggest: 1,
      errors: 1,
      unchanged: 1,
      nonEmptyDrilldown: 2,
      emptyDrilldown: 1,
      sessionsWithContext: 1,
      focusSessions: 1,
      traversalSessions: 1,
      focusOnlySessions: 0,
      turns: 5,
      traversalTurns: 2,
      focusOnlyTurns: 1,
      maxDrilldownsPerTurn: 1,
      sessionBuckets: { '0': 0, '1': 0, '2': 0, '3': 1 },
      drilldownFindRate: 2 / 3,
    })
    expect(ctx.turnBuckets).toEqual({ '0': 3, '1': 2, '2': 0, '3': 0 })
    expect(ctx.avgCallsPerSession).toBe(10)
    expect(ctx.avgDrilldownPerSession).toBe(3)
    expect(ctx.traversalSessionRate).toBe(1)
    expect(ctx.focusOnlySessionRate).toBe(0)
    expect(report.tools.gantt_context).toBe(9)
    const session = report.sessions[0]
    expect(session.context.calls).toBe(10)
    expect(session.alerts.find(alert => alert.code === 'context_traversal')).toMatchObject({ severity: 'warn' })
  })

  it('alerts on context traversal, call volume, unfocused pulls, empty drills, and errors', () => {
    // Traversal alerts: focused sessions with repeated drill-downs.
    store = new GanttStore(':memory:')
    context('unfocused', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('unfocused', 'drilldown', { turn: 2, meta: { childCount: 1 } })
    context('unfocused', 'drilldown', { turn: 3, meta: { childCount: 1 } })
    context('two-turns', 'focus', { turn: 1 })
    context('two-turns', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('two-turns', 'drilldown', { turn: 2, meta: { childCount: 1 } })
    context('one-turn-warn', 'focus', { turn: 1 })
    context('one-turn-warn', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('one-turn-warn', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('three-high', 'focus', { turn: 1 })
    context('three-high', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('three-high', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('three-high', 'drilldown', { turn: 1, meta: { childCount: 1 } })
    context('five-high', 'focus', { turn: 1 })
    for (let turn = 1; turn <= 5; turn += 1) context('five-high', 'drilldown', { turn, meta: { childCount: 1 } })
    const report = store.healthReport({ now: NOW, days: 30 })
    const alerts = target => report.alerts.filter(alert => alert.sessionId === target && alert.code === 'context_traversal')
    expect(alerts('unfocused')).toEqual([])
    expect(alerts('two-turns')).toEqual([])
    expect(alerts('one-turn-warn')).toMatchObject([{ severity: 'warn', values: { count: 2, maxTurn: 2 } }])
    expect(alerts('three-high')).toMatchObject([{ severity: 'high' }])
    expect(alerts('five-high')).toMatchObject([{ severity: 'high' }])

    // Call-volume alerts vs the session mean.
    store = new GanttStore(':memory:')
    for (let index = 0; index < 5; index += 1) context('quiet5', 'focus', { turn: index })
    for (let index = 0; index < 8; index += 1) context('eight-warn', 'focus', { turn: index })
    for (let index = 0; index < 12; index += 1) context('twelve-high', 'focus', { turn: index })
    const volumeReport = store.healthReport({ now: NOW, days: 30 })
    const volumeAlerts = target => volumeReport.alerts.filter(alert => alert.sessionId === target && alert.code === 'context_calls')
    expect(volumeAlerts('quiet5')).toEqual([])
    expect(volumeAlerts('eight-warn')).toMatchObject([{ severity: 'warn' }])
    expect(volumeAlerts('twelve-high')).toMatchObject([{ severity: 'high' }])

    store = new GanttStore(':memory:')
    for (let index = 0; index < 6; index += 1) context('six-warn', 'focus', { turn: index })
    context('low', 'focus', { turn: 0 })
    const sixReport = store.healthReport({ now: NOW, days: 30 })
    expect(sixReport.alerts.find(alert => alert.sessionId === 'six-warn' && alert.code === 'context_calls')).toMatchObject({
      severity: 'warn',
    })

    store = new GanttStore(':memory:')
    context('six-benign', 'focus', { turn: 0 })
    for (let index = 0; index < 6; index += 1) context('six-other', 'focus', { turn: index })
    for (let index = 0; index < 10; index += 1) context('high-other', 'focus', { turn: index })
    const benignReport = store.healthReport({ now: NOW, days: 30 })
    expect(benignReport.alerts.some(alert => alert.sessionId === 'six-other' && alert.code === 'context_calls')).toBe(false)

    store = new GanttStore(':memory:')
    for (let index = 0; index < 8; index += 1) context('eight-high-by-mean', 'focus', { turn: index })
    context('tiny-a', 'focus', { turn: 0 })
    context('tiny-b', 'focus', { turn: 0 })
    const meanHighReport = store.healthReport({ now: NOW, days: 30 })
    expect(meanHighReport.alerts.find(alert => alert.sessionId === 'eight-high-by-mean' && alert.code === 'context_calls')).toMatchObject({
      severity: 'high',
    })

    // Unfocused overview pulls, empty drill-downs, and read errors.
    store = new GanttStore(':memory:')
    context('no-focus', 'overview', { turn: 1 })
    context('no-focus', 'overview', { turn: 2 })
    context('has-focus', 'focus', { turn: 1 })
    context('has-focus', 'overview', { turn: 1 })
    context('has-focus', 'overview', { turn: 2 })
    context('empty', 'drilldown', { turn: 1, meta: { childCount: 0 } })
    context('empty', 'drilldown', { turn: 2, meta: { childCount: 0 } })
    context('one-empty', 'drilldown', { turn: 1, meta: { childCount: 0 } })
    context('one-error', 'error', { turn: null })
    context('two-error', 'error', { turn: null })
    context('two-error', 'error', { turn: null })
    const qualityReport = store.healthReport({ now: NOW, days: 30 })
    expect(qualityReport.alerts.find(alert => alert.sessionId === 'no-focus' && alert.code === 'context_no_focus')).toMatchObject({ severity: 'warn' })
    expect(qualityReport.alerts.some(alert => alert.sessionId === 'has-focus' && alert.code === 'context_no_focus')).toBe(false)
    expect(qualityReport.alerts.find(alert => alert.sessionId === 'empty' && alert.code === 'context_empty')).toMatchObject({ severity: 'warn' })
    expect(qualityReport.alerts.some(alert => alert.sessionId === 'one-empty' && alert.code === 'context_empty')).toBe(false)
    expect(qualityReport.alerts.find(alert => alert.sessionId === 'one-error' && alert.code === 'context_error')).toMatchObject({ severity: 'warn' })
    expect(qualityReport.alerts.find(alert => alert.sessionId === 'two-error' && alert.code === 'context_error')).toMatchObject({ severity: 'high' })
  })

  it('sorts sessions and alerts deterministically and resolves same timestamps', () => {
    store = new GanttStore(':memory:')
    classify('s-b', 'child', { decisive: true, turn: 1, at: '2026-12-20T10:00:00.000Z' })
    classify('s-a', 'child', { decisive: true, turn: 1, at: '2026-12-20T10:00:00.000Z' })
    classify('s-late', 'child', { decisive: true, turn: 1, at: '2026-12-20T11:00:00.000Z' })
    context('no-a', 'overview', { turn: 1, at: '2026-12-20T09:00:00.000Z' })
    context('no-a', 'overview', { turn: 2, at: '2026-12-20T09:01:00.000Z' })
    context('no-b', 'overview', { turn: 1, at: '2026-12-20T09:02:00.000Z' })
    context('no-b', 'overview', { turn: 2, at: '2026-12-20T09:03:00.000Z' })
    add({ kind: 'classify', tool: 'gantt_create_task', sessionId: 's-late', turn: 2, result: 'child', at: '2026-12-20T11:00:00.000Z', meta: { purpose: 'write', decision: 'child', decisive: true, candidates: [], createdTaskId: 'wrong-1' } })
    add({ kind: 'correction', tool: 'gantt_update_task', sessionId: 's-late', turn: 3, taskId: 'wrong-1', at: '2026-12-20T11:01:00.000Z', result: 'moved', meta: {} })
    const report = store.healthReport({ now: NOW, days: 30 })
    expect(report.sessions.map(session => session.sessionId)).toEqual(['s-late', 's-a', 's-b', 'no-b', 'no-a'])
    expect(report.alerts.slice(0, 2).map(alert => alert.sessionId)).toEqual(['s-late', 'no-a'])
    expect(report.alerts.filter(alert => alert.code === 'context_no_focus').map(alert => alert.sessionId)).toEqual(['no-a', 'no-b'])
  })
})

describe('task tree health and malformed input', () => {
  it('measures depth, doneWhen coverage, and duplicate titles', () => {
    store = new GanttStore(':memory:')
    const root = store.create({ title: 'Root', kind: 'track' })
    let parent = root
    for (let depth = 2; depth <= 5; depth += 1) {
      parent = store.create({ title: depth === 5 ? 'Dup' : `Level ${depth}`, parentId: parent.id, doneWhen: depth === 5 ? 'Proof' : '' })
    }
    store.create({ title: 'dup', parentId: root.id })
    store.create({ title: 'Leaf', parentId: root.id, doneWhen: 'done' })
    const report = store.healthReport({ now: NOW, days: 30 })
    expect(report.tree).toMatchObject({
      total: 7,
      leaves: 3,
      leavesWithDoneWhen: 2,
      doneWhenCoverage: 2 / 3,
      maxDepth: 5,
      deepTasks: 1,
      duplicateTitleGroups: 1,
      duplicateTitleTasks: 2,
    })

    // A malformed tree still produces facts: cycles, missing parents, empty titles.
    const rows = [
      { id: 'a', parentId: null, title: '', kind: 'track', doneWhen: '' },
      { id: 'b', parentId: 'missing', title: 'Dup', kind: 'task', doneWhen: 'x' },
      { id: 'c', parentId: undefined, title: 'Dup', kind: 'task', doneWhen: '' },
      { id: 'd', parentId: 'e', title: 'Cycle', kind: 'task', doneWhen: '' },
      { id: 'e', parentId: 'd', title: 'Cycle two', kind: 'task', doneWhen: '' },
    ]
    const original = store.listRows.bind(store)
    store.listRows = () => rows
    const broken = store.healthReport({ now: NOW, days: 30 })
    store.listRows = original
    expect(broken.tree.total).toBe(5)
    expect(broken.tree.duplicateTitleGroups).toBe(1)
    expect(broken.tree.maxDepth).toBe(3)
  })

  it('tolerates damaged meta, unknown kinds, and empty tool names', () => {
    store = new GanttStore(':memory:')
    const insert = store.db.prepare(
      `INSERT INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    insert.run('m1', 'context', 'gantt_context', 'meta', null, '', 'focus', 'not json', '2026-12-20T10:00:00.000Z')
    insert.run('m2', 'context', 'gantt_context', 'meta', null, '', 'focus', 'null', '2026-12-20T10:01:00.000Z')
    insert.run('m3', 'context', 'gantt_context', 'meta', null, '', 'focus', '[]', '2026-12-20T10:02:00.000Z')
    insert.run('m4', 'context', 'gantt_context', 'meta', null, '', 'focus', '5', '2026-12-20T10:03:00.000Z')
    insert.run('m5', 'unknown-kind', 'gantt_context', 'meta', null, '', '', '{}', '2026-12-20T10:04:00.000Z')
    insert.run('m6', 'context', '', 'meta', null, '', 'overview', '{}', '2026-12-20T10:05:00.000Z')
    insert.run('old', 'context', 'gantt_context', 'meta-old', null, '', 'focus', '{}', '2026-01-01T00:00:00.000Z')
    const report = store.healthReport({ now: NOW, days: 30 })
    expect(report.sessions.map(session => session.sessionId)).toEqual(['meta'])
    expect(report.context.calls).toBe(5)
    expect(report.tools).toEqual({ gantt_context: 4 })
  })
})
