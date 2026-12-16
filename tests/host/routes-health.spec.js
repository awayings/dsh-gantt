import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROUTES, bootPlugin, disposeAll, invoke } from '../helpers/host.js'
import { healthRoute, timelineRoute } from '../../src/host/routes/health.js'
import { GanttStore } from '../../src/host/store.js'
import { todayIso } from '../../src/host/clock.js'

let boot

afterEach(() => {
  if (boot) disposeAll(boot.disposers)
  boot = undefined
})

/** A session exec with a durable turn log. */
function execFor(sessionId) {
  return {
    agent: {
      session: {
        id: sessionId,
        snapshotEvents: () => [{ type: 'turn/start', data: { turn: 1 } }],
      },
    },
  }
}

describe('GET /api/gantt/health', () => {
  it('returns an empty window and validates the days parameter', async () => {
    boot = bootPlugin()
    const fallback = await invoke(boot.routes, ROUTES.health)
    expect(fallback.status).toBe(200)
    expect(fallback.headers.get('cache-control')).toBe('no-store')
    expect(fallback.payload).toMatchObject({
      ok: true,
      days: 30,
      sessions: [],
      alerts: [],
      tree: { total: 0 },
    })
    const blank = await invoke(boot.routes, `${ROUTES.health}?days=`)
    expect(blank.payload.days).toBe(30)
    const week = await invoke(boot.routes, `${ROUTES.health}?days=7`)
    expect(week.payload.days).toBe(7)
    for (const raw of ['0', '366', 'abc', '1.5', '-1']) {
      const result = await invoke(boot.routes, `${ROUTES.health}?days=${raw}`)
      expect(result.status).toBe(400)
      expect(result.payload).toEqual({ ok: false, error: 'days must be an integer between 1 and 365' })
    }
  })

  it('enriches sessions and alerts with best-effort titles', async () => {
    const tools = []
    boot = bootPlugin({
      services: {
        tools: {
          register(definition) {
            tools.push(definition)
            return () => {}
          },
        },
        sessionQuery: {
          async readTitleSnapshots(ids) {
            return ids.map(id => (id === 'sess-title'
              ? { sessionId: id, status: 'fulfilled', value: { title: { title: 'My Session' } } }
              : { sessionId: id, status: 'rejected' }))
          },
        },
      },
    })
    const context = tools.find(definition => definition.name === 'gantt_context')
    await context.execute({}, execFor('sess-title'))
    await context.execute({}, execFor('sess-noid'))
    const result = await invoke(boot.routes, ROUTES.health)
    expect(result.status).toBe(200)
    expect(result.payload.sessions.map(session => [session.sessionId, session.sessionTitle])).toEqual([
      ['sess-noid', ''],
      ['sess-title', 'My Session'],
    ])
    expect(result.payload.context.calls).toBe(2)
    expect(result.payload.tools.gantt_context).toBe(2)
    expect(result.payload.alerts).toBeInstanceOf(Array)
  })

  it('falls back to an empty title when a resolver omits a session', async () => {
    const response = await healthRoute.fetch(new Request('http://localhost/api/gantt/health'), /** @type {any} */ ({
      store: {
        healthReport: () => ({
          generatedAt: '2026-12-20T12:00:00.000Z',
          days: 30,
          since: '2026-11-20T12:00:00.000Z',
          sessions: [{ sessionId: 'missing-title', alerts: [] }],
          alerts: [{ code: 'context_error', severity: 'warn', values: { count: 1 }, sessionId: 'missing-title' }],
        }),
      },
      titles: { resolve: async () => new Map() },
    }))
    const payload = await response.json()
    expect(payload.sessions[0].sessionTitle).toBe('')
    expect(payload.alerts[0].sessionTitle).toBe('')
  })
})

