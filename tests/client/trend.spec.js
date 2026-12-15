import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import {
  NS,
  buttonByText,
  click,
  flush,
  flushMicrotasks,
  installFetch,
  jsonResponse,
  mount,
  mouseEvent,
  q,
  qa,
  setField,
  setupApp,
  text,
  unmountAll,
} from './harness.js'
import {
  axisStep,
  bucketChanges,
  deltaAround,
  formatChars,
  latestPoint,
  metricText,
  meanOf,
  valueSegments,
  windowSummary,
  yDomain,
} from '../../src/client/pages/trend.js'

afterEach(unmountAll)

const TIMELINE = 'api/gantt/health/timeline'

/** A deterministic ten-day timeline with every marker kind present. */
function timelinePayload(overrides = {}) {
  const days = Array.from({ length: 10 }, (_, index) => `2026-12-${String(index + 6).padStart(2, '0')}`)
  const metrics = {
    'cacheHit.go-cheap': [0.95, 0.96, 0.97, null, 0.94, 0.97, 0.96, 0.98, 0.95, 0.96],
    'cacheHit.go-pro': [null, null, 0.9, null, null, 0.92, 0.93, null, null, 0.91],
    'cacheHit.fast': [0.98, 0.99, 0.99, null, 0.98, 1, 0.99, 0.98, 0.99, 0.99],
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
    recallFallbackRate: [0, 0.25, 0, null, 0.1, 0.2, 0, 0, 0.1, 0],
    completionEvidenceRate: [1, 0.5, 1, null, 1, 0.8, 1, 1, 0.9, 1],
    missedFollowups: [0, 1, 0, 0, 0, 2, 0, 0, 1, 0],
    contextCharsP50: [1200, 800, 1500, null, 900, 2000, 1300, 1100, 1400, 1200],
    contextCharsP95: [4000, 3000, 4500, null, 3500, 5500, 4200, 4100, 4300, 4000],
    focusCharsP50: [1000, 700, 1200, null, 800, 1600, 1100, 900, 1200, 1000],
    focusCharsP95: [3500, 2500, 3800, null, 3000, 4800, 3600, 3500, 3700, 3500],
    drilldownCharsP50: [1500, 900, 1800, null, 1000, 2200, 1500, 1300, 1600, 1400],
    drilldownCharsP95: [4500, 3500, 5000, null, 4000, 6000, 4800, 4600, 5000, 4500],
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
    expect(zh.dicts[NS].zh['trend.metric.cacheHit.go-cheap']).toBe('go-cheap 缓存命中率')
  })

  it('ships complete trend dictionaries in both locales', () => {
    const app = setupApp()
    const { en, zh } = app.dicts[NS]
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const trendKeys = Object.keys(en).filter(key => key.startsWith('trend.') || key === 'nav.trend')
    expect(trendKeys.length).toBeGreaterThan(45)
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
  it('formats counts, percentages, and character sizes with an em dash for gaps', () => {
    expect(metricText(0.5678, 'percent')).toBe('56.8%')
    expect(metricText(12.34, 'count')).toBe('12.3')
    expect(metricText(840, 'chars')).toBe('840')
    expect(metricText(1266.67, 'chars')).toBe('1.3k')
    expect(metricText(17_500, 'chars')).toBe('17.5k')
    expect(metricText(null, 'count')).toBe('—')
    expect(metricText(null, 'chars')).toBe('—')
    expect(formatChars(999)).toBe('999')
    expect(formatChars(1000)).toBe('1k')
    expect(formatChars(1750)).toBe('1.8k')
    expect(formatChars(-1500)).toBe('-1.5k')
  })

  it('splits a series into defined segments, breaking at gaps', () => {
    expect(valueSegments([1, 2, null, null, 3])).toEqual([[[0, 1], [1, 2]], [[4, 3]]])
    expect(valueSegments([null, null])).toEqual([])
    expect(valueSegments([1])).toEqual([[[0, 1]]])
  })

  it('pins percentages to the full 0..1 domain and counts to their max', () => {
    expect(yDomain([0.3, 0.6, null], 'percent')).toEqual({ min: 0, max: 1 })
    expect(yDomain([2, 8, null], 'count')).toEqual({ min: 0, max: 9.2 })
    expect(yDomain([1200, 4000, null], 'chars')).toEqual({ min: 0, max: 4600 })
    expect(yDomain([], 'count')).toEqual({ min: 0, max: 1 })
  })

  it('means non-null slices and reports empty slices as null', () => {
    expect(meanOf([1, 2, 3, null, 4], 0, 5)).toBe(2.5)
    expect(meanOf([null, null], 0, 2)).toBeNull()
    expect(meanOf([1, 2], 5, 9)).toBeNull()
    expect(deltaAround(['2026-12-14', '2026-12-15'], [2, 4], '2026-12-15')).toEqual({ before: 2, after: 4 })
    expect(deltaAround(['2026-12-14', '2026-12-15'], [2, 4], '2026-12-16')).toBeNull()
  })

  it('finds the latest defined point and the window headline of one series', () => {
    expect(latestPoint([1, 2, null, 4])).toEqual({ value: 4, index: 3 })
    expect(latestPoint([null, 3, null])).toEqual({ value: 3, index: 1 })
    expect(latestPoint([null, null])).toBeNull()
    expect(latestPoint([])).toBeNull()
    expect(windowSummary([1, 2, null, 4], 'count')).toEqual({ value: 7, hint: 'total' })
    expect(windowSummary([0.5, null, 1], 'percent')).toEqual({ value: 0.75, hint: 'mean' })
    expect(windowSummary([1000, 2000], 'chars')).toEqual({ value: 1500, hint: 'mean' })
    expect(windowSummary([null, null], 'count')).toBeNull()
  })

  it('computes axis spacing for single-day and multi-day windows', () => {
    expect(axisStep(1)).toBe(0)
    expect(axisStep(0)).toBe(0)
    expect(axisStep(2)).toBe(654)
  })

  it('buckets same-day changes and widens spans on crowded axes by kind priority', () => {
    const axis = ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16']
    const changes = [
      { id: 'c1', kind: 'commit', day: '2026-12-15', at: '2026-12-15T12:00:00Z', subject: 'newest' },
      { id: 'c2', kind: 'commit', day: '2026-12-15', at: '2026-12-15T11:00:00Z', subject: 'older' },
      { id: 'c3', kind: 'task_done', day: '2026-12-14', at: '2026-12-14T10:00:00Z', subject: 'done' },
      { id: 'c4', kind: 'commit', day: '2026-12-13', at: '2026-12-13T10:00:00Z', subject: 'outside-bucket' },
      { id: 'c5', kind: 'version', day: '2026-12-16', at: '2026-12-16T10:00:00Z', subject: 'next-bucket' },
      { id: 'c6', kind: 'commit', day: '2026-12-01', at: '2026-12-01T10:00:00Z', subject: 'outside-axis' },
    ]
    const daily = bucketChanges(changes, axis, 20)
    expect(daily.map(bucket => [bucket.key, bucket.kind, bucket.items.length])).toEqual([
      ['bucket:2026-12-16', 'version', 1],
      ['bucket:2026-12-15', 'commit', 2],
      ['bucket:2026-12-14', 'task_done', 1],
      ['bucket:2026-12-13', 'commit', 1],
    ])
    // 90-day spacing (7.3px/day) merges consecutive days into 3-day buckets.
    const wide = bucketChanges(changes, axis, 654 / 89)
    expect(wide).toHaveLength(2)
    expect(wide[0]).toMatchObject({ key: 'bucket:2026-12-16', kind: 'version' })
    expect(wide[1]).toMatchObject({
      key: 'bucket:2026-12-13',
      startDay: '2026-12-13',
      endDay: '2026-12-15',
      day: '2026-12-15',
      kind: 'task_done',
    })
    expect(wide[1].items.map(item => item.id)).toEqual(['c1', 'c2', 'c3', 'c4'])
    // Degenerate zero spacing never divides by zero.
    expect(bucketChanges(changes, axis, 0)).toHaveLength(1)
    expect(bucketChanges([], axis, 10)).toEqual([])
    // Unknown marker kinds fall back to the newest entry's kind; one-sided
    // before/after windows report insufficient data.
    const custom = bucketChanges([
      { id: 'k1', kind: 'deploy', day: '2026-12-14', at: '2026-12-14T10:00:00Z', subject: 'deploy' },
    ], axis, 20)
    expect(custom[0].kind).toBe('deploy')
  })
})

