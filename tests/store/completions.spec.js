import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { completionWindow, searchCompletions } from '../../src/host/store/completions.js'
import { expectGanttError, snapshotEnv } from '../helpers/gantt.js'

let store
let restoreEnv

beforeEach(() => {
  restoreEnv = snapshotEnv('DSH_GANTT_TZ', 'TZ')
  process.env.TZ = 'UTC'
  delete process.env.DSH_GANTT_TZ
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
  restoreEnv()
})

/** Seed one track → node → task chain for completion lookups. */
function seedChain() {
  const track = store.create({ title: '元能力', kind: 'track', ref: 'track:3' })
  const node = store.create({ title: 'DSH 插件', parentId: track.id })
  const task = store.create({
    title: '指标时序页',
    description: '补充健康监控与变更台账',
    doneWhen: '页面出数',
    parentId: node.id,
  })
  return { track, node, task }
}

/** Record a completion event at an exact UTC instant. */
function completeAt(taskId, at, detail = 'shipped', sessionId = 'session-a', turn = 1) {
  const event = store.recordEvent({ taskId, action: 'complete', sessionId, turn, detail })
  store.db.prepare('UPDATE task_events SET created_at = ? WHERE id = ?').run(at, event.id)
  return event
}

describe('completionWindow', () => {
  it('maps inclusive Asia/Shanghai task days to a half-open UTC window', () => {
    expect(completionWindow({ completedSince: '2026-12-14', completedUntil: '2026-12-15' })).toEqual({
      since: '2026-12-14',
      until: '2026-12-15',
      timeZone: 'Asia/Shanghai',
      sinceIso: '2026-12-13T16:00:00.000Z',
      untilIso: '2026-12-15T16:00:00.000Z',
    })
  })

  it('supports open-ended bounds, trimming, and explicit or fallback zones', () => {
    expect(completionWindow({ completedSince: ' 2026-12-15 ', completedUntil: '' })).toMatchObject({
      since: '2026-12-15',
      until: null,
      sinceIso: '2026-12-14T16:00:00.000Z',
      untilIso: null,
    })
    expect(completionWindow({ completedUntil: '2026-12-15' })).toMatchObject({
      since: null,
      until: '2026-12-15',
      sinceIso: null,
      untilIso: '2026-12-15T16:00:00.000Z',
    })
    process.env.DSH_GANTT_TZ = 'UTC'
    expect(completionWindow({ completedSince: '2026-12-15', completedUntil: '2026-12-15' })).toMatchObject({
      timeZone: 'UTC',
      sinceIso: '2026-12-15T00:00:00.000Z',
      untilIso: '2026-12-16T00:00:00.000Z',
    })
    process.env.DSH_GANTT_TZ = 'Not/AZone'
    expect(completionWindow({ completedSince: '2026-12-15', completedUntil: '2026-12-15' }).timeZone).toBe('Asia/Shanghai')
  })

  it('follows a non-UTC host TZ override without shifting the task-day window', () => {
    process.env.TZ = 'America/Los_Angeles'
    expect(completionWindow({ completedSince: '2026-12-15', completedUntil: '2026-12-15' }).sinceIso)
      .toBe('2026-12-14T16:00:00.000Z')
    process.env.DSH_GANTT_TZ = 'America/New_York'
    expect(completionWindow({ completedSince: '2026-12-15', completedUntil: '2026-12-15' })).toMatchObject({
      timeZone: 'America/New_York',
      sinceIso: '2026-12-15T05:00:00.000Z',
      untilIso: '2026-12-16T05:00:00.000Z',
    })
  })

  it('accepts a 366-day leap-year span and rejects 367 days or inverted bounds', () => {
    expect(completionWindow({ completedSince: '2024-01-01', completedUntil: '2024-12-31' }).until).toBe('2024-12-31')
    expectGanttError(
      () => completionWindow({ completedSince: '2024-01-01', completedUntil: '2025-01-01' }),
      'completion window must span at most 366 days',
    )
    expectGanttError(
      () => completionWindow({ completedSince: '2026-12-15', completedUntil: '2026-12-14' }),
      'completedSince must not be after completedUntil',
    )
  })

  it('rejects missing, malformed, impossible, and non-string dates', () => {
    expectGanttError(() => completionWindow({}), 'completedSince or completedUntil is required')
    expectGanttError(() => completionWindow({ completedSince: '   ' }), 'completedSince or completedUntil is required')
    for (const value of ['2026-1-1', 'nope', 20261215]) {
      expectGanttError(() => completionWindow({ completedSince: value }), 'completedSince must be a YYYY-MM-DD date')
    }
    for (const value of ['2026-13-01', '2026-02-30']) {
      expectGanttError(() => completionWindow({ completedSince: value }), 'completedSince is not a valid calendar date')
    }
    expectGanttError(() => completionWindow({ completedUntil: '2026-02-29' }), 'completedUntil is not a valid calendar date')
  })
})

