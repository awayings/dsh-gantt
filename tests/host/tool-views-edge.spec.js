import { describe, expect, it } from 'vitest'
import {
  renderBriefView,
  renderDayView,
  renderExportView,
  renderHealthView,
  renderTimelineView,
} from '../../src/host/tool-views.js'

/** A report with no windows, tracks, or notes. */
function emptyBrief() {
  return {
    date: '2026-01-01',
    generatedAt: 'now',
    source: 'auto',
    dayKind: 'workday',
    slots: [],
    items: [],
    tracks: [],
    unfilled: [],
    notes: [],
  }
}

/** A health report with empty aggregates. */
function emptyHealth() {
  return {
    generatedAt: 'now',
    days: 30,
    since: 'then',
    tree: {
      total: 0,
      leaves: 0,
      doneWhenCoverage: null,
      maxDepth: 0,
      deepTasks: 0,
      duplicateTitleGroups: 0,
      duplicateTitleTasks: 0,
      kinds: {},
    },
    classification: {
      attempts: 0,
      unique: 0,
      multi: 0,
      reuse: 0,
      empty: 0,
      uniqueRate: null,
      multiRate: null,
      correctionRate: null,
      resolvedRate: null,
      top1Rate: null,
      observedAccuracy: null,
      decisions: {},
    },
    context: {
      calls: 0,
      focus: 0,
      overview: 0,
      drilldown: 0,
      suggest: 0,
      errors: 0,
      unchanged: 0,
      avgCallsPerSession: 0,
      avgDrilldownPerSession: 0,
      drilldownFindRate: null,
    },
    tools: {},
    alerts: [],
    sessions: [],
  }
}

