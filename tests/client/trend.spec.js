import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import {
  NS,
  buttonByText,
  click,
  flush,
  installFetch,
  jsonResponse,
  mount,
  mouseEvent,
  q,
  qa,
  setupApp,
  text,
  unmountAll,
} from './harness.js'
import { metricText, meanOf, sparkSegments, valueSegments, yDomain } from '../../src/client/pages/trend.js'

afterEach(unmountAll)

const TIMELINE = 'api/gantt/health/timeline'

/** A deterministic ten-day timeline with every marker kind present. */
function timelinePayload(overrides = {}) {
  const days = Array.from({ length: 10 }, (_, index) => `2026-12-${String(index + 6).padStart(2, '0')}`)
  const metrics = {
    sessions: [1, 1, 2, 0, 1, 3, 2, 1, 2, 2],
    attempts: [2, 1, 3, 0, 2, 4, 3, 1, 2, 2],
    uniqueRate: [0.5, 1, 0.33, null, 0.5, 0.75, 0.67, 1, 0.5, 1],
    multiRate: [0.5, 0, 0.67, null, 0.5, 0.25, 0.33, 0, 0.5, 0],
    resolves: [1, 0, 1, 0, 0, 2, 1, 0, 1, 0],
    corrections: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    calls: [4, 2, 6, 0, 3, 8, 5, 2, 4, 3],
    focus: [2, 1, 3, 0, 1, 4, 2, 1, 2, 1],
    drilldown: [1, 0, 2, 0, 1, 3, 2, 0, 1, 1],
    errors: [0, 0, 1, 0, 0, 1, 0, 0, 0, 0],
    treeTotal: [null, null, 40, 41, 41, 42, 42, 43, 43, 44],
    doneWhenCoverage: [null, null, 0.5, 0.5, 0.52, 0.52, 0.55, 0.55, 0.6, 0.6],
  }
  const changes = [
    {
      id: 'change-1',
      kind: 'task_done',
      at: '2026-12-15T11:00:00.000Z',
      day: '2026-12-15',
      ref: 'task-1',
      subject: 'Health timeline',
      taskNumber: '3.1.3.1.56',
      taskId: 'task-1',
      taskTitle: 'Health timeline',
      sessionId: 'sess-12345678',
      sessionTitle: 'Fix the thing',
      detail: 'landed',
    },
    {
      id: 'change-2',
      kind: 'version',
      at: '2026-12-14T10:00:00.000Z',
      day: '2026-12-14',
      ref: '2.0.0',
      subject: '2.0.0',
    },
    {
      id: 'change-3',
      kind: 'commit',
      at: '2026-12-14T09:00:00.000Z',
      day: '2026-12-14',
      ref: 'a'.repeat(40),
      subject: 'feat(health): timeline (3.1.3.1.56)',
      taskNumber: '3.1.3.1.56',
      taskId: 'task-1',
      taskTitle: 'Health timeline',
    },
    {
      id: 'change-4',
      kind: 'commit',
      at: '2026-12-13T09:00:00.000Z',
      day: '2026-12-13',
      ref: 'b'.repeat(40),
      subject: 'chore: renumbered (9.9.9)',
      taskNumber: '9.9.9',
    },
  ]
  return {
    ok: true,
    generatedAt: '2026-12-15T12:00:00.000Z',
    days: 10,
    since: '2026-12-05T12:00:00.000Z',
    series: { days, metrics },
    changes,
    ...overrides,
  }
}

/** Mount the registered trend page against stubbed fetch routes. */
async function renderTrend(routes = {}) {
  const fetchState = installFetch({
    [`${TIMELINE}?days=90`]: () => jsonResponse(timelinePayload()),
    [`${TIMELINE}?days=30`]: () => jsonResponse(timelinePayload({ days: 30 })),
    [`${TIMELINE}?days=180`]: () => jsonResponse(timelinePayload({ days: 180 })),
    ...routes,
  })
  const app = setupApp()
  const view = mount(createElement(app.trendPage().component))
  await flush()
  return { ...fetchState, app, view }
}