describe('GET /api/gantt/health/timeline', () => {
  it('serves an empty window from a fresh store and validates the days parameter', async () => {
    const store = new GanttStore(':memory:')
    try {
      const fallback = await timelineRoute.fetch(new Request('http://localhost/api/gantt/health/timeline'), /** @type {any} */ ({
        store,
        titles: { resolve: async () => new Map() },
      }))
      expect(fallback.status).toBe(200)
      const payload = await fallback.json()
      expect(payload.ok).toBe(true)
      expect(payload.days).toBe(90)
      expect(payload.series.days).toHaveLength(90)
      expect(payload.changes).toEqual([])
      for (const key of [
        'sessions', 'attempts', 'uniqueRate', 'multiRate', 'resolves', 'corrections', 'calls', 'focus', 'drilldown',
        'errors', 'recallFallbackRate', 'completionEvidenceRate', 'missedFollowups',
        'contextCharsP50', 'contextCharsP95', 'focusCharsP50', 'focusCharsP95', 'drilldownCharsP50', 'drilldownCharsP95',
        'treeTotal', 'doneWhenCoverage', 'cacheHit.go-cheap', 'cacheHit.go-pro', 'cacheHit.fast',
      ]) {
        expect(payload.series.metrics[key]).toHaveLength(90)
      }
      for (const key of [
        'uniqueRate', 'multiRate', 'recallFallbackRate', 'completionEvidenceRate',
        'contextCharsP50', 'contextCharsP95', 'focusCharsP50', 'focusCharsP95', 'drilldownCharsP50', 'drilldownCharsP95',
        'treeTotal', 'doneWhenCoverage', 'cacheHit.go-cheap', 'cacheHit.go-pro', 'cacheHit.fast',
      ]) {
        expect(payload.series.metrics[key].every(value => value === null)).toBe(true)
      }
      expect(payload.series.metrics.missedFollowups.every(value => value === 0)).toBe(true)
      const blank = await timelineRoute.fetch(new Request('http://localhost/api/gantt/health/timeline?days='), /** @type {any} */ ({ store, titles: { resolve: async () => new Map() } }))
      expect((await blank.json()).days).toBe(90)
      const week = await timelineRoute.fetch(new Request('http://localhost/api/gantt/health/timeline?days=7'), /** @type {any} */ ({ store, titles: { resolve: async () => new Map() } }))
      expect((await week.json()).series.days).toHaveLength(7)
      // The route group's error mapper turns this GanttError into the documented
      // 400; a direct fetch surfaces it instead.
      for (const raw of ['0', '366', 'abc', '2.5']) {
        await expect(timelineRoute.fetch(new Request(`http://localhost/api/gantt/health/timeline?days=${raw}`), /** @type {any} */ ({ store, titles: { resolve: async () => new Map() } }))).rejects.toThrow('days must be an integer between 1 and 365')
      }
    } finally {
      store.close()
    }
  })

  it('passes scanned model usage and recall rollups into the timeline read model', async () => {
    const store = new GanttStore(':memory:')
    try {
      const day = todayIso()
      const daily = vi.fn(async () => ({
        [day]: { fast: { input: 25, read: 75, write: 0 } },
      }))
      const recall = vi.fn(async () => ({
        [day]: { ganttSessions: 2, fallbackSessions: 1 },
      }))
      const response = await timelineRoute.fetch(new Request('http://localhost/api/gantt/health/timeline?days=1'), /** @type {any} */ ({
        store,
        titles: { resolve: async () => new Map() },
        modelUsage: { daily, recall, start: () => () => {} },
      }))
      const payload = await response.json()
      expect(daily).toHaveBeenCalledTimes(1)
      expect(recall).toHaveBeenCalledTimes(1)
      expect(payload.series.metrics['cacheHit.fast']).toHaveLength(1)
      expect(payload.series.metrics['cacheHit.fast'][0]).toBeGreaterThan(0)
      expect(payload.series.metrics['cacheHit.fast'][0]).toBeLessThanOrEqual(1)
      expect(payload.series.metrics.recallFallbackRate).toEqual([0.5])

      // An older scanner without recall() still serves the route with a null series.
      const legacy = await timelineRoute.fetch(new Request('http://localhost/api/gantt/health/timeline?days=1'), /** @type {any} */ ({
        store,
        titles: { resolve: async () => new Map() },
        modelUsage: { daily, start: () => () => {} },
      }))
      const legacyPayload = await legacy.json()
      expect(daily).toHaveBeenCalledTimes(2)
      expect(legacyPayload.series.metrics.recallFallbackRate).toEqual([null])
    } finally {
      store.close()
    }
  })

  it('enriches task-completion markers with best-effort session titles', async () => {
    const generatedAt = '2026-12-20T12:00:00.000Z'
    const response = await timelineRoute.fetch(new Request('http://localhost/api/gantt/health/timeline'), /** @type {any} */ ({
      store: {
        healthTimeline: () => ({
          generatedAt,
          days: 90,
          since: '2026-09-21T12:00:00.000Z',
          series: { days: ['2026-12-20'], metrics: {} },
          changes: [
            { id: 'one', kind: 'task_done', at: '2026-12-20T10:00:00.000Z', sessionId: 'sess-titled', subject: 'Done thing' },
            { id: 'zero', kind: 'task_done', at: '2026-12-20T09:00:00.000Z', sessionId: 'sess-missing', subject: 'Other thing' },
            { id: 'two', kind: 'version', at: '2026-12-19T10:00:00.000Z', ref: '2.0.0', subject: '2.0.0' },
          ],
        }),
      },
      titles: {
        // The resolver omits the second session entirely, so the route falls
        // back to the empty title for it.
        resolve: async () => new Map([['sess-titled', 'Fix the thing']]),
      },
    }))
    const payload = await response.json()
    expect(payload.changes[0]).toMatchObject({ sessionTitle: 'Fix the thing', subject: 'Done thing' })
    // A resolver that returns nothing for a session falls back to the empty title.
    expect(payload.changes[1]).toMatchObject({ sessionTitle: '', subject: 'Other thing' })
    expect(payload.changes[2]).toMatchObject({ sessionTitle: '', ref: '2.0.0' })
    expect(payload.generatedAt).toBe(generatedAt)
  })

  it('is registered beside the health report route', () => {
    boot = bootPlugin()
    expect(boot.routes.keys()).toContain(ROUTES.timeline)
  })

  it('answers the documented 400 through the route group error mapper', async () => {
    boot = bootPlugin()
    const result = await invoke(boot.routes, `${ROUTES.timeline}?days=nope`)
    expect(result.status).toBe(400)
    expect(result.payload).toEqual({ ok: false, error: 'days must be an integer between 1 and 365' })
  })
})