describe('tool-views edge rendering', () => {
  it('renders brief windows, tracks, notes, and their caps', () => {
    const report = emptyBrief()
    report.date = '2026-01-01'
    report.slots = [
      { slot: 'morning', startTime: '', endTime: '', minutes: 0, kind: 'core', blockId: 'b1' },
      { slot: 'daytime', startTime: '09:00', endTime: '10:00', minutes: 60, kind: 'rotation', blockId: 'b2' },
      { slot: 'evening', startTime: '20:00', endTime: '21:00', minutes: 60, kind: 'rotation', blockId: 'b3' },
    ]
    report.items = [{ trackName: 'T', ref: '1', title: 'Task', role: 'core' }]
    report.unfilled = [1]
    report.tracks = Array.from({ length: 21 }, (unused, index) => ({
      role: 'core',
      ref: `T${index}`,
      name: `Track ${index}`,
      picks: index,
      frontier: index % 2 === 0 ? null : { ref: '1.1', title: 'F' },
      next: index % 2 === 0 ? { ref: '1.2', title: 'N' } : null,
    }))
    report.notes = Array.from({ length: 21 }, (unused, index) => `note ${index}`)
    const fake = /** @type {any} */ ({ dailyBrief: () => ({ report, cached: true }) })
    const markdown = renderBriefView(fake, '2026-01-01')
    expect(markdown).toContain('缓存命中')
    expect(markdown).toContain('- --:-- core：T 1 Task')
    expect(markdown).toContain('- 09:00-10:00 未填')
    expect(markdown).toContain('- 20:00-21:00 未填')
    expect(markdown).toContain('frontier')
    expect(markdown).toContain('next')
    expect(markdown).toContain('还有 1 条支线')
    expect(markdown).toContain('还有 1 条备注')
    // The date fallback handles an empty and a non-string value.
    expect(renderBriefView(fake, '')).toContain('缓存命中')
    expect(renderBriefView(fake, undefined)).toContain('缓存命中')
  })

  it('renders day blocks, nodes, integrity, and their caps', () => {
    const blocks = Array.from({ length: 101 }, (unused, index) => ({
      id: `b${index}`,
      planDate: '2026-01-01',
      startTime: index === 0 ? '' : '09:00',
      endTime: index === 0 || index === 1 ? '' : '10:00',
      slot: index === 0 ? '' : 'morning',
      category: index === 0 ? '' : 'A',
      title: `Block ${index}`,
      detail: '',
      landing: index === 0 ? '' : 'L',
      estimate: index === 0 ? '' : '1h',
      inspiration: index === 0 ? '' : 'I',
      status: 'todo',
      notes: index === 0 ? 'note' : '',
      sortOrder: index,
      source: 'schedule',
      sourceRef: '',
    }))
    const bundle = {
      day: { date: '2026-01-01', weekday: 'Thu', dayKind: 'workday', marketOpen: true, label: '', coreGoal: '', source: 'schedule' },
      blocks,
      nodes: [
        { id: 'n1', ref: 'node:1', kind: 'node', title: 'Node empty state', state: '', startDate: '2026-01-01', endDate: '2026-01-02' },
        { id: 'n2', ref: 'node:2', kind: 'node', title: 'Node state', state: 'done', startDate: '2026-01-01', endDate: '2026-01-02' },
      ],
      integrity: [{ code: 'landing-missing', blockId: 'b1' }, { code: 'evening-missing' }],
      brief: emptyBrief(),
      stats: { total: 101, done: 0, inProgress: 0, skipped: 0, remaining: 101 },
      tracks: [],
    }
    const fake = /** @type {any} */ ({ dayPlan: () => bundle })
    const markdown = renderDayView(fake, '2026-01-01')
    expect(markdown).toContain('- 日型：workday · 星期：Thu · 市场开盘：是')
    expect(markdown).toContain('--:--')
    expect(markdown).toContain('备注：note')
    expect(markdown).toContain('还有 1 个计划块')
    expect(markdown).toContain('Node empty state')
    expect(markdown).toContain('Node state（node · done')
    expect(markdown).toContain('landing-missing（b1）')
    expect(markdown).toContain('evening-missing')
    const empty = renderDayView(/** @type {any} */ ({
      dayPlan: () => ({ ...bundle, blocks: [], nodes: [], integrity: [], brief: emptyBrief() }),
    }), '')
    expect(empty).toContain('（无计划块）')
    expect(empty).toContain('（窗口内没有任务）')
    expect(empty).toContain('（无完整性告警）')
    expect(renderDayView(fake, undefined)).toContain('还有 1 个计划块')
  })

  it('renders the export document and its truncation note', () => {
    /** @type {any} */
    let received
    const fake = /** @type {any} */ ({
      contextDocument: (input) => {
        received = input
        return { markdown: 'doc', truncated: true }
      },
    })
    expect(renderExportView(fake, { date: 123, root: 456, limit: 'x' })).toBe('doc\n\n（已按 limit 截断）')
    expect(received).toEqual({ date: '', root: '', limit: 'x' })
    renderExportView(fake, { date: null, root: null, limit: null })
    expect(received).toEqual({ date: undefined, root: undefined, limit: undefined })
    renderExportView(fake, { date: '', root: '', limit: '' })
    expect(received).toEqual({ date: undefined, root: undefined, limit: undefined })
    renderExportView(fake, {})
    expect(received).toEqual({ date: undefined, root: undefined, limit: undefined })
  })

  it('renders health reports with long lists, empty titles, and empty tools', async () => {
    const report = emptyHealth()
    report.tools = Object.fromEntries(Array.from({ length: 21 }, (unused, index) => [`tool${index}`, index]))
    report.alerts = Array.from({ length: 21 }, (unused, index) => ({
      code: `code${index}`,
      severity: 'warn',
      values: index === 0 ? {} : { x: null },
      ...(index === 0 ? {} : { sessionId: index === 1 ? 's1' : '' }),
    }))
    report.sessions = Array.from({ length: 21 }, (unused, index) => ({
      sessionId: index === 0 ? '' : `s${index}`,
      lastActivity: 'now',
      events: index,
      tools: index === 0 ? {} : { gantt_context: index },
    }))
    const fake = /** @type {any} */ ({ healthReport: () => report })
    const markdown = await renderHealthView(fake, { days: 30, titles: null })
    expect(markdown).toContain('（无会话）')
    expect(markdown).toContain('还有 1 个工具')
    expect(markdown).toContain('还有 1 条告警')
    expect(markdown).toContain('还有 1 个会话')
    expect(markdown).toContain('x=—')
    expect(markdown).toContain('s1')
    expect(markdown).toContain('tool20: 20')
  })

  it('renders timeline edge cases: empty axis, empty metrics, and capped changes', async () => {
    const changes = Array.from({ length: 21 }, (unused, index) => ({
      id: `c${index}`,
      kind: index % 2 === 0 ? 'commit' : 'task_done',
      day: '2026-01-01',
      at: '2026-01-01T00:00:00Z',
      ref: `r${index}`,
      subject: `s${index}`,
      sessionId: index === 0 ? '' : index === 1 ? 's1' : undefined,
      taskNumber: index === 2 ? null : index === 3 ? '1.1' : undefined,
    }))
    const emptyReport = {
      generatedAt: 'now',
      days: 90,
      since: 'then',
      series: { days: [], metrics: {} },
      changes,
    }
    const fake = /** @type {any} */ ({ healthTimeline: () => emptyReport })
    const markdown = await renderTimelineView(fake, {
      days: 90,
      titles: null,
      modelUsage: /** @type {any} */ ({ daily: async () => ({}) }),
    })
    expect(markdown).toContain('（暂无指标）')
    expect(markdown).toContain('还有 1 条变更')
    expect(markdown).toContain('· s1')
    expect(markdown).toContain('任务 1.1')

    const recentReport = {
      generatedAt: 'now',
      days: 7,
      since: 'then',
      series: { days: [], metrics: { sessions: [1] } },
      changes: [],
    }
    const recentFake = /** @type {any} */ ({ healthTimeline: () => recentReport })
    const recent = await renderTimelineView(recentFake, { days: 7, titles: null })
    expect(recent).toContain('（暂无指标）')
    expect(recent).toContain('（暂无变更标记）')
  })
})