describe('trend page registration and dictionaries', () => {
  it('registers the trend sidebar icon and keyed main page', () => {
    const app = setupApp()
    const sidebar = app.trendSidebar()
    expect(sidebar.def).toMatchObject({ name: 'sidebar.panellist', id: 'trend', order: 17 })
    expect(sidebar.def.label()).toBe('Trends')
    expect(app.trendPage().def).toEqual({ name: 'main', key: 'trend' })
    const zh = setupApp({ locale: 'zh' })
    expect(zh.trendSidebar().def.label()).toBe('指标时序')
  })

  it('ships complete trend dictionaries in both locales', () => {
    const app = setupApp()
    const { en, zh } = app.dicts[NS]
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const trendKeys = Object.keys(en).filter(key => key.startsWith('trend.') || key === 'nav.trend')
    expect(trendKeys.length).toBeGreaterThan(40)
    for (const key of trendKeys) {
      expect(typeof en[key], key).toBe('string')
      expect(en[key].length, key).toBeGreaterThan(0)
      expect(typeof zh[key], key).toBe('string')
      expect(zh[key].length, key).toBeGreaterThan(0)
    }
  })

  it('renders the trend glyph with idle and active styling', () => {
    const app = setupApp()
    const component = app.trendSidebar().component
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

describe('trend chart helpers', () => {
  it('formats counts and percentages with an em dash for gaps', () => {
    expect(metricText(0.5678, 'percent')).toBe('56.8%')
    expect(metricText(12.34, 'count')).toBe('12.3')
    expect(metricText(null, 'count')).toBe('—')
  })

  it('splits a series into defined segments, breaking at gaps', () => {
    expect(valueSegments([1, 2, null, null, 3])).toEqual([[[0, 1], [1, 2]], [[4, 3]]])
    expect(valueSegments([null, null])).toEqual([])
    expect(valueSegments([1])).toEqual([[[0, 1]]])
  })

  it('pins percentages to the full 0..1 domain and counts to their max', () => {
    expect(yDomain([0.3, 0.6, null], 'percent')).toEqual({ min: 0, max: 1 })
    expect(yDomain([2, 8, null], 'count')).toEqual({ min: 0, max: 9.2 })
    expect(yDomain([], 'count')).toEqual({ min: 0, max: 1 })
  })

  it('means non-null slices and reports empty slices as null', () => {
    expect(meanOf([1, 2, 3, null, 4], 0, 5)).toBe(2.5)
    expect(meanOf([null, null], 0, 2)).toBeNull()
    expect(meanOf([1, 2], 5, 9)).toBeNull()
  })

  it('draws sparkline polylines scaled to the mini viewport', () => {
    const segments = sparkSegments([1, 2, null, 4])
    expect(segments).toEqual(['1.0,18.8 40.3,13.5', '119.0,3.0'])
    expect(sparkSegments([])).toEqual([])
    expect(sparkSegments([5])).toEqual(['1.0,3.0'])
  })
})

describe('trend page rendering', () => {
  it('renders the metric cards, the chart with markers, and the ledger', async () => {
    const { view } = await renderTrend()
    expect(text(view.container, '.gantt-title')).toBe('Metric timeline')
    const cards = qa(view.container, '[data-section="metrics"] .health-card')
    expect(cards).toHaveLength(12)
    // The attempts card is selected by default; its headline is the window total.
    const selected = q(view.container, '[data-section="metrics"] .health-card[data-selected="true"]')
    expect(selected.getAttribute('data-metric')).toBe('attempts')
    expect(text(selected, '.health-card-value')).toBe('20')
    expect(text(selected, '.health-card-hint')).toBe('window total')
    // Card sparklines exist for series with data.
    // Series with gaps break into extra polyline segments.
    expect(qa(view.container, '.trend-card-spark polyline').length).toBeGreaterThanOrEqual(12)
    // The chart plots the selected metric with day labels and four markers.
    const chart = q(view.container, '.trend-chart')
    expect(qa(chart, 'polyline.trend-line')).toHaveLength(1)
    expect(qa(chart, '.trend-axis-text').length).toBeGreaterThan(10)
    expect(qa(chart, '.trend-marker-dot')).toHaveLength(4)
    expect(qa(chart, '.trend-marker-dot[data-kind="version"]')).toHaveLength(1)
    expect(qa(chart, '.trend-marker-dot[data-kind="task_done"]')).toHaveLength(1)
    // The ledger lists every change with kinds, session titles, and deltas.
    const rows = qa(view.container, '[data-section="changes"] .trend-change')
    expect(rows).toHaveLength(4)
    expect(rows[0].getAttribute('data-kind')).toBe('task_done')
    expect(text(rows[0], '.trend-change-subject')).toBe('Health timeline')
    expect(text(rows[0], '.trend-change-task')).toContain('3.1.3.1.56')
    expect(text(rows[0], '.trend-change-session')).toBe('Fix the thing')
    expect(text(rows[0], '.trend-change-delta')).toContain('7d before 2.1 → after 2')
    expect(rows[1].getAttribute('data-kind')).toBe('version')
    expect(text(rows[3], '.trend-change-task')).toContain('Unlinked task number 9.9.9')
  })

  it('switches the plotted metric from a card click', async () => {
    const { view } = await renderTrend()
    click(q(view.container, '.health-card[data-metric="doneWhenCoverage"]'))
    await flush()
    expect(text(view.container, '[data-section="chart"] .health-section-title')).toBe('doneWhen coverage')
    const chart = q(view.container, '.trend-chart')
    // Percent metric: five gridlines 0%..100% with clean labels.
    expect(qa(chart, '.trend-axis-text')[4].textContent).toBe('100%')
    // Tree snapshots start mid-window, so the line breaks at the gap.
    expect(qa(chart, 'polyline.trend-line')).toHaveLength(1)
  })

  it('selects a marker from the chart and highlights the ledger row', async () => {
    const { view } = await renderTrend()
    // jsdom SVG elements expose no .click(); dispatch a mouse event instead.
    const hits = qa(view.container, '.trend-marker-hit')
    expect(hits).toHaveLength(4)
    mouseEvent(hits[1], 'click')
    await flush()
    const selectedRow = q(view.container, '.trend-change[data-selected="true"]')
    expect(selectedRow.getAttribute('data-kind')).toBe('version')
    expect(q(view.container, '.trend-marker-dot[data-selected="true"]')).not.toBeNull()
    // Clicking again clears the selection.
    mouseEvent(hits[1], 'click')
    await flush()
    expect(q(view.container, '.trend-change[data-selected="true"]')).toBeNull()
  })

  it('toggles the same selection from a ledger row click', async () => {
    const { view } = await renderTrend()
    const row = qa(view.container, '.trend-change')[2]
    click(row)
    await flush()
    expect(q(view.container, '.trend-change[data-selected="true"]').getAttribute('data-kind')).toBe('commit')
    click(row)
    await flush()
    expect(q(view.container, '.trend-change[data-selected="true"]')).toBeNull()
  })

  it('switches the window and refreshes on demand', async () => {
    const { view, calls } = await renderTrend()
    click(buttonByText(view.container, '30d'))
    await flush()
    expect(calls.map(call => call.path)).toContain(`${TIMELINE}?days=30`)
    expect(text(view.container, '.health-meta')).toContain('30 days')
    click(buttonByText(view.container, '180d'))
    await flush()
    expect(calls.map(call => call.path)).toContain(`${TIMELINE}?days=180`)
    const before = calls.length
    click(buttonByText(view.container, 'Refresh'))
    await flush()
    expect(calls.length).toBe(before + 1)
  })

  it('renders empty states when the window has no data', async () => {
    const empty = timelinePayload({
      days: 10,
      changes: [],
      series: {
        days: ['2026-12-06', '2026-12-15'],
        metrics: {
          sessions: [0, 0],
          attempts: [0, 0],
          uniqueRate: [null, null],
          multiRate: [null, null],
          resolves: [0, 0],
          corrections: [0, 0],
          calls: [0, 0],
          focus: [0, 0],
          drilldown: [0, 0],
          errors: [0, 0],
          treeTotal: [null, null],
          doneWhenCoverage: [null, null],
        },
      },
    })
    const { view } = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(empty) })
    expect(text(view.container, '[data-section="changes"] .health-empty')).toBe('No version, commit, or task completion recorded in this window.')
    const cards = qa(view.container, '[data-section="metrics"] .health-card')
    // Count metrics read zero (a real day with no events); only rates and
    // missing snapshots show the em dash.
    expect(text(cards[0], '.health-card-value')).toBe('0')
    expect(text(cards[2], '.health-card-value')).toBe('—')
    expect(text(cards[10], '.health-card-value')).toBe('—')
    expect(q(cards[10], '.trend-card-spark')).toBeNull()
    // The selected attempts series is defined (all zero), so one flat line.
    expect(qa(q(view.container, '.trend-chart'), 'polyline.trend-line')).toHaveLength(1)
    expect(qa(view.container, '.trend-marker-dot')).toHaveLength(0)
  })

  it('shows a retry state on the first load failure and recovers', async () => {
    let attempts = 0
    const { view } = await renderTrend({
      [`${TIMELINE}?days=90`]: () => {
        attempts += 1
        return attempts === 1
          ? jsonResponse({ ok: false, error: 'timeline failed' }, 500)
          : jsonResponse(timelinePayload())
      },
    })
    expect(text(view.container, '.gantt-empty-title')).toBe('Could not load the metric timeline')
    expect(text(view.container, '.gantt-empty-body')).toBe('timeline failed')
    click(buttonByText(view.container, 'Retry'))
    await flush()
    expect(text(view.container, '.gantt-title')).toBe('Metric timeline')
  })

  it('marks every delta tone and reads fallback labels', async () => {
    const metrics = timelinePayload().series.metrics
    // Four days of attempts: a rising marker, a flat one, and a leading-edge
    // one with no "before" data.
    const days = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']
    const series = { days, metrics: { ...metrics, attempts: [2, 4, 3, 3] } }
    const changes = [
      {
        id: 'c-up',
        kind: 'commit',
        at: '2026-12-13T09:00:00.000Z',
        day: '2026-12-13',
        ref: 'u'.repeat(40),
        subject: 'up',
        taskNumber: null,
        sessionId: 'sess-plain',
        sessionTitle: '',
      },
      {
        id: 'c-flat',
        kind: 'commit',
        at: '2026-12-15T09:00:00.000Z',
        day: '2026-12-15',
        ref: 'f'.repeat(40),
        subject: 'flat',
        taskNumber: null,
      },
      {
        id: 'c-nodata',
        kind: 'commit',
        at: '2026-12-12T09:00:00.000Z',
        day: '2026-12-12',
        ref: 'o'.repeat(40),
        subject: 'edge',
        taskNumber: null,
      },
    ]
    const { view } = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse({ ...timelinePayload(), series, changes }) })
    const rows = qa(view.container, '[data-section="changes"] .trend-change')
    // 2026-12-13: before [2] → 2, after [4,3,3] → 3.3: rising.
    expect(rows[0].querySelector('.trend-change-delta').getAttribute('data-tone')).toBe('up')
    // 2026-12-15: before (2+4+3)/3 → 3, after [3] → 3: unchanged.
    expect(rows[1].querySelector('.trend-change-delta').getAttribute('data-tone')).toBe('')
    // 2026-12-12: no days before the marker: not enough data.
    expect(text(rows[2], '.trend-change-delta')).toBe('not enough data around it')
    expect(q(rows[1], '.trend-change-session')).toBeNull()
    // A blank resolved title falls back to the short session id.
    expect(text(rows[0], '.trend-change-session')).toBe('sess-pla')
    // A change whose day is outside the axis renders no chart marker.
    const withOutside = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse({ ...timelinePayload(),
      series,
      changes: [...changes, {
        id: 'c-outside',
        kind: 'commit',
        at: '2026-12-01T09:00:00.000Z',
        day: '2026-12-01',
        ref: 'o'.repeat(40),
        subject: 'outside',
        taskNumber: null,
      }] }) })
    expect(qa(withOutside.view.container, '.trend-marker-dot')).toHaveLength(3)
  })

  it('renders a single-day axis and thins day labels on long axes', async () => {
    const single = timelinePayload()
    single.series = {
      days: ['2026-12-15'],
      metrics: { ...timelinePayload().series.metrics, attempts: [4], sessions: [1] },
    }
    const one = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(single) })
    // A one-day axis still draws the line without dividing by zero.
    expect(qa(one.view.container, '.trend-chart polyline.trend-line')).toHaveLength(1)

    const long = timelinePayload()
    // Thirty consecutive days from 2026-11-16 through 2026-12-15.
    const days = Array.from({ length: 30 }, (_, index) => {
      const month = index < 15 ? 11 : 12
      const day = month === 11 ? 16 + index : index - 14
      return `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    })
    const padded = value => Array.from({ length: 30 }, () => (typeof value === 'number' ? value : null))
    long.series = {
      days,
      metrics: {
        ...timelinePayload().series.metrics,
        attempts: padded(2),
        uniqueRate: Array.from({ length: 30 }, () => null),
        treeTotal: padded(44),
      },
    }
    const many = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(long) })
    const labels = qa(many.view.container, '.trend-chart .trend-axis-text')
    // 5 gridline labels plus every 3rd day and the last day.
    expect(labels.length).toBeLessThan(30)
    expect(labels.at(-1).textContent).toBe('12-15')
  })

  it('keeps the last timeline and shows a banner when a refresh fails', async () => {
    let attempts = 0
    const { view } = await renderTrend({
      [`${TIMELINE}?days=90`]: () => {
        attempts += 1
        return attempts === 1
          ? jsonResponse(timelinePayload())
          : jsonResponse({ ok: false, error: 'refresh failed' }, 503)
      },
    })
    click(buttonByText(view.container, 'Refresh'))
    await flush()
    expect(text(view.container, '.gantt-banner')).toContain('refresh failed')
    expect(text(view.container, '.gantt-title')).toBe('Metric timeline')
  })

  it('discards a response that arrives after unmount', async () => {
    let resolveResponse
    const response = new Promise((resolve) => { resolveResponse = resolve })
    const fetchState = installFetch({
      [`${TIMELINE}?days=90`]: () => response,
    })
    const app = setupApp()
    const view = mount(createElement(app.trendPage().component))
    expect(fetchState.stub).toHaveBeenCalledTimes(1)
    view.unmount()
    resolveResponse(jsonResponse(timelinePayload()))
    await flush()
  })

  it('ignores aborted and non-Error timeline fetches', async () => {
    const aborted = new Error('aborted')
    aborted.name = 'AbortError'
    const first = await renderTrend({
      [`${TIMELINE}?days=90`]: () => {
        throw aborted
      },
    })
    expect(text(first.view.container, '.gantt-spinner')).toBe('')
    first.view.unmount()

    const thrown = await renderTrend({
      [`${TIMELINE}?days=90`]: () => {
        throw 'plain failure'
      },
    })
    expect(text(thrown.view.container, '.gantt-empty-body')).toBe('plain failure')
  })
})
