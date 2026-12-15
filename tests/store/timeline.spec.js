import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordBuildProvenance } from '../../src/host/store/changes.js'
import { hasCompletionEvidence, healthTimeline, percentileOf } from '../../src/host/store/timeline.js'
import { GanttStore } from '../../src/host/store.js'
import { makeTempDir, removeTempDir } from '../helpers/gantt.js'

// The day bucketing is the task-day zone; pin it so the fixtures below land
// on the days they name regardless of the host's own zone.
const savedZone = process.env.DSH_GANTT_TZ

let dir
let store

afterEach(() => {
  if (savedZone === undefined) delete process.env.DSH_GANTT_TZ
  else process.env.DSH_GANTT_TZ = savedZone
  store?.close()
  store = undefined
  if (dir) removeTempDir(dir)
  dir = undefined
})

/** The fixed "now" every read below resolves against. */
const NOW = new Date('2026-12-15T12:00:00.000Z')

/** A fresh UTC-day store. */
function freshStore() {
  process.env.DSH_GANTT_TZ = 'UTC'
  dir = makeTempDir('dsh-gantt-timeline-')
  store = new GanttStore(path.join(dir, 'tasks.db'))
  return store
}

/** Record one usage event with a fixed time. */
function usage(active, at, entry) {
  return active.recordUsage({ ...entry, at, sessionId: entry.sessionId ?? 'sess-1', turn: 1 })
}