describe('trend page rendering', () => {
  it('renders the metric list on the left with current values and the chart on the right', async () => {
    const { view } = await renderTrend()
    expect(text(view.container, '.gantt-title')).toBe('Metric timeline')
    const layout = q(view.container, '.trend-layout')
    expect(layout.children).toHaveLength(2)
    const sidebar = layout.children[0]
    expect(sidebar.className).toContain('trend-sidebar')
    expect(sidebar.getAttribute('data-section')).toBe('metrics')
    expect(sidebar.tagName).toBe('ASIDE')
    const main = layout.children[1]
    expect(main.className).toContain('trend-main')
    expect(q(main, '[data-section="chart"]')).not.toBeNull()
    expect(q(main, '[data-section="changes"]')).not.toBeNull()

    const metricRows = qa(sidebar, '.trend-metric')
    expect(metricRows).toHaveLength(24)
    expect(text(metricRows[0], '.trend-metric-label')).toBe('go-cheap cache hit')
    expect(text(metricRows[0], '.trend-metric-value')).toBe('96.0%')
    expect(text(metricRows[1], '.trend-metric-label')).toBe('go-pro cache hit')
    expect(text(metricRows[2], '.trend-metric-label')).toBe('fast cache hit')
    // Memory-replacement rows: percent, count, and compact character current values.
    expect(text(metricRows[13], '.trend-metric-label')).toBe('Recall fallback rate')
    expect(text(metricRows[13], '.trend-metric-value')).toBe('0.0%')
    expect(text(metricRows[14], '.trend-metric-label')).toBe('Completion evidence rate')
    expect(text(metricRows[14], '.trend-metric-value')).toBe('100.0%')
    expect(text(metricRows[15], '.trend-metric-label')).toBe('Missed follow-up tasks')
    expect(text(metricRows[15], '.trend-metric-value')).toBe('0')
    expect(text(metricRows[16], '.trend-metric-label')).toBe('Context chars P50')
    expect(text(metricRows[16], '.trend-metric-value')).toBe('1.2k')
    // The attempts row is selected by default; its latest day is December 15.
    const selected = q(sidebar, '.trend-metric[data-selected="true"]')
    expect(selected.getAttribute('data-metric')).toBe('attempts')
    expect(text(selected, '.trend-metric-value')).toBe('2')
    expect(selected.getAttribute('title')).toBe('Current · 2026-12-15')
    expect(text(view.container, '[data-section="chart"] .trend-current-value')).toBe('2')
    expect(text(view.container, '[data-section="chart"] .trend-current-day')).toBe('2026-12-15')
    expect(text(view.container, '[data-section="chart"] .trend-current-window')).toBe('window total: 20')
    // Same-day version + commit aggregate into one dot with a count badge.
    const chart = q(view.container, '.trend-chart')
    expect(qa(chart, 'polyline.trend-line')).toHaveLength(1)
    expect(qa(chart, '.trend-axis-text').length).toBeGreaterThan(10)
    expect(qa(chart, '.trend-marker-dot')).toHaveLength(3)
    expect(qa(chart, '.trend-marker-dot[data-kind="version"]')).toHaveLength(1)
    expect(qa(chart, '.trend-marker-dot[data-kind="task_done"]')).toHaveLength(1)
    expect(text(chart, '.trend-marker-count')).toBe('2')
    // The ledger lists one row per time bucket.
    const rows = qa(view.container, '[data-section="changes"] .trend-bucket-head')
    expect(rows).toHaveLength(3)
    expect(rows[0].getAttribute('data-kind')).toBe('task_done')
    expect(text(rows[0], '.trend-change-subject')).toBe('Health timeline')
    expect(text(rows[0], '.trend-change-delta')).toContain('7d before 2.1 → after 2')
    expect(rows[1].getAttribute('data-kind')).toBe('version')
    expect(text(rows[1], '.trend-change-subject')).toContain('2.0.0 +1 more')
    expect(text(rows[2], '.trend-change-subject')).toContain('chore: renumbered')
    // Individual details stay collapsed until requested.
    expect(qa(view.container, '.trend-change-item')).toHaveLength(0)
  })

  it('filters the metric list by label or key and keeps the chart', async () => {
    const { view } = await renderTrend()
    const input = q(view.container, '.trend-search')
    expect(input.getAttribute('type')).toBe('search')
    expect(input.getAttribute('placeholder')).toBe('Search metrics…')
    setField(input, 'chars')
    await flush()
    const chars = qa(view.container, '[data-section="metrics"] .trend-metric')
    expect(chars.map(row => row.getAttribute('data-metric'))).toEqual([
      'contextCharsP50',
      'contextCharsP95',
      'focusCharsP50',
      'focusCharsP95',
      'drilldownCharsP50',
      'drilldownCharsP95',
    ])
    // Selecting a filtered metric still switches the right-hand chart.
    click(q(view.container, '.trend-metric[data-metric="focusCharsP50"]'))
    await flush()
    expect(text(view.container, '[data-section="chart"] .health-section-title')).toBe('Focus chars P50')
    expect(text(view.container, '[data-section="chart"] .trend-current-value')).toBe('1k')
    // Label search is case-insensitive; key-only search matches too.
    setField(input, 'CACHE HIT')
    await flush()
    expect(qa(view.container, '[data-section="metrics"] .trend-metric')).toHaveLength(3)
    setField(input, 'recallfallback')
    await flush()
    const recall = qa(view.container, '[data-section="metrics"] .trend-metric')
    expect(recall).toHaveLength(1)
    expect(recall[0].getAttribute('data-metric')).toBe('recallFallbackRate')
    setField(input, 'nonexistent')
    await flush()
    expect(qa(view.container, '[data-section="metrics"] .trend-metric')).toHaveLength(0)
    expect(text(view.container, '[data-section="metrics"] .health-empty')).toBe('No matching metrics')
    expect(q(view.container, '[data-section="chart"] .trend-chart')).not.toBeNull()
    setField(input, '  ')
    await flush()
    expect(qa(view.container, '[data-section="metrics"] .trend-metric')).toHaveLength(24)
  })

  it('plots a model cache hit rate card on the full percentage scale', async () => {
    const { view } = await renderTrend()
    click(q(view.container, '.trend-metric[data-metric="cacheHit.go-cheap"]'))
    await flush()
    expect(text(view.container, '[data-section="chart"] .health-section-title')).toBe('go-cheap cache hit')
    const chart = q(view.container, '.trend-chart')
    expect(qa(chart, '.trend-axis-text')[4].textContent).toBe('100%')
    // One null day (2026-12-09) splits the series into two segments.
    expect(qa(chart, 'polyline.trend-line')).toHaveLength(2)
  })

  it('plots memory-replacement metrics with compact character axes and deltas', async () => {
    const { view } = await renderTrend()
    click(q(view.container, '.trend-metric[data-metric="focusCharsP50"]'))
    await flush()
    expect(text(view.container, '[data-section="chart"] .health-section-title')).toBe('Focus chars P50')
    const chart = q(view.container, '.trend-chart')
    // The null day splits the chars series into two segments.
    expect(qa(chart, 'polyline.trend-line')).toHaveLength(2)
    // Y-axis gridline labels use compact character counts.
    expect(qa(chart, '.trend-axis-text').some(node => node.textContent.endsWith('k'))).toBe(true)
    // Delta pills format chars with the same compact text.
    const head = q(view.container, '.trend-bucket-head')
    expect(text(head, '.trend-change-delta')).toContain('k')

    click(q(view.container, '.trend-metric[data-metric="recallFallbackRate"]'))
    await flush()
    expect(text(view.container, '[data-section="chart"] .health-section-title')).toBe('Recall fallback rate')
    expect(qa(q(view.container, '.trend-chart'), 'polyline.trend-line')).toHaveLength(2)
  })

  it('aggregates crowded multi-day buckets on long windows', async () => {
    const long = timelinePayload()
    const days = Array.from({ length: 30 }, (_, index) => {
      const month = index < 15 ? 11 : 12
      const day = month === 11 ? 16 + index : index - 14
      return `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    })
    long.series.days = days
    // On a 90-day axis (stepX 7.35px), consecutive days share one bucket.
    const ninety = timelinePayload({ days: 90 })
    ninety.series.days = Array.from({ length: 90 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 8, 17 + index))
      return date.toISOString().slice(0, 10)
    })
    ninety.changes = [
      { id: 'n1', kind: 'commit', at: '2026-12-15T10:00:00Z', day: '2026-12-15', ref: '1', subject: 'c1', taskNumber: null },
      { id: 'n2', kind: 'commit', at: '2026-12-14T10:00:00Z', day: '2026-12-14', ref: '2', subject: 'c2', taskNumber: null },
      { id: 'n3', kind: 'commit', at: '2026-12-13T10:00:00Z', day: '2026-12-13', ref: '3', subject: 'c3', taskNumber: null },
    ]
    const { view } = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(ninety) })
    const dots = qa(view.container, '.trend-marker-dot')
    expect(dots).toHaveLength(1)
    expect(text(view.container, '.trend-marker-count')).toBe('3')
    const head = q(view.container, '.trend-bucket-head')
    expect(text(head, '.trend-change-at')).toMatch(/12-1\d ~ 12-1\d/)
  })

  it('selects an aggregated marker from the chart and expands its ledger details', async () => {
    const { view } = await renderTrend()
    const hits = qa(view.container, '.trend-marker-hit')
    expect(hits).toHaveLength(3)
    mouseEvent(hits[1], 'click')
    await flush()
    const bucket = q(view.container, '.trend-bucket[data-selected="true"]')
    expect(bucket.getAttribute('data-kind')).toBe('version')
    expect(bucket.getAttribute('data-expanded')).toBe('true')
    const items = qa(bucket, '.trend-change-item')
    expect(items).toHaveLength(2)
    expect(items[1].textContent).toContain('Task 3.1.3.1.56')
    expect(q(bucket, '.trend-change-task')).not.toBeNull()
    expect(q(view.container, '.trend-marker-dot[data-selected="true"]')).not.toBeNull()
    // Clicking the selected chart marker again clears the selection.
    mouseEvent(hits[1], 'click')
    await flush()
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).toBeNull()
  })

  it('toggles buckets from the ledger row and chevron and selects individual changes', async () => {
    const { view } = await renderTrend()
    const rows = qa(view.container, '.trend-bucket-head')
    // Row click expands and selects; a second click collapses and deselects.
    click(rows[1])
    await flush()
    expect(qa(view.container, '.trend-change-item')).toHaveLength(2)
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).not.toBeNull()
    click(q(view.container, '.trend-bucket[data-selected="true"] .trend-bucket-head'))
    await flush()
    expect(qa(view.container, '.trend-change-item')).toHaveLength(0)
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).toBeNull()

    // The chevron toggles expansion once (no double-fire) and selects the bucket.
    click(qa(view.container, '.trend-bucket-head .trend-bucket-toggle')[1])
    await flush()
    const bucket = q(view.container, '.trend-bucket[data-expanded="true"]')
    expect(bucket.getAttribute('data-selected')).toBe('true')
    const items = qa(bucket, '.trend-change-item')
    expect(text(items[0], '.trend-change-subject')).toBe('2.0.0')
    expect(text(items[1], '.trend-change-task')).toContain('3.1.3.1.56')
    expect(text(items[1], '.trend-change-task')).toContain('Health timeline')
    expect(text(items[1], '.trend-change-delta')).toContain('7d before 2 → after 2')

    // Selecting one individual change highlights its bucket dot and toggles off.
    click(items[1])
    await flush()
    expect(q(bucket, '.trend-change-item[data-selected="true"]')).not.toBeNull()
    expect(q(view.container, '.trend-marker-dot[data-selected="true"]')).not.toBeNull()
    click(q(bucket, '.trend-change-item[data-selected="true"]'))
    await flush()
    expect(q(bucket, '.trend-change-item[data-selected="true"]')).toBeNull()
    expect(q(view.container, '.trend-marker-dot[data-selected="true"]')).toBeNull()

    // Collapse via the chevron.
    click(q(bucket, '.trend-bucket-toggle'))
    await flush()
    expect(qa(view.container, '.trend-change-item')).toHaveLength(0)

    // Expanding an unselected bucket and collapsing it keeps selection cleared.
    click(qa(view.container, '.trend-bucket-head')[1])
    await flush()
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).not.toBeNull()
    click(q(view.container, '.trend-bucket[data-selected="true"] .trend-bucket-head'))
    await flush()
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).toBeNull()
    // Clicking an already-selected bucket's chevron collapses and deselects.
    click(qa(view.container, '.trend-bucket-head .trend-bucket-toggle')[1])
    await flush()
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).not.toBeNull()
    click(q(view.container, '.trend-bucket[data-selected="true"] .trend-bucket-toggle'))
    await flush()
    expect(q(view.container, '.trend-bucket[data-selected="true"]')).toBeNull()
  })

  it('caps long tooltips and dense count badges on busy buckets', async () => {
    const busy = timelinePayload()
    /** @type {any[]} */
    const bulk = [{
      id: 'busy-done',
      kind: 'task_done',
      at: '2026-12-14T12:00:00.000Z',
      day: '2026-12-14',
      ref: 'task-x',
      subject: 'orphan completion',
      taskNumber: '3.1.3.1.57',
      sessionId: 'sess-orphan-123456',
    }, ...Array.from({ length: 105 }, (_, index) => ({
      id: `busy-${index}`,
      kind: 'commit',
      at: `2026-12-14T${String(10 - (index % 10)).padStart(2, '0')}:00:00.000Z`,
      day: '2026-12-14',
      ref: String(index).padStart(40, '0'),
      subject: `commit ${index}`,
      taskNumber: null,
    }))]
    busy.changes = bulk
    const { view } = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(busy) })
    const dot = q(view.container, '.trend-marker-dot')
    expect(dot.getAttribute('data-count')).toBe('106')
    expect(dot.getAttribute('r')).toBe('8')
    const badge = q(view.container, '.trend-marker-count')
    expect(badge.getAttribute('data-dense')).toBe('true')
    expect(badge.textContent).toBe('106')
    expect(q(dot, 'title').textContent).toContain('106 changes')
    expect(q(dot, 'title').textContent).toContain('… +100')
    expect(text(view.container, '.trend-bucket-head .trend-change-subject')).toContain('orphan completion')
    expect(text(view.container, '.trend-bucket-head .trend-change-subject')).toContain('+105 more')
    click(q(view.container, '.trend-bucket-head'))
    await flush()
    const firstItem = q(view.container, '.trend-change-item')
    expect(text(firstItem, '.trend-change-session')).toBe('sess-orp')
    expect(text(firstItem, '.trend-change-task')).toBe('Unlinked task number 3.1.3.1.57')
    expect(qa(view.container, '.trend-bucket-head .trend-change-kind').map(el => el.textContent)).toEqual(['Task done', 'Commit ×105'])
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
          'cacheHit.go-cheap': [null, null],
          'cacheHit.go-pro': [null, null],
          'cacheHit.fast': [null, null],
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
          recallFallbackRate: [null, null],
          completionEvidenceRate: [null, null],
          missedFollowups: [0, 0],
          contextCharsP50: [null, null],
          contextCharsP95: [null, null],
          focusCharsP50: [null, null],
          focusCharsP95: [null, null],
          drilldownCharsP50: [null, null],
          drilldownCharsP95: [null, null],
          treeTotal: [null, null],
          doneWhenCoverage: [null, null],
        },
      },
    })
    const { view } = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(empty) })
    expect(text(view.container, '[data-section="changes"] .health-empty')).toBe('No version, commit, or task completion recorded in this window.')
    const rows = qa(view.container, '[data-section="metrics"] .trend-metric')
    // Count metrics read zero (a real day with no events); only rates and
    // missing snapshots show the em dash.
    expect(text(rows[0], '.trend-metric-value')).toBe('—')
    expect(text(rows[3], '.trend-metric-value')).toBe('0')
    expect(text(rows[4], '.trend-metric-value')).toBe('—')
    expect(text(rows[13], '.trend-metric-value')).toBe('—')
    expect(text(rows[14], '.trend-metric-value')).toBe('—')
    expect(text(rows[15], '.trend-metric-value')).toBe('0')
    expect(text(rows[16], '.trend-metric-value')).toBe('—')
    expect(rows[16].querySelector('.trend-metric-value').getAttribute('data-empty')).toBe('true')
    expect(text(rows[22], '.trend-metric-value')).toBe('—')
    expect(rows[22].querySelector('.trend-metric-value').getAttribute('data-empty')).toBe('true')
    expect(text(view.container, '[data-section="chart"] .trend-current-value')).toBe('0')
    expect(q(view.container, '[data-section="chart"] .trend-current-window')).not.toBeNull()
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

  it('marks every delta tone and reads fallback labels inside expanded buckets', async () => {
    const metrics = timelinePayload().series.metrics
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
    const heads = qa(view.container, '.trend-bucket-head')
    expect(heads[0].querySelector('.trend-change-delta').getAttribute('data-tone')).toBe('')
    expect(heads[1].querySelector('.trend-change-delta').getAttribute('data-tone')).toBe('up')
    expect(heads[2].querySelector('.trend-change-delta').getAttribute('data-tone')).toBe('')
    expect(text(heads[2], '.trend-change-delta')).toBe('not enough data around it')
    expect(text(heads[1], '.trend-change-delta')).toContain('7d before 2 → after 3.3')
    // Expand the flat bucket: before (2+4+3)/3 → 3, after [3] → 3: unchanged,
    // and expanding the 12-13 commit shows the short-id fallback for a blank title.
    click(heads[0])
    await flush()
    const item = q(view.container, '.trend-change-item')
    expect(item.querySelector('.trend-change-delta').getAttribute('data-tone')).toBe('')
    expect(q(item, '.trend-change-session')).toBeNull()
    click(qa(view.container, '.trend-bucket-head')[1])
    await flush()
    const expanded = qa(view.container, '.trend-bucket[data-expanded="true"]')
    expect(text(expanded.at(-1), '.trend-change-item .trend-change-session')).toBe('sess-pla')
  })

  it('falls back safely when a metric key or its series is missing', async () => {
    const sparse = timelinePayload()
    delete sparse.series.metrics.attempts
    const { view } = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(sparse) })
    expect(text(view.container, '[data-section="chart"] .health-section-title')).toBe('Classify attempts')
    expect(q(view.container, '.trend-chart polyline.trend-line')).toBeNull()
  })

  it('renders a single-day axis and thins day labels on long axes', async () => {
    const single = timelinePayload()
    single.series = {
      days: ['2026-12-15'],
      metrics: { ...timelinePayload().series.metrics, attempts: [4], sessions: [1] },
    }
    const one = await renderTrend({ [`${TIMELINE}?days=90`]: () => jsonResponse(single) })
    expect(qa(one.view.container, '.trend-chart polyline.trend-line')).toHaveLength(1)

    const long = timelinePayload()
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
    expect(labels.length).toBeLessThan(30)
    expect(labels.at(-1).textContent).toBe('12-15')
  })

  it('auto-refreshes while visible, pauses hidden, and refreshes on return', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { view, calls } = await renderTrend()
    expect(text(view.container, '.health-meta')).toContain('Auto-refresh every 30s')
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    try {
      const before = calls.length
      await act(async () => { vi.advanceTimersByTime(29_999) })
      expect(calls.length).toBe(before)
      await act(async () => { vi.advanceTimersByTime(1) })
      await flushMicrotasks()
      expect(calls.length).toBe(before + 1)

      hidden = true
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
      const hiddenBefore = calls.length
      await act(async () => { vi.advanceTimersByTime(90_000) })
      expect(calls.length).toBe(hiddenBefore)

      hidden = false
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
      await flushMicrotasks()
      expect(calls.length).toBe(hiddenBefore + 1)
      await act(async () => { vi.advanceTimersByTime(30_000) })
      await flushMicrotasks()
      expect(calls.length).toBe(hiddenBefore + 2)

      view.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      Reflect.deleteProperty(document, 'hidden')
    }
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
