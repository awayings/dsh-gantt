import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import {
  NS,
  buttonByText,
  click,
  deferred,
  flush,
  installFetch,
  jsonResponse,
  mount,
  q,
  qa,
  setupApp,
  text,
  unmountAll,
} from './harness.js'
import { alertText } from '../../src/client/pages/health.js'

afterEach(unmountAll)

const HEALTH = 'api/gantt/health'

/** A deterministic report with every section populated. */
function healthPayload(overrides = {}) {
  const sessionAlert = { code: 'landing_unresolved', severity: 'warn', values: { count: 1 }, sessionId: 'sess-12345678' }
  const second = {
    code: 'landing_second_pass',
    severity: 'warn',
    values: { rate: 0.7, base: 0.3 },
    sessionId: 'sess-abcdefgh',
  }
  return {
    ok: true,
    generatedAt: '2026-12-20T12:00:00.000Z',
    days: 30,
    since: '2026-11-20T12:00:00.000Z',
    tree: {
      total: 7,
      kinds: { task: 5, track: 2 },
      leaves: 3,
      leavesWithDoneWhen: 2,
      doneWhenCoverage: 2 / 3,
      maxDepth: 5,
      deepTasks: 1,
      duplicateTitleGroups: 1,
      duplicateTitleTasks: 2,
    },
    classification: {
      attempts: 8,
      unique: 1,
      multi: 5,
      reuse: 1,
      empty: 1,
      autoWrites: 1,
      autoCreated: 1,
      corrected: 0,
      candidateTotal: 6,
      candidates: { '0': 3, '1': 3, '2': 1, '3': 1 },
      decisions: { child: 1, sibling: 1, ambiguous: 1, line: 1, orphan: 1, reuse: 1, empty: 1 },
      resolved: 3,
      covered: 2,
      top1: 2,
      unresolved: 1,
      oldestUnresolvedAt: null,
      avgCandidates: 1.2,
      uniqueRate: 0.125,
      multiRate: 0.625,
      reuseRate: 0.125,
      emptyRate: 0.125,
      correctionRate: 0,
      resolvedRate: 0.6,
      candidateHitRate: 2 / 3,
      top1Rate: 2 / 3,
      observedAccuracy: 0.75,
      advice: { total: 4, unique: 1, multi: 1, reuse: 1, empty: 1 },
    },
    context: {
      calls: 9,
      focus: 3,
      overview: 1,
      drilldown: 2,
      suggest: 1,
      errors: 1,
      unchanged: 1,
      nonEmptyDrilldown: 1,
      emptyDrilldown: 1,
      turns: 5,
      traversalTurns: 2,
      focusOnlyTurns: 1,
      maxDrilldownsPerTurn: 2,
      turnBuckets: { '0': 3, '1': 2, '2': 0, '3': 0 },
      sessionsWithContext: 4,
      focusSessions: 2,
      traversalSessions: 1,
      focusOnlySessions: 1,
      avgCallsPerSession: 4.5,
      avgDrilldownPerSession: 1,
      traversalSessionRate: 0.5,
      focusOnlySessionRate: 0.5,
      drilldownFindRate: 0.5,
    },
    tools: { gantt_context: 9, gantt_suggest_landing: 3, gantt_create_task: 9 },
    sessions: [
      {
        sessionId: 'sess-12345678',
        sessionTitle: '',
        lastActivity: '2026-12-20T11:00:00.000Z',
        events: 5,
        tools: {},
        classification: { attempts: 2, unique: 1, multi: 1, avgCandidates: 2, resolved: 0, covered: 0, multiRate: 0.5, uniqueRate: 0.5 },
        context: { calls: 3, focus: 2, drilldown: 1, maxDrilldownsPerTurn: 1 },
        alerts: [sessionAlert],
      },
      {
        sessionId: 'sess-abcdefgh',
        sessionTitle: 'Fix the thing',
        lastActivity: '2026-12-20T10:00:00.000Z',
        events: 2,
        tools: {},
        classification: { attempts: 0, unique: 0, multi: 0, avgCandidates: 0, resolved: 0, covered: 0, multiRate: null, uniqueRate: null },
        context: { calls: 0, focus: 0, drilldown: 0, maxDrilldownsPerTurn: 0 },
        alerts: [],
      },
    ],
    alerts: [
      { code: 'landing_corrected', severity: 'high', values: { count: 2 }, sessionId: 'sess-12345678' },
      { ...second },
      { code: 'landing_candidates', severity: 'warn', values: { avg: 2.75 }, sessionId: 'sess-abcdefgh' },
      { ...sessionAlert },
      { code: 'context_traversal', severity: 'warn', values: { count: 3, maxTurn: 2 }, sessionId: 'sess-abcdefgh' },
      { code: 'context_calls', severity: 'warn', values: { count: 8, mean: 4.5 }, sessionId: 'sess-abcdefgh' },
      { code: 'context_no_focus', severity: 'warn', values: { count: 2 }, sessionId: 'sess-abcdefgh' },
      { code: 'context_empty', severity: 'warn', values: { count: 2 }, sessionId: 'sess-abcdefgh' },
      { code: 'context_error', severity: 'warn', values: { count: 1 }, sessionId: 'sess-abcdefgh' },
    ],
    ...overrides,
  }
}

