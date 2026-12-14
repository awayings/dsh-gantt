import React, { useState } from 'react'
import { formatDateTime } from '../dates.js'
import { useHealthData, useLocale } from '../hooks.js'
import { HealthGlyph } from '../icons.js'
import { CSS } from '../styles/index.js'
import { CSS_HEALTH } from '../styles/health.js'
import { h } from '../dom.js'

/** Selectable report windows, in days. */
const RANGES = [7, 30, 90]

/** Format a 0..1 ratio as a percentage, or an em dash when there is no data. */
function percentText(rate) {
  return typeof rate === 'number' ? `${(rate * 100).toFixed(1)}%` : '—'
}

/** Format a numeric average compactly. */
function numberText(value, digits = 2) {
  if (typeof value !== 'number') return '—'
  const scale = 10 ** digits
  return String(Math.round(value * scale) / scale)
}

/** One metric card. */
function Card({ label, value, hint, tone }) {
  return h('div', { className: 'health-card', 'data-tone': tone ?? '' },
    h('span', { className: 'health-card-label' }, label),
    h('strong', { className: 'health-card-value' }, value),
    hint ? h('span', { className: 'health-card-hint' }, hint) : null,
  )
}

/** A distribution as labelled horizontal bars. */
function Distribution({ title, buckets, total, labelPrefix, t }) {
  return h('div', { className: 'health-dist' },
    h('div', { className: 'health-dist-title' }, title),
    ...['0', '1', '2', '3'].map((key) => {
      const count = buckets[key]
      const share = total > 0 ? count / total : 0
      return h('div', { className: 'health-bar-row', key },
        h('span', null, t(`${labelPrefix}.${key}`)),
        h('div', { className: 'health-bar' }, h('span', { style: { width: `${Math.round(share * 100)}%` } })),
        h('span', { className: 'health-bar-count' }, `${count} · ${percentText(share)}`),
      )
    }),
  )
}

/** Localized text of one alert code with its numeric values filled in. */
export function alertText(alert, t) {
  const values = alert.values ?? {}
  return t(`health.alert.${alert.code}`)
    .replace('{count}', String(values.count ?? 0))
    .replace('{rate}', percentText(values.rate))
    .replace('{base}', percentText(values.base))
    .replace('{avg}', numberText(values.avg))
    .replace('{maxTurn}', String(values.maxTurn ?? 0))
    .replace('{mean}', numberText(values.mean))
}

/** Session display label: title when the host resolved one, else a short id. */
function sessionLabel(session) {
  return typeof session.sessionTitle === 'string' && session.sessionTitle !== ''
    ? session.sessionTitle
    : session.sessionId.slice(0, 8)
}

