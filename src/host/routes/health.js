// Health monitor route: the usage report behind the health page. Reads the
// append-only usage_events ledger and the task tree; enriches conversation ids
// with titles through the same best-effort session resolver as the trajectory.

import { GanttError } from '../errors.js'
import { json } from './http.js'

/** @typedef {import('./http.js').RouteSpec} RouteSpec */

/**
 * Parse the optional `days` query parameter: 30 by default, 1–365 inclusive.
 * @param {string | null} raw
 * @returns {number}
 */
function requestedDays(raw) {
  if (raw === null || raw.trim() === '') return 30
  const value = Number(raw.trim())
  if (!Number.isInteger(value) || value < 1 || value > 365) {
    throw new GanttError('days must be an integer between 1 and 365')
  }
  return value
}

/** @type {RouteSpec} */
export const healthRoute = {
  method: 'GET',
  path: '/api/gantt/health',
  description: 'Read plugin usage health: landing classifier outcomes, context loading efficiency, task data quality, per-session metrics, and risk alerts. Query: days? (1-365, default 30).',
  fetch: async (request, { store, titles }) => {
    const params = new URL(request.url, 'http://localhost').searchParams
    const days = requestedDays(params.get('days'))
    const report = store.healthReport({ days })
    const sessionIds = /** @type {string[]} */ (report.sessions.map(
      /** @param {{ sessionId: string }} session */ session => session.sessionId,
    ))
    const resolved = await titles.resolve(sessionIds)
    /** @param {{ sessionId: string }} item */
    const withTitle = item => ({ ...item, sessionTitle: resolved.get(item.sessionId) ?? '' })
    return json({
      ok: true,
      ...report,
      sessions: report.sessions.map(withTitle),
      alerts: report.alerts.map(withTitle),
    })
  },
}