describe('health timeline series', () => {
  it('buckets usage events per task day with the health report semantics', () => {
    const active = freshStore()
    // Day 12-14: one decisive write landing, one focus read.
    usage(active, '2026-12-14T09:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_create_task',
      result: 'child',
      meta: { purpose: 'write', decision: 'child', decisive: true },
    })
    usage(active, '2026-12-14T09:30:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus',
    })
    // Day 12-15: a refused landing, its second-pass write, a correction, and a
    // read-only advice answer that must not count as an attempt.
    usage(active, '2026-12-15T04:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_create_task',
      result: 'ambiguous',
      meta: { purpose: 'write', decision: 'ambiguous', decisive: false },
    })
    usage(active, '2026-12-15T04:10:00.000Z', {
      kind: 'resolve',
      tool: 'gantt_create_task',
      result: 'resolved',
      meta: { purpose: 'create', attachId: 't-1', targetId: null },
    })
    usage(active, '2026-12-15T05:00:00.000Z', {
      kind: 'correction', tool: 'gantt_update_task', result: 'moved', taskId: 't-9',
    })
    usage(active, '2026-12-15T06:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_suggest_landing',
      result: 'line',
      meta: { purpose: 'suggest', decision: 'line', decisive: false },
    })
    usage(active, '2026-12-15T07:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'drilldown',
    })
    usage(active, '2026-12-15T08:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'error',
    })
    // A second conversation active on 12-15.
    usage(active, '2026-12-15T09:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'overview', sessionId: 'sess-2',
    })

    const report = healthTimeline(active, { days: 3, now: NOW })
    expect(report.series.days).toEqual(['2026-12-13', '2026-12-14', '2026-12-15'])
    expect(report.days).toBe(3)
    const { metrics } = report.series
    expect(metrics.attempts).toEqual([0, 1, 1])
    expect(metrics.unique).toBeUndefined()
    expect(metrics.uniqueRate).toEqual([null, 1, 0])
    expect(metrics.multiRate).toEqual([null, 0, 1])
    expect(metrics.resolves).toEqual([0, 0, 1])
    expect(metrics.corrections).toEqual([0, 0, 1])
    expect(metrics.sessions).toEqual([0, 1, 2])
    expect(metrics.calls).toEqual([0, 1, 3])
    expect(metrics.focus).toEqual([0, 1, 0])
    expect(metrics.drilldown).toEqual([0, 0, 1])
    expect(metrics.errors).toEqual([0, 0, 1])
    expect(metrics.treeTotal).toEqual([null, null, null])
    expect(metrics.doneWhenCoverage).toEqual([null, null, null])
    expect(metrics['cacheHit.go-cheap']).toEqual([null, null, null])
    expect(metrics['cacheHit.go-pro']).toEqual([null, null, null])
    expect(metrics['cacheHit.fast']).toEqual([null, null, null])
    expect(report.since).toBe('2026-12-12T12:00:00.000Z')
    expect(report.changes).toEqual([])
  })

  it('derives weighted per-model cache hit rates from scanned session usage', () => {
    const active = freshStore()
    const report = healthTimeline(active, {
      days: 3,
      now: NOW,
      modelUsage: {
        '2026-12-14': {
          'go-cheap': { input: 200, read: 600, write: 200 },
          'go-pro': { input: 0, read: 0, write: 0 },
        },
        '2026-12-15': {
          'go-cheap': { input: 100, read: 300, write: 0 },
          fast: { input: 0, read: 90, write: 10 },
        },
      },
    })
    const { metrics } = report.series
    expect(metrics['cacheHit.go-cheap']).toEqual([null, 0.6, 0.75])
    // A zero-prompt day has no denominator and breaks the line.
    expect(metrics['cacheHit.go-pro']).toEqual([null, null, null])
    expect(metrics['cacheHit.fast']).toEqual([null, null, 0.9])
  })

  it('keeps near-duplicates and empty-tree answers outside both rates', () => {
    const active = freshStore()
    usage(active, '2026-12-15T04:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_create_task',
      result: 'reuse',
      meta: { purpose: 'write', decision: 'reuse', decisive: false },
    })
    usage(active, '2026-12-15T05:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_create_task',
      result: 'empty',
      meta: { purpose: 'write', decision: 'empty', decisive: false },
    })
    const { metrics } = healthTimeline(active, { days: 1, now: NOW }).series
    expect(metrics.attempts).toEqual([2])
    expect(metrics.uniqueRate).toEqual([0])
    expect(metrics.multiRate).toEqual([0])
  })

  it('drops events outside the window and unparseable rows defensively', () => {
    const active = freshStore()
    usage(active, '2026-11-01T00:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_create_task',
      result: 'child',
      meta: { purpose: 'write', decision: 'child', decisive: true },
    })
    const report = healthTimeline(active, { days: 30, now: NOW })
    expect(report.series.metrics.attempts.every(value => value === 0)).toBe(true)
    const damaged = active.db.prepare(
      `INSERT INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
       VALUES ('broken', 'context', 'gantt_context', 's', 1, '', 'focus', '{}', 'not-a-date')`,
    )
    expect(damaged.run().changes).toBe(1)
    const retry = healthTimeline(active, { days: 30, now: NOW })
    expect(retry.series.metrics.calls.every(value => value === 0)).toBe(true)
  })

  it('drops the leading partial day the UTC window can open on', () => {
    const active = freshStore()
    // The window opens at 2026-11-15T12:00Z; an event that evening belongs to
    // 2026-11-15, one day before the 30-day axis starts at 2026-11-16.
    usage(active, '2026-11-15T20:00:00.000Z', {
      kind: 'classify',
      tool: 'gantt_create_task',
      result: 'child',
      meta: { purpose: 'write', decision: 'child', decisive: true },
    })
    const report = healthTimeline(active, { days: 30, now: NOW })
    expect(report.series.metrics.attempts.every(value => value === 0)).toBe(true)
    expect(report.series.metrics.sessions.every(value => value === 0)).toBe(true)
  })

  it('ignores unknown event kinds and blank sessions', () => {
    const active = freshStore()
    active.recordUsage({ kind: 'bogus', tool: '', sessionId: '', turn: 1, result: '', meta: {}, at: '2026-12-15T04:00:00.000Z' })
    const report = healthTimeline(active, { days: 1, now: NOW })
    expect(report.series.metrics.sessions).toEqual([0])
    expect(report.series.metrics.calls).toEqual([0])
    expect(report.series.metrics.attempts).toEqual([0])
  })

  it('breaks marker ordering ties by id', () => {
    const active = freshStore()
    recordBuildProvenance(active, {
      version: '2.0.0',
      commits: [
        { hash: 'b'.repeat(40), at: '2026-12-14T09:00:00.000Z', subject: 'second by id' },
        { hash: 'a'.repeat(40), at: '2026-12-14T09:00:00.000Z', subject: 'first by id' },
      ],
      now: new Date('2026-12-14T09:00:00.000Z'),
    })
    const report = healthTimeline(active, { days: 3, now: NOW })
    expect(report.changes.map(change => change.subject)).toEqual(['2.0.0', 'first by id', 'second by id'])
  })

  it('reads the tree-quality series from the daily snapshots', () => {
    const active = freshStore()
    active.create({ title: 'Root', doneWhen: 'exists' })
    const first = active.recordTreeSnapshot({ now: new Date('2026-12-14T10:00:00.000Z') })
    expect(first.day).toBe('2026-12-14')
    active.create({ title: 'Second' })
    active.recordTreeSnapshot({ now: new Date('2026-12-15T10:00:00.000Z') })
    const { metrics } = healthTimeline(active, { days: 3, now: NOW }).series
    expect(metrics.treeTotal).toEqual([null, 1, 2])
    expect(metrics.doneWhenCoverage).toEqual([null, 1, 0.5])
  })

  it('returns an empty but complete timeline for a fresh database', () => {
    const active = freshStore()
    const report = healthTimeline(active, { now: NOW })
    expect(report.days).toBe(90)
    expect(report.series.days).toHaveLength(90)
    expect(report.series.days[0]).toBe('2026-09-17')
    expect(report.series.days.at(-1)).toBe('2026-12-15')
    for (const values of Object.values(report.series.metrics)) {
      expect(values.every(value => value === null || value === 0)).toBe(true)
    }
    expect(report.changes).toEqual([])
  })

  it('defaults the window to 90 days and accepts an explicit one', () => {
    const active = freshStore()
    expect(healthTimeline(active, { now: NOW }).days).toBe(90)
    expect(healthTimeline(active, { days: /** @type {any} */ ('x'), now: NOW }).days).toBe(90)
    expect(healthTimeline(active, { days: 5, now: NOW }).series.days).toHaveLength(5)
  })
})