/** The plugin health monitor page. */
export function HealthPage({ ctx }) {
  const { locale, t } = useLocale(ctx)
  const [days, setDays] = useState(30)
  const { status, data, error, refresh } = useHealthData(days)
  const shell = (...children) => h('div', { className: 'gantt-page health-page' },
    h('style', { key: 'gantt-css' }, CSS),
    h('style', { key: 'health-css' }, CSS_HEALTH),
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
      h('div', { className: 'gantt-empty-title' }, t('health.errorTitle')),
      h('div', { className: 'gantt-empty-body' }, error),
      h('div', { className: 'gantt-empty-actions' },
        h('button', { className: 'gantt-btn gantt-btn-primary', type: 'button', onClick: refresh }, t('error.retry')),
      ),
    ))
  }
  const report = data
  const classification = report.classification
  const context = report.context
  const tree = report.tree
  const alertCount = report.alerts.length
  const tools = Object.entries(report.tools).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  const header = h('header', { className: 'gantt-head' },
    h('div', { className: 'gantt-brand' },
      h('span', { className: 'gantt-brand-mark' }, h(HealthGlyph, { size: 22 })),
      h('div', { className: 'gantt-brand-text' },
        h('h1', { className: 'gantt-title' }, t('health.title')),
        h('p', { className: 'gantt-subtitle' }, t('health.subtitle')),
      ),
    ),
    h('div', { className: 'gantt-actions' },
      h('div', { className: 'gantt-seg', role: 'group', 'aria-label': t('health.rangeLabel') },
        ...RANGES.map(range => h('button', {
          key: range,
          className: 'gantt-seg-btn',
          type: 'button',
          'data-active': days === range,
          onClick: () => setDays(range),
        }, t(`health.range.${range}`))),
      ),
      h('button', { className: 'gantt-btn', type: 'button', onClick: refresh }, t('health.refresh')),
    ),
  )
  const alertsSection = h('section', { className: 'health-section', 'data-section': 'alerts' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('health.alerts.title')),
      h('span', { className: 'health-count', 'data-tone': alertCount > 0 ? 'high' : '' }, String(alertCount)),
      h('span', { className: 'health-section-note' }, t('health.alerts.note')),
    ),
    alertCount === 0
      ? h('div', { className: 'health-empty' }, t('health.alerts.empty'))
      : h('div', { className: 'health-alerts' },
        ...report.alerts.map((alert, index) => h('div', {
          key: `${alert.sessionId}-${alert.code}-${index}`,
          className: 'health-alert',
          'data-severity': alert.severity,
          'data-code': alert.code,
        },
        h('span', { className: 'health-badge', 'data-severity': alert.severity },
          t(`health.severity.${alert.severity}`)),
        h('span', { className: 'health-alert-session' }, sessionLabel(alert)),
        h('span', { className: 'health-alert-text' }, alertText(alert, t)),
        )),
      ),
  )
  const classificationSection = h('section', { className: 'health-section', 'data-section': 'classification' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('health.classification.title')),
      h('span', { className: 'health-section-note' }, t('health.classification.note')),
    ),
    h('div', { className: 'health-cards' },
      h(Card, { label: t('health.classification.attempts'), value: String(classification.attempts) }),
      h(Card, {
        label: t('health.classification.unique'),
        value: percentText(classification.uniqueRate),
        hint: `${classification.unique} / ${classification.attempts}`,
      }),
      h(Card, {
        label: t('health.classification.multi'),
        value: percentText(classification.multiRate),
        hint: `${classification.multi} / ${classification.attempts}`,
        tone: typeof classification.multiRate === 'number' && classification.multiRate >= 0.6 ? 'high' : '',
      }),
      h(Card, { label: t('health.classification.avgCandidates'), value: numberText(classification.avgCandidates) }),
      h(Card, {
        label: t('health.classification.observedAccuracy'),
        value: percentText(classification.observedAccuracy),
        hint: t('health.classification.observedAccuracyHint'),
      }),
      h(Card, { label: t('health.classification.correctionRate'), value: percentText(classification.correctionRate) }),
      h(Card, { label: t('health.classification.reuse'), value: String(classification.reuse) }),
      h(Card, { label: t('health.classification.empty'), value: String(classification.empty) }),
    ),
    h('div', { className: 'health-split' },
      h(Distribution, {
        title: t('health.classification.distribution'),
        buckets: classification.candidates,
        total: classification.attempts,
        labelPrefix: 'health.classification.targets',
        t,
      }),
      h('div', { className: 'health-subsection' },
        h('div', { className: 'health-dist-title' }, t('health.classification.secondPass')),
        h('div', { className: 'health-kv-grid' },
          h('span', null, t('health.classification.resolved')),
          h('b', null, `${classification.resolved} · ${percentText(classification.resolvedRate)}`),
          h('span', null, t('health.classification.candidateHit')),
          h('b', null, `${classification.covered} · ${percentText(classification.candidateHitRate)}`),
          h('span', null, t('health.classification.top1')),
          h('b', null, `${classification.top1} · ${percentText(classification.top1Rate)}`),
          h('span', null, t('health.classification.unresolved')),
          h('b', null, String(classification.unresolved)),
          h('span', null, t('health.classification.advice')),
          h('b', null, `${classification.advice.total} (${classification.advice.unique} / ${classification.advice.multi})`),
        ),
      ),
    ),
  )
  const contextSection = h('section', { className: 'health-section', 'data-section': 'context' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('health.context.title')),
      h('span', { className: 'health-section-note' }, t('health.context.note')),
    ),
    h('div', { className: 'health-cards' },
      h(Card, { label: t('health.context.calls'), value: String(context.calls) }),
      h(Card, { label: t('health.context.focus'), value: String(context.focus) }),
      h(Card, { label: t('health.context.overview'), value: String(context.overview) }),
      h(Card, { label: t('health.context.drilldown'), value: String(context.drilldown) }),
      h(Card, { label: t('health.context.suggest'), value: String(context.suggest) }),
      h(Card, { label: t('health.context.unchanged'), value: String(context.unchanged) }),
      h(Card, { label: t('health.context.errors'), value: String(context.errors) }),
      h(Card, { label: t('health.context.emptyDrilldown'), value: String(context.emptyDrilldown) }),
    ),
    h('div', { className: 'health-split' },
      h(Distribution, {
        title: t('health.context.turnDistribution'),
        buckets: context.turnBuckets,
        total: context.turns,
        labelPrefix: 'health.context.traversals',
        t,
      }),
      h('div', { className: 'health-subsection' },
        h('div', { className: 'health-dist-title' }, t('health.context.efficiency')),
        h('div', { className: 'health-kv-grid' },
          h('span', null, t('health.context.focusSessions')),
          h('b', null, String(context.focusSessions)),
          h('span', null, t('health.context.focusOnlyRate')),
          h('b', null, `${context.focusOnlySessions} · ${percentText(context.focusOnlySessionRate)}`),
          h('span', null, t('health.context.traversalRate')),
          h('b', null, `${context.traversalSessions} · ${percentText(context.traversalSessionRate)}`),
          h('span', null, t('health.context.avgCalls')),
          h('b', null, numberText(context.avgCallsPerSession)),
          h('span', null, t('health.context.avgDrilldown')),
          h('b', null, numberText(context.avgDrilldownPerSession)),
          h('span', null, t('health.context.maxTurn')),
          h('b', null, String(context.maxDrilldownsPerTurn)),
          h('span', null, t('health.context.findRate')),
          h('b', null, percentText(context.drilldownFindRate)),
        ),
      ),
    ),
    h('div', { className: 'health-subsection' },
      h('div', { className: 'health-dist-title' }, t('health.context.tools')),
      tools.length === 0
        ? h('div', { className: 'health-empty' }, t('health.context.noTools'))
        : h('div', { className: 'health-tool-list' },
          ...tools.map(([tool, count]) => h('span', { className: 'health-tool', key: tool },
            h('span', { className: 'health-tool-name' }, tool),
            h('b', null, String(count)),
          )),
        ),
    ),
  )
  const treeSection = h('section', { className: 'health-section', 'data-section': 'tree' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('health.tree.title')),
      h('span', { className: 'health-section-note' }, t('health.tree.note')),
    ),
    h('div', { className: 'health-cards' },
      h(Card, { label: t('health.tree.total'), value: String(tree.total) }),
      h(Card, { label: t('health.tree.leaves'), value: String(tree.leaves) }),
      h(Card, {
        label: t('health.tree.doneWhenCoverage'),
        value: percentText(tree.doneWhenCoverage),
        hint: `${tree.leavesWithDoneWhen} / ${tree.leaves}`,
      }),
      h(Card, { label: t('health.tree.maxDepth'), value: String(tree.maxDepth) }),
      h(Card, {
        label: t('health.tree.deepTasks'),
        value: String(tree.deepTasks),
        tone: tree.deepTasks > 0 ? 'warn' : '',
      }),
      h(Card, { label: t('health.tree.duplicateGroups'), value: String(tree.duplicateTitleGroups) }),
      h(Card, { label: t('health.tree.duplicateTasks'), value: String(tree.duplicateTitleTasks) }),
    ),
  )
  const sessionsSection = h('section', { className: 'health-section', 'data-section': 'sessions' },
    h('div', { className: 'health-section-head' },
      h('h2', { className: 'health-section-title' }, t('health.sessions.title')),
      h('span', { className: 'health-section-note' }, t('health.sessions.note')),
    ),
    report.sessions.length === 0
      ? h('div', { className: 'health-empty' }, t('health.sessions.empty'))
      : h('div', { className: 'health-table-wrap' },
        h('table', { className: 'health-table' },
          h('thead', null, h('tr', null,
            h('th', null, t('health.sessions.session')),
            h('th', null, t('health.sessions.attempts')),
            h('th', null, t('health.sessions.unique')),
            h('th', null, t('health.sessions.multi')),
            h('th', null, t('health.sessions.avgCandidates')),
            h('th', null, t('health.sessions.resolved')),
            h('th', null, t('health.sessions.contextCalls')),
            h('th', null, t('health.sessions.focus')),
            h('th', null, t('health.sessions.drilldown')),
            h('th', null, t('health.sessions.maxTurn')),
            h('th', null, t('health.sessions.alerts')),
          )),
          h('tbody', null, ...report.sessions.map(session => h('tr', {
            key: session.sessionId,
            'data-session': session.sessionId,
            'data-alerts': session.alerts.length,
          },
          h('td', { title: session.sessionId },
            h('span', { className: 'health-session-title' }, sessionLabel(session)),
            h('span', { className: 'health-session-id' }, ` ${session.sessionId.slice(0, 8)}`),
          ),
          h('td', null, String(session.classification.attempts)),
          h('td', null, percentText(session.classification.uniqueRate)),
          h('td', null, `${session.classification.multi} · ${percentText(session.classification.multiRate)}`),
          h('td', null, numberText(session.classification.avgCandidates)),
          h('td', null, `${session.classification.resolved} / ${session.classification.covered}`),
          h('td', null, String(session.context.calls)),
          h('td', null, String(session.context.focus)),
          h('td', null, String(session.context.drilldown)),
          h('td', null, String(session.context.maxDrilldownsPerTurn)),
          h('td', null, String(session.alerts.length)),
          )),
          ),
        ),
      ),
  )
  return shell(
    header,
    h('div', { className: 'health-body' },
      error !== null ? h('div', { className: 'gantt-banner' },
        h('span', null, `${t('health.errorTitle')}: ${error}`),
        h('button', { className: 'gantt-btn', type: 'button', onClick: refresh }, t('error.retry')),
      ) : null,
      h('div', { className: 'health-meta' },
        h('span', null, `${t('health.window')}: ${report.days} ${t('health.days')}`),
        h('span', null, `${t('health.generated')}: ${formatDateTime(report.generatedAt, locale)}`),
      ),
      alertsSection,
      classificationSection,
      contextSection,
      treeSection,
      sessionsSection,
    ),
  )
}
