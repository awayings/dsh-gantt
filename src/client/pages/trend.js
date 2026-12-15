import React, { useState } from 'react'
import { formatDateTime } from '../dates.js'
import { TIMELINE_REFRESH_MS, useLocale, useTimelineData } from '../hooks.js'
import { TrendGlyph } from '../icons.js'
import { CSS } from '../styles/index.js'
import { CSS_HEALTH } from '../styles/health.js'
import { CSS_TREND } from '../styles/trend.js'
import { CACHE_HIT_MODELS, cacheHitMetricKey } from '../../shared/model-usage.js'
import { h } from '../dom.js'

/** Selectable timeline windows, in days. */
const RANGES = [30, 90, 180]

/** Chart geometry: the SVG viewBox and its inner margins. */
const VIEW_WIDTH = 720
const VIEW_HEIGHT = 240
const MARGIN = { top: 28, right: 20, bottom: 28, left: 46 }

/** Days one before/after comparison spans on each side of a marker. */
const DELTA_SPAN = 7
/** Minimum horizontal gap between chart marker centers, in viewBox pixels. */
const MIN_MARKER_SPACING = 18
/** Dot color priority when one bucket holds several marker kinds. */
const KIND_PRIORITY = ['version', 'task_done', 'commit']
/** Tooltip lines before the remaining bucket entries collapse into "+N more". */
const TOOLTIP_PREVIEW = 6

/** @typedef {'count' | 'percent' | 'chars'} MetricKind */

/**
 * One curated metric entry.
 * @param {string} key
 * @param {MetricKind} kind
 * @returns {{ key: string, kind: MetricKind }}
 */
function metric(key, kind) {
  return { key, kind }
}

/** The curated per-day metrics; `kind` picks the value and delta formats. */
const METRICS = [
  ...CACHE_HIT_MODELS.map(model => metric(cacheHitMetricKey(model), 'percent')),
  metric('attempts', 'count'),
  metric('uniqueRate', 'percent'),
  metric('multiRate', 'percent'),
  metric('resolves', 'count'),
  metric('corrections', 'count'),
  metric('sessions', 'count'),
  metric('calls', 'count'),
  metric('focus', 'count'),
  metric('drilldown', 'count'),
  metric('errors', 'count'),
  metric('recallFallbackRate', 'percent'),
  metric('completionEvidenceRate', 'percent'),
  metric('missedFollowups', 'count'),
  metric('contextCharsP50', 'chars'),
  metric('contextCharsP95', 'chars'),
  metric('focusCharsP50', 'chars'),
  metric('focusCharsP95', 'chars'),
  metric('drilldownCharsP50', 'chars'),
  metric('drilldownCharsP95', 'chars'),
  metric('treeTotal', 'count'),
  metric('doneWhenCoverage', 'percent'),
]

/**
 * Compact character-count text (for example `840` or `17.5k`).
 * @param {number} value
 * @returns {string}
 */
export function formatChars(value) {
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(Math.round(value))
}

/**
 * One metric value as compact text; an em dash when the day has no value.
 * @param {number | null} value
 * @param {MetricKind} kind
 */
export function metricText(value, kind) {
  if (typeof value !== 'number') return '—'
  if (kind === 'percent') return `${(value * 100).toFixed(1)}%`
  if (kind === 'chars') return formatChars(value)
  const rounded = Math.round(value * 10) / 10
  return String(rounded)
}

/**
 * Latest defined point of one series, or null when the window has no value.
 * @param {(number | null)[]} values
 * @returns {{ value: number, index: number } | null}
 */
export function latestPoint(values) {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index]
    if (typeof value === 'number') return { value, index }
  }
  return null
}

/**
 * Window headline of one series: the mean for rates and sizes, the total for
 * counts, matching how each metric is read across the window.
 * @param {(number | null)[]} values
 * @param {MetricKind} kind
 * @returns {{ value: number, hint: 'mean' | 'total' } | null}
 */
