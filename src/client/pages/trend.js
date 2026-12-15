import React, { useState } from 'react'
import { formatDateTime } from '../dates.js'
import { useLocale, useTimelineData } from '../hooks.js'
import { TrendGlyph } from '../icons.js'
import { CSS } from '../styles/index.js'
import { CSS_HEALTH } from '../styles/health.js'
import { CSS_TREND } from '../styles/trend.js'
import { h } from '../dom.js'

/** Selectable timeline windows, in days. */
const RANGES = [30, 90, 180]

/** Chart geometry: the SVG viewBox and its inner margins. */
const VIEW_WIDTH = 720
const VIEW_HEIGHT = 240
const MARGIN = { top: 16, right: 20, bottom: 28, left: 46 }

/** Days one before/after comparison spans on each side of a marker. */
const DELTA_SPAN = 7

/** The curated per-day metrics; `kind` picks the card and delta formats. */
const METRICS = [
  { key: 'attempts', kind: 'count' },
  { key: 'uniqueRate', kind: 'percent' },
  { key: 'multiRate', kind: 'percent' },
  { key: 'resolves', kind: 'count' },
  { key: 'corrections', kind: 'count' },
  { key: 'sessions', kind: 'count' },
  { key: 'calls', kind: 'count' },
  { key: 'focus', kind: 'count' },
  { key: 'drilldown', kind: 'count' },
  { key: 'errors', kind: 'count' },
  { key: 'treeTotal', kind: 'count' },
  { key: 'doneWhenCoverage', kind: 'percent' },
]

/**
 * One metric value as compact text; an em dash when the day has no value.
 * @param {number | null} value
 * @param {'count' | 'percent'} kind
 */
export function metricText(value, kind) {
  if (typeof value !== 'number') return '—'
  if (kind === 'percent') return `${(value * 100).toFixed(1)}%`
  const rounded = Math.round(value * 10) / 10
  return String(rounded)
}

/**
 * Non-null mean of a value slice, or null when the slice has no value.
 * @param {(number | null)[]} values
 * @param {number} from inclusive start
 * @param {number} to exclusive end
 */
export function meanOf(values, from, to) {
  let total = 0
  let count = 0
  for (let index = Math.max(0, from); index < Math.min(values.length, to); index += 1) {
    const value = values[index]
    if (typeof value !== 'number') continue
    total += value
    count += 1
  }
  return count > 0 ? total / count : null
}

/**
 * Y domain of one series: percentages stay on the full 0..1 scale so a move
 * from 30% to 60% reads as a movement, not as a full-chart jump.
 * @param {(number | null)[]} values
 * @param {'count' | 'percent'} kind
 */
export function yDomain(values, kind) {
  if (kind === 'percent') return { min: 0, max: 1 }
  let max = 0
  for (const value of values) if (typeof value === 'number' && value > max) max = value
  return { min: 0, max: max === 0 ? 1 : max * 1.15 }
}

/**
 * Consecutive runs of defined points, so gaps (days with no value) break the
 * line instead of bridging it.
 * @param {(number | null)[]} values
 */
export function valueSegments(values) {
  const segments = []
  let current = []
  values.forEach((value, index) => {
    if (typeof value === 'number') current.push([index, value])
    else if (current.length > 0) {
      segments.push(current)
      current = []
    }
  })
  if (current.length > 0) segments.push(current)
  return segments
}