/** Empty but valid report, for empty-state and null-rate branches. */
function emptyPayload() {
  return healthPayload({
    tree: {
      total: 0,
      kinds: {},
      leaves: 0,
      leavesWithDoneWhen: 0,
      doneWhenCoverage: null,
      maxDepth: 0,
      deepTasks: 0,
      duplicateTitleGroups: 0,
      duplicateTitleTasks: 0,
    },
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
      candidates: { '0': 0, '1': 0, '2': 0, '3': 0 },
      decisions: {},
      resolved: 0,
      covered: 0,
      top1: 0,
      unresolved: 0,
      oldestUnresolvedAt: null,
      avgCandidates: 0,
      uniqueRate: null,
      multiRate: null,
      reuseRate: null,
      emptyRate: null,
      correctionRate: null,
      resolvedRate: null,
      candidateHitRate: null,
      top1Rate: null,
      observedAccuracy: null,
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
      turns: 0,
      traversalTurns: 0,
      focusOnlyTurns: 0,
      maxDrilldownsPerTurn: 0,
      turnBuckets: { '0': 0, '1': 0, '2': 0, '3': 0 },
      sessionsWithContext: 0,
      focusSessions: 0,
      traversalSessions: 0,
      focusOnlySessions: 0,
      avgCallsPerSession: 0,
      avgDrilldownPerSession: 0,
      traversalSessionRate: null,
      focusOnlySessionRate: null,
      drilldownFindRate: null,
    },
    tools: {},
    sessions: [],
    alerts: [],
  })
}

/** Mount the registered health page against stubbed fetch routes. */
async function renderHealth(routes = {}, options = {}) {
  const fetchState = installFetch({
    [`${HEALTH}?days=30`]: () => jsonResponse(healthPayload()),
    [`${HEALTH}?days=7`]: () => jsonResponse(healthPayload({ days: 7 })),
    [`${HEALTH}?days=90`]: () => jsonResponse(healthPayload({ days: 90 })),
    ...routes,
  })
  const app = setupApp(options)
  const view = mount(createElement(app.healthPage().component))
  await flush()
  return { ...fetchState, app, view }
}

describe('health page registration and dictionaries', () => {
  it('registers the health sidebar icon and keyed main page', () => {
    const app = setupApp()
    const sidebar = app.healthSidebar()
    expect(sidebar.def).toMatchObject({ name: 'sidebar.panellist', id: 'health', order: 18 })
    expect(sidebar.def.label()).toBe('Health')
    expect(app.healthPage().def).toEqual({ name: 'main', key: 'health' })
    expect(app.registrations.size).toBe(9)
    const zh = setupApp({ locale: 'zh' })
    expect(zh.healthSidebar().def.label()).toBe('健康检查')
  })

  it('ships complete health dictionaries in both locales', () => {
    const app = setupApp()
    const { en, zh } = app.dicts[NS]
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const healthKeys = Object.keys(en).filter(key => key.startsWith('health.') || key === 'nav.health')
    expect(healthKeys.length).toBeGreaterThan(60)
    for (const key of healthKeys) {
      expect(typeof en[key], key).toBe('string')
      expect(en[key].length, key).toBeGreaterThan(0)
      expect(typeof zh[key], key).toBe('string')
      expect(zh[key].length, key).toBeGreaterThan(0)
    }
  })

  it('renders the health glyph with idle and active styling', () => {
    const app = setupApp()
    const component = app.healthSidebar().component
    const idle = mount(createElement(component))
    const svg = q(idle.container, 'svg')
    expect(svg.getAttribute('width')).toBe('18')
    expect(svg.getAttribute('stroke-width')).toBe('1.8')
    expect(svg.style.opacity).toBe('0.85')
    idle.rerender(createElement(component, { size: 24, active: true }))
    const active = q(idle.container, 'svg')
    expect(active.getAttribute('width')).toBe('24')
    expect(active.getAttribute('stroke-width')).toBe('2')
    expect(active.style.opacity).toBe('1')
  })
})