describe('GanttStore.searchCompletions', () => {
  it('includes exact local-midnight boundaries and excludes the neighboring instants', () => {
    const { task } = seedChain()
    completeAt(task.id, '2026-12-13T15:59:59.999Z', 'before')
    completeAt(task.id, '2026-12-13T16:00:00.000Z', 'first-inside')
    completeAt(task.id, '2026-12-14T15:59:59.999Z', 'last-inside')
    completeAt(task.id, '2026-12-14T16:00:00.000Z', 'after')

    const result = store.searchCompletions({ completedSince: '2026-12-14', completedUntil: '2026-12-14' })
    expect(result.total).toBe(1)
    expect(result.tasks[0]).toEqual({
      id: task.id,
      number: '1.1.1',
      ref: '',
      title: '指标时序页',
      status: 'todo',
      completedAt: '2026-12-14T15:59:59.999Z',
      sessionId: 'session-a',
      turn: 1,
      detail: 'last-inside',
      completions: 2,
      chain: [{ number: '1', title: '元能力' }, { number: '1.1', title: 'DSH 插件' }],
      trackId: expect.any(String),
      trackName: '元能力',
    })
  })

  it('deduplicates per task, keeps the latest completion, and sorts newest first', () => {
    const { node, task } = seedChain()
    const second = store.create({ title: '另一个任务', parentId: node.id })
    completeAt(task.id, '2026-12-14T02:00:00.000Z', 'first pass', 'session-old', 2)
    completeAt(second.id, '2026-12-14T03:00:00.000Z', 'second task', 'session-b', 1)
    completeAt(task.id, '2026-12-14T04:00:00.000Z', 'second pass', 'session-new', 5)
    completeAt(second.id, '2026-12-14T04:00:00.000Z', 'second task latest', 'session-b', 2)
    store.recordEvent({ taskId: task.id, action: 'update', sessionId: 'session-new', turn: 6, detail: 'not a completion' })

    const result = store.searchCompletions({ completedSince: '2026-12-14', completedUntil: '2026-12-14' })
    const expected = [
      { id: task.id, detail: 'second pass', completions: 2, sessionId: 'session-new', turn: 5 },
      { id: second.id, detail: 'second task latest', completions: 2, sessionId: 'session-b', turn: 2 },
    ].sort((left, right) => left.id.localeCompare(right.id))
    expect(result.tasks.map(row => ({
      id: row.id,
      detail: row.detail,
      completions: row.completions,
      sessionId: row.sessionId,
      turn: row.turn,
    }))).toEqual(expected)
    expect(store.searchCompletions({ completedSince: '2026-12-14', completedUntil: '2026-12-14', limit: 1 })).toMatchObject({
      total: 2,
      tasks: [{ id: expected[0].id }],
    })
  })

  it('intersects keyword and window before applying limit, and filters by current status', () => {
    const { node, task } = seedChain()
    const other = store.create({ title: '指标时序文档', description: 'docs', parentId: node.id })
    const reopened = store.create({ title: '指标时序回归', status: 'done', parentId: node.id })
    completeAt(task.id, '2026-12-14T02:00:00.000Z', 'page live')
    completeAt(other.id, '2026-12-14T03:00:00.000Z', 'doc live')
    completeAt(reopened.id, '2026-12-14T04:00:00.000Z', 'regression live')
    store.update(reopened.id, { status: 'in_progress' })

    const both = store.searchCompletions({
      q: '指标时序页',
      completedSince: '2026-12-14',
      completedUntil: '2026-12-14',
      limit: 1,
    })
    expect(both.total).toBe(1)
    expect(both.tasks.map(row => row.id)).toEqual([task.id])

    const reopenedOnly = store.searchCompletions({
      q: '指标时序',
      completedSince: '2026-12-14',
      completedUntil: '2026-12-14',
      status: 'in_progress',
    })
    expect(reopenedOnly.total).toBe(1)
    expect(reopenedOnly.tasks[0].id).toBe(reopened.id)
    expect(store.searchCompletions({
      q: '指标时序',
      completedSince: '2026-12-14',
      completedUntil: '2026-12-14',
      status: 'done',
    }).total).toBe(0)

    const caseInsensitive = store.searchCompletions({ q: 'DOCS', completedSince: '2026-12-14', completedUntil: '2026-12-14' })
    expect(caseInsensitive.tasks.map(row => row.id)).toEqual([other.id])
  })

  it('supports one-sided completion windows in both directions', () => {
    const { task } = seedChain()
    completeAt(task.id, '2026-12-20T00:00:00.000Z', 'late work')
    expect(store.searchCompletions({ completedSince: '2026-12-14' }).tasks.map(row => row.id)).toEqual([task.id])
    expect(store.searchCompletions({ completedUntil: '2026-12-14' }).total).toBe(0)
  })

  it('treats SQL wildcard and injection-shaped keywords as literal substrings', () => {
    const { task } = seedChain()
    completeAt(task.id, '2026-12-14T02:00:00.000Z', 'page live')
    for (const q of ['%', '_', "' OR 1=1 --", 'x'.repeat(200)]) {
      expect(store.searchCompletions({ q, completedSince: '2026-12-14', completedUntil: '2026-12-14' }).total).toBe(0)
    }
    expectGanttError(
      () => store.searchCompletions({ q: 'x'.repeat(201), completedSince: '2026-12-14', completedUntil: '2026-12-14' }),
      'q must be at most 200 characters',
    )
  })

  it('validates status and limit, and handles root tasks, ghost parents, and missing tree rows', () => {
    const { task } = seedChain()
    const root = store.create({ title: '独立任务', status: 'done' })
    completeAt(task.id, '2026-12-14T02:00:00.000Z', 'page live')
    completeAt(root.id, '2026-12-14T03:00:00.000Z', 'root live')

    const rootHit = store.searchCompletions({ completedSince: '2026-12-14', completedUntil: '2026-12-14', status: 'done' })
    expect(rootHit.tasks).toHaveLength(1)
    expect(rootHit.tasks[0]).toMatchObject({ id: root.id, chain: [], trackName: '独立任务', trackId: root.id })

    const orphanStore = /** @type {any} */ ({ db: store.db, tree: () => [] })
    expect(searchCompletions(orphanStore, { completedSince: '2026-12-14', completedUntil: '2026-12-14' }).total).toBe(0)

    expectGanttError(
      () => store.searchCompletions({ completedSince: '2026-12-14', status: 'archived' }),
      'status must be one of todo, in_progress, waiting, blocked, done, cancelled',
    )
    expectGanttError(
      () => store.searchCompletions({ completedSince: '2026-12-14', limit: 0 }),
      'limit must be an integer from 1 to 100',
    )
  })

  it('falls back to the task itself when an ancestor is missing from the tree', () => {
    const { task } = seedChain()
    completeAt(task.id, '2026-12-14T02:00:00.000Z', 'page live')
    const ghostStore = /** @type {any} */ ({
      db: store.db,
      tree: () => [{
        id: 'ghost-root',
        parentId: null,
        title: 'Ghost',
        number: '9',
        children: [{ id: task.id, parentId: 'missing-parent', title: task.title, number: '9.1', children: [] }],
      }],
    })
    const result = searchCompletions(ghostStore, { completedSince: '2026-12-14', completedUntil: '2026-12-14' })
    expect(result.tasks).toHaveLength(1)
    expect(result.tasks[0]).toMatchObject({ id: task.id, chain: [], trackId: task.id, trackName: task.title })
  })
})
