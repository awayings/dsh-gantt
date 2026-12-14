import { afterEach, describe, expect, it } from 'vitest'
import { ROUTES, bootPlugin, disposeAll, invoke } from '../helpers/host.js'
import { healthRoute } from '../../src/host/routes/health.js'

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