describe('health page rendering', () => {
  it('renders every monitor section from the report payload', async () => {
    const { view } = await renderHealth()
    expect(text(view.container, '.gantt-title')).toBe('Gantt health')
    expect(q(view.container, '[data-section="alerts"] .health-alert[data-code="landing_corrected"]')).not.toBeNull()
    expect(qa(view.container, '.health-alert')).toHaveLength(9)
    expect(text(view.container, '[data-code="landing_second_pass"] .health-alert-text')).toContain('70.0%')
    expect(q(view.container, '[data-section="classification"] .health-card[data-tone="high"]')).not.toBeNull()
    expect(text(view.container, '[data-section="classification"]')).toContain('62.5%')
    expect(text(view.container, '[data-section="classification"]')).toContain('75.0%')
    expect(text(view.container, '[data-section="context"]')).toContain('4.5')
    expect(qa(view.container, '[data-section="context"] .health-bar-row')).toHaveLength(4)
    expect(text(view.container, '[data-section="tree"]')).toContain('66.7%')
    const rows = qa(view.container, '[data-section="sessions"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].getAttribute('data-session')).toBe('sess-12345678')
    expect(rows[0].getAttribute('data-alerts')).toBe('1')
    expect(rows[1].getAttribute('data-alerts')).toBe('0')
    expect(text(rows[0], '.health-session-title')).toBe('sess-123')
    expect(text(rows[1], '.health-session-title')).toBe('Fix the thing')
    expect(qa(view.container, '.health-tool')).toHaveLength(3)
  })

  it('renders empty states and em-dash rates when there is no data', async () => {
    const { view } = await renderHealth({
      [`${HEALTH}?days=30`]: () => jsonResponse(emptyPayload()),
    })
    expect(text(view.container, '[data-section="alerts"] .health-empty')).toBe('No alerts in this window.')
    expect(text(view.container, '[data-section="context"] .health-empty')).toBe('No tool usage recorded yet.')
    expect(text(view.container, '[data-section="sessions"] .health-empty')).toBe('No session usage recorded in this window.')
    expect(text(view.container, '[data-section="classification"]')).toContain('—')
    expect(q(view.container, '[data-section="classification"] .health-card[data-tone="high"]')).toBeNull()
  })

  it('switches the report window and refreshes on demand', async () => {
    const { view, calls } = await renderHealth()
    click(buttonByText(view.container, '7d'))
    await flush()
    expect(calls.map(call => call.path)).toContain(`${HEALTH}?days=7`)
    expect(text(view.container, '.health-meta')).toContain('7 days')
    click(buttonByText(view.container, '90d'))
    await flush()
    expect(calls.map(call => call.path)).toContain(`${HEALTH}?days=90`)
    const before = calls.length
    click(buttonByText(view.container, 'Refresh'))
    await flush()
    expect(calls.length).toBe(before + 1)
  })

  it('shows a retry state on the first load failure and recovers', async () => {
    let attempts = 0
    const { view } = await renderHealth({
      [`${HEALTH}?days=30`]: () => {
        attempts += 1
        return attempts === 1
          ? jsonResponse({ ok: false, error: 'health failed' }, 500)
          : jsonResponse(healthPayload())
      },
    })
    expect(text(view.container, '.gantt-empty-title')).toBe('Could not load health data')
    expect(text(view.container, '.gantt-empty-body')).toBe('health failed')
    click(buttonByText(view.container, 'Retry'))
    await flush()
    expect(text(view.container, '.gantt-title')).toBe('Gantt health')
  })

  it('keeps the last report and shows a banner when a refresh fails', async () => {
    let attempts = 0
    const { view } = await renderHealth({
      [`${HEALTH}?days=30`]: () => {
        attempts += 1
        return attempts === 1
          ? jsonResponse(healthPayload())
          : jsonResponse({ ok: false, error: 'refresh failed' }, 503)
      },
    })
    click(buttonByText(view.container, 'Refresh'))
    await flush()
    expect(text(view.container, '.gantt-banner')).toContain('refresh failed')
    expect(text(view.container, '.gantt-title')).toBe('Gantt health')
  })

  it('ignores aborted and non-Error health fetches', async () => {
    const aborted = new Error('aborted')
    aborted.name = 'AbortError'
    const { view } = await renderHealth({
      [`${HEALTH}?days=30`]: () => {
        throw aborted
      },
    })
    expect(text(view.container, '.gantt-spinner')).toBe('')
    void view

    const thrown = await renderHealth({
      [`${HEALTH}?days=30`]: () => {
        throw 'plain failure'
      },
    })
    expect(text(thrown.view.container, '.gantt-empty-body')).toBe('plain failure')
  })

  it('discards a response that arrives after unmount', async () => {
    const deferredResponse = deferred()
    const fetchState = installFetch({
      [`${HEALTH}?days=30`]: () => deferredResponse.promise,
    })
    const app = setupApp()
    const view = mount(createElement(app.healthPage().component))
    expect(fetchState.stub).toHaveBeenCalledTimes(1)
    view.unmount()
    deferredResponse.resolve(jsonResponse(healthPayload()))
    await flush()
  })

  it('fills every alert template value with safe fallbacks', () => {
    const t = key => key
    expect(alertText({ code: 'landing_second_pass', values: {} }, t)).toBe('health.alert.landing_second_pass')
    expect(alertText({ code: 'context_traversal', values: { count: 2 } }, t)).toBe('health.alert.context_traversal')
    expect(alertText({ code: 'context_calls', values: null }, t)).toBe('health.alert.context_calls')
  })
})