/** The health metric timeline page. */
export function TrendPage({ ctx }) {
  const { locale, t } = useLocale(ctx)
  const [days, setDays] = useState(90)
  const [metric, setMetric] = useState('attempts')
  const [selected, setSelected] = useState(null)
  const { status, data, error, refresh } = useTimelineData(days)
  const shell = (...children) => h('div', { className: 'gantt-page health-page' },
    h('style', { key: 'gantt-css' }, CSS),
    h('style', { key: 'health-css' }, CSS_HEALTH),
    h('style', { key: 'trend-css' }, CSS_TREND),
    ...children,
  )
  if (status === 'loading' && data === null) {
    return shell(h('div', { className: 'gantt-center' },
      h('span', { className: 'gantt-spinner' }),
      h('span', null, t('loading')),
    ))
  }
  if (status === 'error' && data === null) {
    return shell(h('div', { className: 'gantt-center' },
      h('div', { className: 'gantt-empty-title' }, t('trend.errorTitle')),
      h('div', { className: 'gantt-empty-body' }, error),
      h('div', { className: 'gantt-empty-actions' },
        h('button', { className: 'gantt-btn gantt-btn-primary', type: 'button', onClick: refresh }, t('error.retry')),
      ),
    ))
  }
  const report = /** @type {any} */ (data)
  const axis = report.series.days
  const activeMetric = METRICS.find(entry => entry.key === metric)
  const values = report.series.metrics[activeMetric.key]
  const changes = report.changes
  const header = h('header', { className: 'gantt-head' },
    h('div', { className: 'gantt-brand' },
      h('span', { className: 'gantt-brand-mark' }, h(TrendGlyph, { size: 22 })),
      h('div', { className: 'gantt-brand-text' },
        h('h1', { className: 'gantt-title' }, t('trend.title')),
        h('p', { className: 'gantt-subtitle' }, t('trend.subtitle')),
      ),
    ),
    h('div', { className: 'gantt-actions' },
      h('div', { className: 'gantt-seg', role: 'group', 'aria-label': t('trend.rangeLabel') },
        ...RANGES.map(range => h('button', {
          key: range,
          className: 'gantt-seg-btn',
          type: 'button',
          'data-active': days === range,
          onClick: () => setDays(range),
        }, t(`trend.range.${range}`))),
      ),
      h('button', { className: 'gantt-btn', type: 'button', onClick: refresh }, t('trend.refresh')),
    ),
  )
  const cards = h('section', { className: 'health-section', 'data-section': 'metrics' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('trend.metrics.title')),
      h('span', { className: 'health-section-note' }, t('trend.metrics.note')),
    ),
    h('div', { className: 'health-cards' },
      ...METRICS.map(entry => h(MetricCard, {
        key: entry.key,
        entry,
        values: report.series.metrics[entry.key],
        selected: metric === entry.key,
        onSelect: () => setMetric(entry.key),
        t,
      })),
    ),
  )
  const chart = h('section', { className: 'health-section', 'data-section': 'chart' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t(`trend.metric.${activeMetric.key}`)),
      h('span', { className: 'health-section-note' }, t('trend.chart.note')),
    ),
    h('div', { className: 'trend-chart-wrap' },
      h(Chart, {
        axis,
        values,
        kind: activeMetric.kind,
        changes,
        selected,
        onSelect: setSelected,
      }),
    ),
    h('div', { className: 'trend-legend' },
      h('span', { 'data-kind': 'version' }, t('trend.legend.version')),
      h('span', { 'data-kind': 'commit' }, t('trend.legend.commit')),
      h('span', { 'data-kind': 'task_done' }, t('trend.legend.taskDone')),
    ),
  )
  const changesSection = h('section', { className: 'health-section', 'data-section': 'changes' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('trend.changes.title')),
      h('span', { className: 'health-section-note' }, t('trend.changes.note')),
    ),
    changes.length === 0
      ? h('div', { className: 'health-empty' }, t('trend.changes.empty'))
      : h('div', { className: 'trend-changes' },
        ...changes.map((change, index) => h(ChangeRow, {
          key: change.id,
          change,
          index,
          axis,
          values,
          kind: activeMetric.kind,
          selected,
          onSelect: setSelected,
          locale,
          t,
        })),
      ),
  )
  return shell(
    header,
    h('div', { className: 'health-body' },
      error !== null ? h('div', { className: 'gantt-banner' },
        h('span', null, `${t('trend.errorTitle')}: ${error}`),
        h('button', { className: 'gantt-btn', type: 'button', onClick: refresh }, t('error.retry')),
      ) : null,
      h('div', { className: 'health-meta' },
        h('span', null, `${t('trend.window')}: ${report.days} ${t('trend.days')}`),
        h('span', null, `${t('trend.generated')}: ${formatDateTime(report.generatedAt, locale)}`),
      ),
      cards,
      chart,
      changesSection,
    ),
  )
}