export function windowSummary(values, kind) {
  const numeric = values.filter(value => typeof value === 'number')
  if (numeric.length === 0) return null
  const total = numeric.reduce((left, right) => left + right, 0)
  if (kind === 'percent' || kind === 'chars') {
    return { value: total / numeric.length, hint: 'mean' }
  }
  return { value: Math.round(total * 10) / 10, hint: 'total' }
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
 * @param {MetricKind} kind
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

/**
 * Horizontal distance between two adjacent days on the chart.
 * @param {number} dayCount
 */
export function axisStep(dayCount) {
  return dayCount <= 1 ? 0 : (VIEW_WIDTH - MARGIN.left - MARGIN.right) / (dayCount - 1)
}

/**
 * Bucket changes whose chart positions would crowd one another: one bucket per
 * task day on a 30-day axis, widening to consecutive day spans on 90/180-day
 * axes so every marker owns a single dot instead of a vertical stack.
 * @param {any[]} changes newest first
 * @param {string[]} axis
 * @param {number} stepX horizontal pixels per day
 */
export function bucketChanges(changes, axis, stepX) {
  const spanDays = Math.max(1, Math.ceil(MIN_MARKER_SPACING / Math.max(stepX, 0.001)))
  /** @type {Map<number, any[]>} */
  const bySlot = new Map()
  for (const change of changes) {
    const dayIndex = axis.indexOf(change.day)
    if (dayIndex === -1) continue
    const slot = Math.floor(dayIndex / spanDays)
    const list = bySlot.get(slot)
    if (list === undefined) bySlot.set(slot, [change])
    else list.push(change)
  }
  return [...bySlot.entries()].map(([slot, items]) => {
    const startIndex = slot * spanDays
    const endIndex = Math.min(axis.length - 1, startIndex + spanDays - 1)
    const kinds = [...new Set(items.map(item => item.kind))]
    const kind = KIND_PRIORITY.find(entry => kinds.includes(entry)) ?? items[0].kind
    return {
      key: `bucket:${axis[startIndex]}`,
      index: startIndex,
      day: items[0].day,
      startDay: axis[startIndex],
      endDay: axis[endIndex],
      items,
      kinds,
      kind,
    }
  }).sort((left, right) => right.day.localeCompare(left.day))
}

/**
 * Before/after window means around one task-day anchor, or null when either
 * side has no data.
 * @param {string[]} axis
 * @param {(number | null)[]} values
 * @param {string} day
 */
export function deltaAround(axis, values, day) {
  const index = axis.indexOf(day)
  if (index === -1) return null
  const before = meanOf(values, index - DELTA_SPAN, index)
  const after = meanOf(values, index, index + DELTA_SPAN)
  return before !== null && after !== null ? { before, after } : null
}

/**
 * Render the before/after delta pill shared by bucket and single-change rows.
 * @param {{ delta: { before: number, after: number } | null, kind: MetricKind, t: (key: string) => string }} props
 */
function DeltaText({ delta, kind, t }) {
  const tone = delta === null ? '' : delta.after > delta.before ? 'up' : delta.after < delta.before ? 'down' : ''
  return h('span', { className: 'trend-change-delta', 'data-tone': tone },
    delta === null
      ? t('trend.delta.noData')
      : h(React.Fragment, null,
        `${t('trend.delta.before')} ${metricText(delta.before, kind)} → ${t('trend.delta.after')} `,
        h('b', null, metricText(delta.after, kind)),
      ),
  )
}

/** The health metric timeline page. */
export function TrendPage({ ctx }) {
  const { locale, t } = useLocale(ctx)
  const [days, setDays] = useState(90)
  const [metric, setMetric] = useState('attempts')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(null)
  const [expanded, setExpanded] = useState(() => new Set())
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
  const values = report.series.metrics[activeMetric.key] ?? []
  const current = latestPoint(values)
  const summary = windowSummary(values, activeMetric.kind)
  const needle = query.trim().toLowerCase()
  const visibleMetrics = METRICS.filter((entry) => {
    if (needle === '') return true
    return entry.key.toLowerCase().includes(needle)
      || t(`trend.metric.${entry.key}`).toLowerCase().includes(needle)
  })
  const changes = report.changes
  const buckets = bucketChanges(changes, axis, axisStep(axis.length))
  const selectedBucket = buckets.find(bucket => bucket.key === selected
    || bucket.items.some(/** @param {any} item */ item => item.id === selected)) ?? null

  /** Select one bucket from the chart and reveal its ledger details. */
  const selectFromChart = (/** @type {any} */ bucket) => {
    if (selected === bucket.key) {
      setSelected(null)
      return
    }
    setSelected(bucket.key)
    setExpanded(current => new Set(current).add(bucket.key))
  }
  /** Toggle one ledger bucket row: expand and select, or collapse and deselect. */
  const toggleBucket = (/** @type {any} */ bucket) => {
    if (expanded.has(bucket.key)) {
      setExpanded((current) => {
        const next = new Set(current)
        next.delete(bucket.key)
        return next
      })
      if (selected === bucket.key) setSelected(null)
      return
    }
    setExpanded(current => new Set(current).add(bucket.key))
    setSelected(bucket.key)
  }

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
  const metricsList = h('aside', { className: 'trend-sidebar', 'data-section': 'metrics' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('trend.metrics.title')),
      h('span', { className: 'health-section-note' }, t('trend.metrics.note')),
    ),
    h('input', {
      className: 'gantt-input trend-search',
      type: 'search',
      value: query,
      placeholder: t('trend.search.placeholder'),
      'aria-label': t('trend.search.label'),
      onChange: event => setQuery(event.target.value),
    }),
    visibleMetrics.length === 0
      ? h('div', { className: 'health-empty' }, t('trend.search.empty'))
      : h('div', {
        className: 'trend-metric-list',
        role: 'listbox',
        'aria-label': t('trend.metrics.title'),
      }, ...visibleMetrics.map((entry) => {
        const entryValues = report.series.metrics[entry.key] ?? []
        const latest = latestPoint(entryValues)
        const active = activeMetric.key === entry.key
        return h('button', {
          key: entry.key,
          type: 'button',
          role: 'option',
          className: 'trend-metric',
          'data-metric': entry.key,
          'data-selected': active,
          'aria-selected': active,
          title: latest === null ? undefined : `${t('trend.current')} · ${axis[latest.index]}`,
          onClick: () => setMetric(entry.key),
        },
        h('span', { className: 'trend-metric-label' }, t(`trend.metric.${entry.key}`)),
        h('strong', {
          className: 'trend-metric-value',
          'data-empty': latest === null,
        }, metricText(latest?.value ?? null, entry.kind)),
        )
      })),
  )
  const chart = h('section', { className: 'health-section', 'data-section': 'chart' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t(`trend.metric.${activeMetric.key}`)),
      h('span', { className: 'health-section-note' }, t('trend.chart.note')),
    ),
    h('div', { className: 'trend-current-row' },
      h('div', { className: 'trend-current' },
        h('span', { className: 'trend-current-label' }, t('trend.current')),
        h('strong', { className: 'trend-current-value' },
          current === null ? '—' : metricText(current.value, activeMetric.kind)),
        current === null ? null : h('span', { className: 'trend-current-day' }, axis[current.index]),
      ),
      summary === null
        ? null
        : h('span', { className: 'trend-current-window' },
          `${t(summary.hint === 'mean' ? 'trend.card.mean' : 'trend.card.total')}: ${metricText(summary.value, activeMetric.kind)}`),
    ),
    h('div', { className: 'trend-chart-wrap' },
      h(Chart, {
        axis,
        values,
        kind: activeMetric.kind,
        buckets,
        selected,
        onSelect: selectFromChart,
        t,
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
    buckets.length === 0
      ? h('div', { className: 'health-empty' }, t('trend.changes.empty'))
      : h('div', { className: 'trend-changes' },
        ...buckets.map(bucket => h(ChangeBucket, {
          key: bucket.key,
          bucket,
          expanded: expanded.has(bucket.key),
          selected: selected === bucket.key,
          selectedChangeId: selectedBucket?.key === bucket.key && selected !== bucket.key ? selected : null,
          onToggle: () => toggleBucket(bucket),
          onSelectChange: id => setSelected(current => current === id ? null : id),
          axis,
          values,
          kind: activeMetric.kind,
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
        h('span', { className: 'trend-auto-refresh' }, t('trend.autoRefresh').replace('{seconds}', String(TIMELINE_REFRESH_MS / 1000))),
      ),
      h('div', { className: 'trend-layout' },
        metricsList,
        h('div', { className: 'trend-main' },
          chart,
          changesSection,
        ),
      ),
    ),
  )
}

/**
 * The main chart: grid, axis labels, the metric line, and one clickable
 * aggregated marker per time bucket on a single top lane.
 * @param {{ axis: string[], values: (number | null)[], kind: MetricKind,
 *   buckets: any[], selected: string | null, onSelect: (bucket: any) => void,
 *   t: (key: string) => string }} props
 */
function Chart({ axis, values, kind, buckets, selected, onSelect, t }) {
  const innerWidth = VIEW_WIDTH - MARGIN.left - MARGIN.right
  const innerHeight = VIEW_HEIGHT - MARGIN.top - MARGIN.bottom
  const domain = yDomain(values, kind)
  const span = domain.max - domain.min
  const stepX = axisStep(axis.length)
  const xOf = index => MARGIN.left + index * stepX
  const yOf = value => MARGIN.top + innerHeight * (1 - (value - domain.min) / span)
  const gridlines = [0, 0.25, 0.5, 0.75, 1].map((share) => {
    const value = domain.min + span * share
    const y = yOf(value)
    const label = kind === 'percent' ? `${Math.round(value * 100)}%` : metricText(value, kind)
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
  const markers = buckets.map((bucket) => {
    const count = bucket.items.length
    const x = xOf(bucket.index)
    const y = MARGIN.top - 13
    const radius = count === 1 ? 4 : count >= 10 ? 8 : 6.5
    const isSelected = selected === bucket.key || bucket.items.some(item => item.id === selected)
    const preview = bucket.items.slice(0, TOOLTIP_PREVIEW)
      .map(item => `[${t(`trend.kind.${item.kind}`)}] ${item.subject}`)
      .join('\n')
    const more = count > TOOLTIP_PREVIEW ? `\n… +${count - TOOLTIP_PREVIEW}` : ''
    const period = bucket.startDay === bucket.endDay ? bucket.startDay : `${bucket.startDay} ~ ${bucket.endDay}`
    return h('g', { key: bucket.key },
      h('line', {
        className: 'trend-marker-line',
        'data-selected': isSelected,
        x1: x,
        x2: x,
        y1: y + radius + 2,
        y2: MARGIN.top + innerHeight,
      }),
      h('circle', {
        className: 'trend-marker-dot',
        'data-kind': bucket.kind,
        'data-count': count,
        'data-selected': isSelected,
        cx: x,
        cy: y,
        r: radius,
      },
      h('title', null, `${period} · ${t('trend.changes.count').replace('{count}', String(count))}\n${preview}${more}`)),
      count > 1 ? h('text', {
        className: 'trend-marker-count',
        x,
        y: y + 2.5,
        textAnchor: 'middle',
        'data-dense': count >= 100,
      }, String(count)) : null,
      h('circle', {
        className: 'trend-marker-hit',
        cx: x,
        cy: y,
        r: Math.max(10, radius + 3),
        onClick: () => onSelect(bucket),
      }),
    )
  })
  return h('svg', {
    className: 'trend-chart',
    viewBox: `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`,
    role: 'img',
  },
  ...gridlines,
  ...dayLabels,
  ...lineSegments,
  ...markers,
  )
}

/**
 * One aggregated ledger row: the bucket's period, per-kind counts, latest
 * subject, and bucket-level delta; expands to the individual change rows.
 * @param {{ bucket: any, expanded: boolean, selected: boolean, selectedChangeId: string | null,
 *   onToggle: () => void, onSelectChange: (id: string) => void, axis: string[], values: (number | null)[],
 *   kind: MetricKind, locale: string, t: (key: string) => string }} props
 */
function ChangeBucket({ bucket, expanded, selected, selectedChangeId, onToggle, onSelectChange, axis, values, kind, locale, t }) {
  const delta = deltaAround(axis, values, bucket.day)
  const count = bucket.items.length
  const latest = bucket.items[0]
  const period = bucket.startDay === bucket.endDay
    ? formatDateTime(latest.at, locale)
    : `${bucket.startDay.slice(5)} ~ ${bucket.endDay.slice(5)}`
  const actionLabel = t(expanded ? 'trend.changes.collapse' : 'trend.changes.expand')
  return h('div', {
    className: 'trend-bucket',
    'data-kind': bucket.kind,
    'data-selected': selected,
    'data-expanded': expanded,
  },
  h('div', {
    className: 'trend-change trend-bucket-head',
    'data-kind': bucket.kind,
    'data-selected': selected,
    onClick: onToggle,
  },
  h('button', {
    className: 'trend-bucket-toggle',
    type: 'button',
    'aria-expanded': expanded,
    'aria-label': actionLabel,
    title: actionLabel,
    onClick: (event) => {
      event.stopPropagation()
      onToggle()
    },
  }, expanded ? '▾' : '▸'),
  h('span', { className: 'trend-bucket-kinds' },
    ...bucket.kinds.map(markerKind => h('span', {
      key: markerKind,
      className: 'trend-change-kind',
      'data-kind': markerKind,
    }, t(`trend.kind.${markerKind}`) + (bucket.items.filter(item => item.kind === markerKind).length > 1
      ? ` ×${bucket.items.filter(item => item.kind === markerKind).length}`
      : ''))),
  ),
  h('span', { className: 'trend-change-at' }, period),
  h('span', { className: 'trend-change-subject', title: latest.detail ?? '' },
    latest.subject,
    count > 1 ? h('span', { className: 'trend-bucket-more' }, ` ${t('trend.changes.more').replace('{count}', String(count - 1))}`) : null,
  ),
  h(DeltaText, { delta, kind, t }),
  ),
  expanded ? h('div', { className: 'trend-bucket-items' },
    ...bucket.items.map((change, index) => h(ChangeItem, {
      key: change.id,
      change,
      index,
      axis,
      values,
      kind,
      selected: selectedChangeId === change.id,
      onSelect: () => onSelectChange(change.id),
      locale,
      t,
    })),
  ) : null,
  )
}

/**
 * One individual change row inside an expanded bucket: what went live, when,
 * its task link, and the selected metric's mean around that exact marker.
 * @param {{ change: any, index: number, axis: string[], values: (number | null)[],
 *   kind: MetricKind, selected: boolean, onSelect: () => void,
 *   locale: string, t: (key: string) => string }} props
 */
function ChangeItem({ change, index, axis, values, kind, selected, onSelect, locale, t }) {
  const delta = deltaAround(axis, values, change.day)
  const hasTask = change.kind === 'task_done' || (typeof change.taskNumber === 'string' && change.taskNumber !== '')
  const taskLink = hasTask
    ? h('span', { className: 'trend-change-task' }, change.taskId && change.taskNumber
      ? `${t('trend.changes.task').replace('{number}', change.taskNumber)} · ${change.taskTitle}`
      : `${t('trend.changes.noTask').replace('{number}', change.taskNumber ?? change.ref)}`)
    : null
  const session = change.sessionId
    ? h('span', { className: 'trend-change-session' },
      typeof change.sessionTitle === 'string' && change.sessionTitle !== '' ? change.sessionTitle : change.sessionId.slice(0, 8))
    : null
  return h('div', {
    className: 'trend-change trend-change-item',
    'data-kind': change.kind,
    'data-selected': selected,
    'data-index': index,
    onClick: onSelect,
  },
  h('span', { className: 'trend-change-kind', 'data-kind': change.kind }, t(`trend.kind.${change.kind}`)),
  h('span', { className: 'trend-change-at' }, formatDateTime(change.at, locale)),
  h('span', { className: 'trend-change-subject', title: change.detail ?? '' }, change.subject),
  taskLink,
  session,
  h(DeltaText, { delta, kind, t }),
  )
}