describe('health timeline change markers', () => {
  it('lists versions, commits with task links, and task completions', () => {
    const active = freshStore()
    const root = active.create({ title: 'Plugin line' })
    const child = active.create({ title: 'Health timeline', parentId: root.id, doneWhen: 'shipped' })
    // The child's tree number is "1.1" (first root, first child).
    recordBuildProvenance(active, {
      version: '2.0.0',
      commits: [
        { hash: 'a'.repeat(40), at: '2026-12-14T10:00:00.000Z', subject: 'feat(health): timeline (1.1)' },
        { hash: 'b'.repeat(40), at: '2026-12-15T09:00:00.000Z', subject: 'chore: unnumbered' },
        { hash: 'c'.repeat(40), at: '2026-11-01T09:00:00.000Z', subject: 'old: outside the window' },
      ],
      now: new Date('2026-12-15T10:00:00.000Z'),
    })
    // Insert the completion with a fixed timestamp (recordEvent always stamps
    // the real clock, which would make the ordering below time-dependent).
    active.db.prepare(
      `INSERT INTO task_events (id, task_id, session_id, turn, action, detail, created_at)
       VALUES ('event-done', ?, 'sess-done', 2, 'complete', 'timeline landed', '2026-12-15T11:00:00.000Z')`,
    ).run(child.id)
    const report = healthTimeline(active, { days: 3, now: NOW })
    const kinds = report.changes.map(change => change.kind)
    expect(kinds).toEqual(['task_done', 'version', 'commit', 'commit'])
    const [done, version, plain, numbered] = report.changes
    expect(done).toMatchObject({
      kind: 'task_done',
      day: '2026-12-15',
      subject: 'Health timeline',
      taskNumber: '1.1',
      taskTitle: 'Health timeline',
      sessionId: 'sess-done',
      detail: 'timeline landed',
    })
    expect(done.taskId).toBe(child.id)
    expect(version).toMatchObject({ kind: 'version', day: '2026-12-15', ref: '2.0.0' })
    expect(plain).toMatchObject({ kind: 'commit', day: '2026-12-15', taskNumber: null })
    expect(plain.taskId).toBeUndefined()
    expect(numbered).toMatchObject({
      kind: 'commit',
      day: '2026-12-14',
      subject: 'feat(health): timeline (1.1)',
      taskNumber: '1.1',
      taskTitle: 'Health timeline',
    })
    expect(numbered.taskId).toBe(child.id)
    // Outside-window commit excluded; ledger rows stay in the database.
    expect(report.changes.some(change => change.ref === 'c'.repeat(40))).toBe(false)
  })

  it('drops completion markers whose task was deleted', () => {
    const active = freshStore()
    const task = active.create({ title: 'Going away' })
    active.recordEvent({ taskId: task.id, action: 'complete', sessionId: 'sess-x', detail: '' })
    active.delete(task.id)
    const report = healthTimeline(active, { days: 3, now: NOW })
    expect(report.changes).toEqual([])
  })

  it('skips change rows whose marker time cannot be parsed', () => {
    const active = freshStore()
    active.db.prepare(
      `INSERT INTO change_events (id, kind, ref, subject, at, meta, created_at)
       VALUES ('bad', 'version', 'x', '', 'not-a-date', '{}', 'not-a-date')`,
    ).run()
    const report = healthTimeline(active, { days: 3, now: NOW })
    expect(report.changes).toEqual([])
  })

  it('ignores damaged meta and tree columns without breaking', () => {
    const active = freshStore()
    active.db.prepare(
      `INSERT INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
       VALUES ('m1', 'classify', 'gantt_create_task', 's', 1, '', 'child', 'not-json', '2026-12-15T04:00:00.000Z')`,
    ).run()
    active.db.prepare(
      `INSERT INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
       VALUES ('m2', 'classify', 'gantt_create_task', 's', 1, '', 'child', '[1,2]', '2026-12-15T05:00:00.000Z')`,
    ).run()
    active.db.prepare(
      `INSERT INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
       VALUES ('m3', 'classify', 'gantt_create_task', 's', 1, '', 'child', '"text"', '2026-12-15T06:00:00.000Z')`,
    ).run()
    // A non-object meta reads as {}, so the row counts as a non-decisive write.
    const first = healthTimeline(active, { days: 1, now: NOW })
    expect(first.series.metrics.attempts).toEqual([3])
    expect(first.series.metrics.multiRate).toEqual([1])
    // A damaged snapshot column reads as {} and yields null series values.
    active.db.prepare("INSERT INTO metric_snapshots (day, at, tree) VALUES ('2026-12-15', 'x', 'not-json')").run()
    const second = healthTimeline(active, { days: 1, now: NOW })
    expect(second.series.metrics.treeTotal).toEqual([null])
    expect(second.series.metrics.doneWhenCoverage).toEqual([null])
    // A damaged change meta reads as {} and keeps the row without a task link.
    active.db.prepare(
      `INSERT INTO change_events (id, kind, ref, subject, at, meta, created_at)
       VALUES ('ok', 'commit', 'h', 'subject', '2026-12-15T07:00:00.000Z', 'not-json', '2026-12-15T07:00:00.000Z')`,
    ).run()
    const third = healthTimeline(active, { days: 1, now: NOW })
    expect(third.changes).toHaveLength(1)
    expect(third.changes[0].taskNumber).toBeNull()
  })

  it('drops completion rows whose timestamp cannot be parsed', () => {
    const active = freshStore()
    const task = active.create({ title: 'Broken marker' })
    active.db.prepare(
      `INSERT INTO task_events (id, task_id, session_id, turn, action, detail, created_at)
       VALUES ('bad-complete', ?, 's', 1, 'complete', '', 'not-a-date')`,
    ).run(task.id)
    const report = healthTimeline(active, { days: 3, now: NOW })
    expect(report.changes).toEqual([])
  })
})