/**
 * One metric card: the window headline plus a per-day sparkline.
 * @param {{ entry: { key: string, kind: 'count' | 'percent' }, values: (number | null)[],
 *   selected: boolean, onSelect: () => void, t: (key: string) => string }} props
 */
function MetricCard({ entry, values, selected, onSelect, t }) {
  const numeric = values.filter(value => typeof value === 'number')
  let headline = '—'
  let hint = ''
  if (numeric.length > 0) {
    if (entry.kind === 'percent') {
      headline = metricText(numeric.reduce((left, right) => left + right, 0) / numeric.length, 'percent')
      hint = t('trend.card.mean')
    } else {
      headline = String(Math.round(numeric.reduce((left, right) => left + right, 0) * 10) / 10)
      hint = t('trend.card.total')
    }
  }
  return h('button', {
    type: 'button',
    className: 'health-card',
    'data-metric': entry.key,
    'data-selected': selected,
    onClick: onSelect,
  },
  h('span', { className: 'health-card-label' }, t(`trend.metric.${entry.key}`)),
  h('strong', { className: 'health-card-value' }, headline),
  numeric.length > 0 ? h('svg', {
    className: 'trend-card-spark',
    viewBox: '0 0 120 26',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  }, ...sparkSegments(values).map((segment, index) => h('polyline', {
    key: index,
    className: 'trend-spark-line',
    points: segment,
  }))) : null,
  h('span', { className: 'health-card-hint' }, hint),
  )
}

/**
 * Sparkline polylines for one card, in the 120x26 mini viewport.
 * @param {(number | null)[]} values
 */
export function sparkSegments(values) {
  const numeric = values.filter(value => typeof value === 'number')
  const max = numeric.length === 0 ? 0 : Math.max(...numeric)
  const top = max === 0 ? 1 : max
  const width = values.length <= 1 ? 0 : 118 / (values.length - 1)
  return valueSegments(values).map(segment => segment.map(([index, value]) => {
    const x = 1 + index * width
    const y = 24 - 21 * (value / top)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' '))
}

/**
 * The main chart: grid, axis labels, the metric line, and clickable change
 * markers aligned to their task day.
 * @param {{ axis: string[], values: (number | null)[], kind: 'count' | 'percent',
 *   changes: any[], selected: string | null, onSelect: (id: string | null) => void }} props
 */
function Chart({ axis, values, kind, changes, selected, onSelect }) {
  const innerWidth = VIEW_WIDTH - MARGIN.left - MARGIN.right
  const innerHeight = VIEW_HEIGHT - MARGIN.top - MARGIN.bottom
  const domain = yDomain(values, kind)
  const span = domain.max - domain.min
  const stepX = axis.length <= 1 ? 0 : innerWidth / (axis.length - 1)
  const xOf = index => MARGIN.left + index * stepX
  const yOf = value => MARGIN.top + innerHeight * (1 - (value - domain.min) / span)
  const gridlines = [0, 0.25, 0.5, 0.75, 1].map((share) => {
    const value = domain.min + span * share
    const y = yOf(value)
    const label = kind === 'percent' ? `${Math.round(value * 100)}%` : String(Math.round(value * 10) / 10)
    return h('g', { key: `grid-${share}` },
      h('line', { className: 'trend-gridline', x1: MARGIN.left, x2: MARGIN.left + innerWidth, y1: y, y2: y }),
      h('text', { className: 'trend-axis-text', x: MARGIN.left - 6, y: y + 3, textAnchor: 'end' }, label),
    )
  })
  const stride = Math.max(1, Math.ceil(axis.length / 10))
  const dayLabels = axis.map((day, index) => (index % stride === 0 || index === axis.length - 1)
    ? h('text', { key: day, className: 'trend-axis-text', x: xOf(index), y: VIEW_HEIGHT - 8, textAnchor: index === 0 ? 'start' : index === axis.length - 1 ? 'end' : 'middle' }, day.slice(5))
    : null)
  const lineSegments = valueSegments(values).map((segment, index) => h('polyline', {
    key: `line-${index}`,
    className: 'trend-line',
    points: segment.map(([index2, value]) => `${xOf(index2).toFixed(1)},${yOf(value).toFixed(1)}`).join(' '),
  }))
  /** Markers grouped per day, stacked top to bottom within the day. */
  const byDay = new Map()
  for (const change of changes) {
    const index = axis.indexOf(change.day)
    if (index === -1) continue
    const list = byDay.get(change.day)
    if (list === undefined) byDay.set(change.day, [change])
    else list.push(change)
  }
  const markers = [...byDay.entries()].map(([day, list]) => list.map((change, slot) => {
    const index = axis.indexOf(day)
    const x = xOf(index)
    const y = MARGIN.top + 6 + slot * 11
    return h('g', { key: change.id },
      h('line', {
        className: 'trend-marker-line',
        x1: x,
        x2: x,
        y1: MARGIN.top + 4 + slot * 11,
        y2: MARGIN.top + innerHeight,
      }),
      h('circle', {
        className: 'trend-marker-dot',
        'data-kind': change.kind,
        'data-selected': selected === change.id,
        cx: x,
        cy: y,
        r: 4,
      },
      h('title', null, change.subject)),
      h('circle', {
        className: 'trend-marker-hit',
        cx: x,
        cy: y,
        r: 11,
        onClick: () => onSelect(selected === change.id ? null : change.id),
      }),
    )
  }))
  return h('svg', {
    className: 'trend-chart',
    viewBox: `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`,
    role: 'img',
  },
  ...gridlines,
  ...dayLabels,
  ...lineSegments,
  ...markers.flat(),
  )
}

/**
 * One ledger row: what went live, when, its task link, and the selected
 * metric's mean around the marker.
 * @param {{ change: any, index: number, axis: string[], values: (number | null)[],
 *   kind: 'count' | 'percent', selected: string | null, onSelect: (id: string | null) => void,
 *   locale: string, t: (key: string) => string }} props
 */
function ChangeRow({ change, index, axis, values, kind, selected, onSelect, locale, t }) {
  const indexOfDay = axis.indexOf(change.day)
  let delta = null
  if (indexOfDay !== -1) {
    const before = meanOf(values, indexOfDay - DELTA_SPAN, indexOfDay)
    const after = meanOf(values, indexOfDay, indexOfDay + DELTA_SPAN)
    if (before !== null && after !== null) delta = { before, after }
  }
  const taskLink = change.kind === 'task_done' || change.taskNumber !== null
    ? h('span', { className: 'trend-change-task' }, change.taskId
      ? `${t('trend.changes.task').replace('{number}', change.taskNumber)} · ${change.taskTitle}`
      : t('trend.changes.noTask').replace('{number}', change.taskNumber))
    : null
  const session = change.sessionId
    ? h('span', { className: 'trend-change-session' },
      change.sessionTitle !== '' ? change.sessionTitle : change.sessionId.slice(0, 8))
    : null
  const tone = delta === null ? '' : delta.after > delta.before ? 'up' : delta.after < delta.before ? 'down' : ''
  return h('div', {
    className: 'trend-change',
    'data-kind': change.kind,
    'data-selected': selected === change.id,
    'data-index': index,
    onClick: () => onSelect(selected === change.id ? null : change.id),
  },
  h('span', { className: 'trend-change-kind', 'data-kind': change.kind }, t(`trend.kind.${change.kind}`)),
  h('span', { className: 'trend-change-at' }, formatDateTime(change.at, locale)),
  h('span', { className: 'trend-change-subject', title: change.detail ?? '' }, change.subject),
  taskLink,
  session,
  h('span', { className: 'trend-change-delta', 'data-tone': tone },
    delta === null
      ? t('trend.delta.noData')
      : h(React.Fragment, null,
        `${t('trend.delta.before')} ${metricText(delta.before, kind)} → ${t('trend.delta.after')} `,
        h('b', null, metricText(delta.after, kind)),
      ),
  ),
  )
}