/** Insert one raw completion event with an explicit timestamp. */
let eventSeq = 0
function completeEvent(active, taskId, at, options = {}) {
  eventSeq += 1
  active.db.prepare(
    `INSERT INTO task_events (id, task_id, session_id, turn, action, detail, created_at)
     VALUES (?, ?, ?, ?, 'complete', ?, ?)`,
  ).run(
    options.id ?? `ev-${eventSeq}`,
    taskId,
    options.sessionId ?? 'sess-1',
    options.turn === undefined ? 1 : options.turn,
    options.detail ?? 'done',
    at,
  )
}

describe('health timeline memory-replacement metrics', () => {
  it('computes linear-interpolated percentiles over odd, even, single, and empty samples', () => {
    expect(percentileOf([], 0.5)).toBeNull()
    expect(percentileOf([42], 0.5)).toBe(42)
    expect(percentileOf([10, 20, 30], 0.5)).toBe(20)
    expect(percentileOf([10, 20, 30, 40], 0.5)).toBe(25)
    expect(percentileOf([10, 20, 30, 40], 0.95)).toBeCloseTo(38.5)
    expect(percentileOf([10, 20], 0)).toBe(10)
    expect(percentileOf([10, 20], 1)).toBe(20)
  })

  it('folds non-cached context payload sizes into overall, focus, and drilldown percentiles', () => {
    const active = freshStore()
    usage(active, '2026-12-14T08:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: 'focus', chars: 100 },
    })
    usage(active, '2026-12-14T09:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: 'focus', chars: 300 },
    })
    usage(active, '2026-12-14T10:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'drilldown', meta: { mode: 'drilldown', chars: 50 },
    })
    // Cached re-reads and malformed or negative chars are ignored.
    usage(active, '2026-12-14T11:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: 'focus', chars: 9999, cached: true },
    })
    usage(active, '2026-12-14T11:10:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: 'focus', chars: -1 },
    })
    usage(active, '2026-12-14T11:20:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: 'focus', chars: 'big' },
    })
    usage(active, '2026-12-14T11:30:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: 'focus', chars: null },
    })
    // mode falls back to result when meta.mode is absent; gantt_search never
    // lands in the focus/drilldown buckets, only in the overall bucket.
    usage(active, '2026-12-14T12:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { chars: 200 },
    })
    usage(active, '2026-12-14T12:10:00.000Z', {
      kind: 'context', tool: 'gantt_search', result: 'search', meta: { chars: 40 },
    })
    usage(active, '2026-12-14T12:20:00.000Z', {
      kind: 'context', tool: 'gantt_search', result: 'drilldown', meta: {},
    })
    usage(active, '2026-12-14T12:30:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'overview', meta: { chars: 60 },
    })
    usage(active, '2026-12-14T12:40:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'error', meta: { chars: 30 },
    })
    // 12-15 has no context reads at all → percentiles stay null.
    const { metrics } = healthTimeline(active, { days: 3, now: NOW }).series
    // context = [100, 300, 50, 200, 40, 60, 30], sorted [30, 40, 50, 60, 100, 200, 300]
    expect(metrics.contextCharsP50).toEqual([null, 60, null])
    expect(metrics.contextCharsP95[0]).toBeNull()
    expect(metrics.contextCharsP95[1]).toBeCloseTo(270)
    expect(metrics.contextCharsP95[2]).toBeNull()
    // focus = [100, 300, 200] → P50 200, P95 290; drilldown = [50].
    expect(metrics.focusCharsP50).toEqual([null, 200, null])
    expect(metrics.focusCharsP95[1]).toBeCloseTo(290)
    expect(metrics.drilldownCharsP50).toEqual([null, 50, null])
    expect(metrics.drilldownCharsP95).toEqual([null, 50, null])
  })

  it('falls back from meta.mode to result while keeping search out of focus/drilldown', () => {
    const active = freshStore()
    usage(active, '2026-12-15T01:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'drilldown', meta: { chars: 70 },
    })
    usage(active, '2026-12-15T02:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'focus', meta: { mode: '', chars: 80 },
    })
    usage(active, '2026-12-15T03:00:00.000Z', {
      kind: 'context', tool: 'gantt_search', result: 'drilldown', meta: { chars: 40 },
    })
    usage(active, '2026-12-15T04:00:00.000Z', {
      kind: 'context', tool: 'gantt_context', result: 'overview', meta: { chars: 60 },
    })
    const { metrics } = healthTimeline(active, { days: 1, now: NOW }).series
    expect(metrics.drilldownCharsP50).toEqual([70])
    expect(metrics.focusCharsP50).toEqual([80])
    expect(metrics.contextCharsP50).toEqual([65])
  })

  it('folds recall fallback rates per day with null when a day has no Gantt reads', () => {
    const active = freshStore()
    const report = healthTimeline(active, {
      days: 3,
      now: NOW,
      recallUsage: {
        '2026-12-14': { ganttSessions: 4, fallbackSessions: 1 },
        '2026-12-15': { ganttSessions: 0, fallbackSessions: 0 },
      },
    })
    expect(report.series.metrics.recallFallbackRate).toEqual([null, 0.25, null])
    // Without a recall rollup the series is all null.
    expect(healthTimeline(active, { days: 3, now: NOW }).series.metrics.recallFallbackRate).toEqual([null, null, null])
  })

  it('requires session, turn, and non-mechanical detail for completion evidence', () => {
    expect(hasCompletionEvidence({ sessionId: 's', turn: 1, detail: 'done' })).toBe(true)
    expect(hasCompletionEvidence({ sessionId: 'agent:mac', turn: null, detail: 'done' })).toBe(true)
    expect(hasCompletionEvidence({ sessionId: 's', turn: null, detail: 'done' })).toBe(false)
    expect(hasCompletionEvidence({ sessionId: '', turn: 1, detail: 'done' })).toBe(false)
    expect(hasCompletionEvidence({ sessionId: 's', turn: 1, detail: '   ' })).toBe(false)
    expect(hasCompletionEvidence(/** @type {any} */ ({ sessionId: 's', turn: 1, detail: 42 }))).toBe(false)
    expect(hasCompletionEvidence({ sessionId: 's', turn: 1, detail: '状态 已完成，进度 100%' })).toBe(false)
    expect(hasCompletionEvidence({ sessionId: 's', turn: 0, detail: '状态 已完成，进度 100%。有证据' })).toBe(true)
  })

  it('dedupes completions per task and day, keeping the latest event of that day', () => {
    const active = freshStore()
    const task = active.create({ title: 'Evidence task' })
    // First completion is mechanical text; the later one carries evidence.
    completeEvent(active, task.id, '2026-12-14T09:00:00.000Z', { detail: '状态 已完成，进度 100%' })
    completeEvent(active, task.id, '2026-12-14T10:00:00.000Z', { detail: 'shipped with tests' })
    // Same day, a different task with incomplete evidence.
    const bare = active.create({ title: 'Bare task' })
    completeEvent(active, bare.id, '2026-12-14T11:00:00.000Z', { sessionId: '', detail: 'done' })
    // Next day: external agent identity with no turn still counts.
    const external = active.create({ title: 'External task' })
    completeEvent(active, external.id, '2026-12-15T09:00:00.000Z', { sessionId: 'agent:mac', turn: null, detail: 'external done' })
    const report = healthTimeline(active, { days: 3, now: NOW })
    expect(report.series.metrics.completionEvidenceRate).toEqual([null, 0.5, 1])
    // Completion markers still list each raw event (dedup is metric-only).
    expect(report.changes.filter(change => change.kind === 'task_done')).toHaveLength(4)
  })

  it('counts missed follow-ups after the 24h grace window and respects child/sibling creation', () => {
    const active = freshStore()
    const setCreatedAt = (taskId, at) => {
      active.db.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run(at, taskId)
    }

    // 1) Follow-up keyword, only an unparseable child → still missed.
    const missed = active.create({ title: 'Missed' })
    completeEvent(active, missed.id, '2026-12-14T09:00:00.000Z', { detail: '完成，后续待办两项' })
    const badChild = active.create({ title: 'Bad timestamp child', parentId: missed.id })
    setCreatedAt(badChild.id, 'not-a-date')

    // 2) Child created inside the 24h window → not missed.
    const withChild = active.create({ title: 'With child' })
    completeEvent(active, withChild.id, '2026-12-14T09:00:00.000Z', { detail: '完成后还有下一步' })
    const child = active.create({ title: 'Follow-up child', parentId: withChild.id })
    setCreatedAt(child.id, '2026-12-14T12:00:00.000Z')

    // 3) Sibling created inside the 24h window → not missed.
    const siblingParent = active.create({ title: 'Sibling parent' })
    const withSibling = active.create({ title: 'With sibling', parentId: siblingParent.id })
    completeEvent(active, withSibling.id, '2026-12-14T09:00:00.000Z', { detail: 'TODO next' })
    const sibling = active.create({ title: 'Follow-up sibling', parentId: siblingParent.id })
    setCreatedAt(sibling.id, '2026-12-14T10:00:00.000Z')

    // 4) No follow-up keyword → not missed.
    const clean = active.create({ title: 'Clean' })
    completeEvent(active, clean.id, '2026-12-14T09:00:00.000Z', { detail: 'shipped' })

    // 5) Child created exactly at t+24h does not count; one millisecond later misses.
    const boundaryOk = active.create({ title: 'Boundary ok' })
    completeEvent(active, boundaryOk.id, '2026-12-14T09:00:00.000Z', { detail: '遗留问题' })
    const boundaryChild = active.create({ title: 'Boundary child', parentId: boundaryOk.id })
    setCreatedAt(boundaryChild.id, '2026-12-15T09:00:00.000Z')
    const boundaryLate = active.create({ title: 'Boundary late' })
    completeEvent(active, boundaryLate.id, '2026-12-14T09:00:00.000Z', { detail: '遗留问题' })
    const lateChild = active.create({ title: 'Late child', parentId: boundaryLate.id })
    setCreatedAt(lateChild.id, '2026-12-15T09:00:00.001Z')

    // 6) Child created before the completion does not count.
    const beforeChild = active.create({ title: 'Before child' })
    completeEvent(active, beforeChild.id, '2026-12-14T09:00:00.000Z', { detail: '待办' })
    const earlier = active.create({ title: 'Earlier child', parentId: beforeChild.id })
    setCreatedAt(earlier.id, '2026-12-14T08:00:00.000Z')

    // 7) New task under another parent is neither child nor sibling.
    const otherCaseParent = active.create({ title: 'Other case parent' })
    const otherParent = active.create({ title: 'Other parent child', parentId: otherCaseParent.id })
    completeEvent(active, otherParent.id, '2026-12-14T09:00:00.000Z', { detail: '待办' })
    const unrelatedParent = active.create({ title: 'Unrelated parent' })
    const unrelated = active.create({ title: 'Unrelated', parentId: unrelatedParent.id })
    setCreatedAt(unrelated.id, '2026-12-14T10:00:00.000Z')

    // 8) Root task with a follow-up keyword and no child → missed.
    const rootMissed = active.create({ title: 'Root missed' })
    completeEvent(active, rootMissed.id, '2026-12-14T09:00:00.000Z', { detail: '尚未处理' })

    // 9) Completed within the last 24h → grace window still open.
    const grace = active.create({ title: 'Grace' })
    completeEvent(active, grace.id, '2026-12-15T09:00:00.000Z', { detail: '待办事项' })

    const { metrics } = healthTimeline(active, { days: 3, now: NOW }).series
    // Missed on 12-14: missed, boundaryLate, beforeChild, otherParent, rootMissed.
    expect(metrics.missedFollowups).toEqual([0, 5, 0])
  })

  it('ignores completion events from a partial day outside the requested axis', () => {
    const active = freshStore()
    const task = active.create({ title: 'Yesterday' })
    completeEvent(active, task.id, '2026-12-14T20:00:00.000Z', { detail: 'done' })
    const report = healthTimeline(active, { days: 1, now: NOW })
    expect(report.series.days).toEqual(['2026-12-15'])
    expect(report.series.metrics.completionEvidenceRate).toEqual([null])
    expect(report.series.metrics.missedFollowups).toEqual([0])
  })

  it('leaves task links unresolved for commit markers quoting an unknown point number', () => {
    const active = freshStore()
    recordBuildProvenance(active, {
      version: '2.1.0',
      commits: [{ hash: 'd'.repeat(40), at: '2026-12-15T09:00:00.000Z', subject: 'feat: removed task (9.9.9)' }],
      now: new Date('2026-12-15T09:00:00.000Z'),
    })
    const report = healthTimeline(active, { days: 3, now: NOW })
    const commit = report.changes.find(change => change.kind === 'commit')
    expect(commit).toMatchObject({ taskNumber: '9.9.9', subject: 'feat: removed task (9.9.9)' })
    expect(commit.taskId).toBeUndefined()
  })

  it('defaults the clock to the real current time', () => {
    const active = freshStore()
    const report = healthTimeline(active)
    expect(report.days).toBe(90)
    expect(report.series.metrics.missedFollowups.every(value => value === 0)).toBe(true)
  })
})
