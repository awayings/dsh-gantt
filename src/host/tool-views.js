// Read-side renderers for the assistant tools: the focused context document,
// landing advice, and the daily-plan / health read models exposed through
// gantt_context views. Keeping them out of tools.js keeps both files under the
// repository's source-size limit.

import { GanttError } from './errors.js'
import { agentNameMap } from './store/agents.js'
import { flattenTree, todayIso } from './tree.js'
import { findFocus, renderFocusChain, renderFocusDetail, renderTrajectory, STATUS_LABELS } from './tree/chain.js'

/** @typedef {import('./store.js').GanttStore} GanttStore */
/** @typedef {import('./tree/classify.js').LandingDecision} LandingDecision */
/** @typedef {import('./tree/classify.js').LandingEmpty} LandingEmpty */
/** Rendered landing labels of one call: point number or ref, ancestor chain,
 * and title, by internal id.
 * @typedef {object} LandingLabels
 * @property {(id: string) => string} labelOf
 * @property {(id: string) => string} chainOf
 * @property {(id: string) => string} titleOf
 * @property {(id: string) => any} nodeOf */

/** Bounded row counts for the view renderers. */
const MAX_VIEW_ROWS = 100
const MAX_TRACK_ROWS = 20
const MAX_NOTE_ROWS = 20
const MAX_CHANGE_ROWS = 20
const MAX_SESSION_ROWS = 20
const MAX_ALERT_ROWS = 20
const MAX_TOOL_ROWS = 20

/** Character budgets (code points) for the compact task context appended to a
 * non-decisive landing suggestion: each candidate block and the whole section. */
export const CANDIDATE_CONTEXT_CHARS = 800
export const CANDIDATE_CONTEXT_TOTAL_CHARS = 2400
/** Description excerpt and child-title rows per candidate. */
const CANDIDATE_DESCRIPTION_CHARS = 160
const CANDIDATE_CHILD_TITLES = 3

/** @param {any} node @returns {string} */
function taskLabel(node) {
  return node.ref === '' ? node.number : node.ref
}

/**
 * The agents' display names by id, so a task's operator renders as a name
 * rather than a uuid.
 * @param {GanttStore} store
 * @returns {Map<string, string>}
 */
function agentNamesOf(store) {
  return agentNameMap(store.listAgents({ limit: 100 }))
}

/**
 * @param {GanttStore} store
 * @param {unknown} sessionId
 * @param {import('./session-titles.js').SessionTitles | null} titles
 * @returns {Promise<string>}
 */
export async function contextMarkdown(store, sessionId, titles) {
  const snapshot = store.snapshot()
  const tasks = snapshot.tasks
  const focus = findFocus(tasks, typeof sessionId === 'string' && sessionId !== '' ? store.focusOf(sessionId) : null)
  const stats = snapshot.stats
  const lines = [
    `# 甘特图任务上下文（今天 ${snapshot.today}）`,
    `- 任务总数：${stats.total}，进行中 ${stats.inProgress}，已完成 ${stats.done}，逾期 ${stats.overdue}`,
  ]
  if (focus !== null) {
    lines.push('', ...renderFocusChain(tasks, focus), ...renderFocusDetail(tasks, focus, agentNamesOf(store)), '', '## 任务轨迹（会话与轮次）')
    const events = store.trajectory({ taskId: focus.id, limit: 8 })
    const resolved = titles === null ? new Map() : await titles.resolve(events.map(event => event.sessionId))
    lines.push(...(events.length === 0 ? ['（暂无会话记录）'] : renderTrajectory(events, resolved)))
  } else {
    lines.push(
      '',
      '## 当前会话没有聚焦任务',
      '用户可以在右侧甘特图面板点选一个任务来聚焦，也可以直接说出任务标题或点号 id。下面是第一层概览（每条支线连同子任务数与进行中/逾期统计）；传 id 参数可按父任务逐层下钻：',
      '',
      store.treeOverview().markdown,
    )
  }
  return lines.join('\n')
}

/**
 * The landing advice block rendered by the gantt_suggest_landing tool.
 * @param {GanttStore} store
 * @param {LandingDecision | LandingEmpty} decision
 * @returns {string[]}
 */
export function landingAdviceLines(store, decision) {
  if (decision.decision === 'empty') return ['- 任务树为空，无法判定落点。']
  const labels = landingLabels(store)
  const attach = decision.attachId
  if (decision.decision === 'reuse') {
    return [`- 近重复：${labels.labelOf(/** @type {string} */ (attach))} ${labels.titleOf(/** @type {string} */ (attach))} 已覆盖此工作（${decision.reason}），用 gantt_update_task 只传 summary 与 id=${labels.labelOf(/** @type {string} */ (attach))} 记录到它，或改标题。`]
  }
  if (['ambiguous', 'line', 'orphan'].includes(decision.decision)) {
    const candidates = landingCandidateLines(decision, labels)
    return [`- ${decision.decision === 'orphan' ? '无强归属' : '无法唯一判定'}（${decision.reason}）：`, ...candidates.map(line => `- ${line}`)]
  }
  const asChild = decision.decision === 'child'
  return [
    `- 判定：${asChild ? `挂到 ${labels.labelOf(/** @type {string} */ (attach))} ${labels.titleOf(/** @type {string} */ (attach))} 下作为其子任务` : `挂到 ${labels.labelOf(/** @type {string} */ (attach))} ${labels.titleOf(/** @type {string} */ (attach))} 下与 ${labels.labelOf(decision.scores.best.id)} 并列`}${decision.decisive ? '' : '（建议，需确认）'}（${decision.reason}）。`,
    ...landingCandidateLines(decision, labels).map(line => `- 备选 ${line}`),
  ]
}

/**
 * Rendered landing labels and ancestor chains for one call: a single flatten
 * pass over the tree.
 * @param {GanttStore} store
 * @returns {LandingLabels}
 */
export function landingLabels(store) {
  const byId = new Map(flattenTree(store.tree()).map(node => [node.id, node]))
  /** @param {string} id @returns {string} */
  const labelOf = id => taskLabel(/** @type {any} */ (byId.get(id)))
  /** @param {string} id @returns {string} */
  const titleOf = id => /** @type {any} */ (byId.get(id)).title
  /** @param {string} id @returns {any} */
  const nodeOf = id => byId.get(id)
  /** @param {string} id @returns {string} */
  const chainOf = (id) => {
    /** @type {string[]} */
    const titles = []
    /** @type {string | null} */
    let parentId = byId.get(id)?.parentId ?? null
    while (parentId !== null) {
      const node = /** @type {any} */ (byId.get(parentId))
      titles.unshift(`${taskLabel(node)} ${node.title}`)
      parentId = node.parentId
    }
    return titles.join(' → ')
  }
  return { labelOf, chainOf, titleOf, nodeOf }
}

/**
 * The ≤3 candidate lines of a landing the classifier refuses to write on its
 * own, each naming the exact re-call shape.
 * @param {LandingDecision} decision
 * @param {LandingLabels} labels
 * @returns {string[]}
 */
export function landingCandidateLines(decision, labels) {
  const markers = ['①', '②', '③']
  return decision.candidates.map((candidate, index) => {
    const label = labels.labelOf(candidate.id)
    const chain = labels.chainOf(candidate.id)
    const where = chain === '' ? '' : `（${chain}）`
    const shape = candidate.as === 'child'
      ? `作为其子任务 → gantt_create_task 传 parent=${label}`
      : `与 ${labels.labelOf(/** @type {string} */ (candidate.siblingOfId))} 并列 → gantt_create_task 传 id=${labels.labelOf(/** @type {string} */ (candidate.siblingOfId))}`
    return `${markers[index]} ${label} ${labels.titleOf(candidate.id)}${where}（分数 ${candidate.score.toFixed(2)}）— ${shape}`
  })
}

/** @param {string} text @returns {number} */
function charCount(text) {
  return [...text].length
}

/** Keep the leading `limit` code points. @param {string} text @param {number} limit @returns {string} */
function clipChars(text, limit) {
  return [...text].slice(0, Math.max(0, limit)).join('')
}

/** Truncate one candidate block and append the explicit full-detail hint,
 * keeping the whole result within `limit` code points.
 * @param {string} text
 * @param {number} limit
 * @param {string} hint
 * @returns {string} */
function truncateWithHint(text, limit, hint) {
  if (charCount(text) <= limit) return text
  const hintChars = [...hint]
  if (hintChars.length >= limit) return hintChars.slice(0, limit).join('')
  return `${clipChars(text, limit - hintChars.length).trimEnd()}${hint}`
}

/** One-line excerpt that never breaks markdown structure.
 * @param {unknown} value
 * @param {number} limit
 * @returns {string} */
function excerptText(value, limit) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  const chars = [...text]
  if (chars.length <= limit) return text
  return `${chars.slice(0, limit).join('')}…`
}

/**
 * The compact context of one candidate task: label/title, ancestor chain,
 * status/progress/dates, completion standard, description excerpt, direct
 * children, and recent trajectory. It reuses the same labels and trajectory
 * renderer as the focus context.
 * @param {GanttStore} store
 * @param {import('./tree/classify.js').LandingCandidate} candidate
 * @param {LandingLabels} labels
 * @param {number} index
 * @returns {string}
 */
function candidateContextBlock(store, candidate, labels, index) {
  const node = labels.nodeOf(candidate.id)
  const markers = ['①', '②', '③']
  const marker = markers[index] ?? `${index + 1}.`
  const label = labels.labelOf(candidate.id)
  const lines = [`### ${marker} ${label} ${node.title}`]
  const chain = labels.chainOf(candidate.id)
  lines.push(`- 祖先链路：${chain === '' ? '（顶层）' : chain}`)
  lines.push(`- 状态：${STATUS_LABELS[node.status] ?? node.status} · 进度 ${node.progress}% · 起止 ${node.startDate}~${node.endDate}`)
  lines.push(`- 完成标准：${node.doneWhen === '' ? '（未填写）' : node.doneWhen}`)
  const description = excerptText(node.description, CANDIDATE_DESCRIPTION_CHARS)
  if (description !== '') lines.push(`- 描述：${description}`)
  const children = Array.isArray(node.children) ? node.children : []
  if (children.length === 0) {
    lines.push('- 直接子任务：无')
  } else {
    const shown = children.slice(0, CANDIDATE_CHILD_TITLES).map((/** @type {any} */ child) => `${child.ref === '' ? child.number : child.ref} ${child.title}`)
    const more = children.length > CANDIDATE_CHILD_TITLES ? ` 等 ${children.length} 个` : ''
    lines.push(`- 直接子任务：${children.length} 个（${shown.join('、')}${more}）`)
  }
  const events = store.trajectory({ taskId: candidate.id, limit: 2 })
  if (events.length > 0) {
    lines.push('- 最近轨迹：')
    for (const eventLine of renderTrajectory(events, null)) lines.push(`  ${eventLine}`)
  }
  return lines.join('\n')
}

/**
 * Bounded compact contexts for the candidates of a non-decisive landing
 * suggestion. Decisive results, empty trees, and candidate-less decisions
 * render nothing; the section itself stays within
 * `CANDIDATE_CONTEXT_TOTAL_CHARS`, and each candidate within
 * `CANDIDATE_CONTEXT_CHARS`. A truncated block names its id and points at
 * `gantt_context { id }` for the full detail.
 * @param {GanttStore} store
 * @param {LandingDecision | LandingEmpty} decision
 * @returns {string[]}
 */
export function landingCandidateContextLines(store, decision) {
  if (decision.decision === 'empty' || decision.decisive || decision.candidates.length === 0) return []
  const labels = landingLabels(store)
  const header = '## 候选任务上下文'
  const lines = [header]
  let used = charCount(header)
  for (const [index, candidate] of decision.candidates.entries()) {
    const remaining = CANDIDATE_CONTEXT_TOTAL_CHARS - used - 1
    if (remaining <= 0) break
    const label = labels.labelOf(candidate.id)
    const hint = `…（已截断；用 gantt_context 传 id=${label} 查看完整详情）`
    const block = candidateContextBlock(store, candidate, labels, index)
    const allowed = Math.min(CANDIDATE_CONTEXT_CHARS, remaining)
    const text = truncateWithHint(block, allowed, hint)
    lines.push(text)
    used += 1 + charCount(text)
  }
  return lines
}

/** @param {unknown} value @returns {string} */
function textOf(value) {
  return typeof value === 'string' ? value : ''
}

/** @param {number | null | undefined} value @returns {string} */
function rateText(value) {
  return value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`
}

/** @param {string} key @param {number | null | undefined} value @returns {string} */
function metricText(key, value) {
  if (value === null || value === undefined) return '—'
  if (key.endsWith('Rate')) return `${(value * 100).toFixed(1)}%`
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

/**
 * The brief window lines shared by the brief and day-plan views.
 * @param {any} report
 * @returns {string[]}
 */
function briefWindowLines(report) {
  if (report.slots.length === 0) return ['（该日没有计划窗口。）']
  /** @type {string[]} */
  const lines = []
  let itemIndex = 0
  report.slots.forEach((/** @type {any} */ window, /** @type {number} */ index) => {
    const time = window.startTime === '' || window.endTime === '' ? '--:--' : `${window.startTime}-${window.endTime}`
    if (report.unfilled.includes(index)) {
      lines.push(`- ${time} 未填`)
      return
    }
    const item = report.items[itemIndex]
    itemIndex += 1
    if (item === undefined) {
      lines.push(`- ${time} 未填`)
      return
    }
    const detail = [item.trackName, item.ref, item.title].filter(part => part !== '').join(' ')
    lines.push(`- ${time} ${item.role}：${detail}`)
  })
  return lines
}

/**
 * Render the daily 该动 brief for one date.
 * @param {GanttStore} store
 * @param {unknown} date
 * @returns {string}
 */
export function renderBriefView(store, date) {
  const result = store.dailyBrief(typeof date === 'string' && date !== '' ? date : todayIso())
  const report = result.report
  const filled = report.slots.length - report.unfilled.length
  /** @type {string[]} */
  const lines = [
    `# 每日简报（${report.date}）`,
    `- 生成时间：${report.generatedAt} · 来源：${report.source} · 日型：${report.dayKind}${result.cached ? ' · 缓存命中' : ''}`,
    `- 窗口：${filled}/${report.slots.length} 已填`,
    '',
    '## 窗口',
    ...briefWindowLines(report),
  ]
  if (report.tracks.length > 0) {
    lines.push('', '## 支线')
    for (const track of report.tracks.slice(0, MAX_TRACK_ROWS)) {
      const parts = [`[${track.role}]`, track.ref, track.name, `picks ${track.picks}`].filter(part => part !== '')
      const frontier = track.frontier === null ? '' : ` · frontier ${track.frontier.ref} ${track.frontier.title}`
      const next = track.next === null ? '' : ` · next ${track.next.ref} ${track.next.title}`
      lines.push(`- ${parts.join(' ')}${frontier}${next}`)
    }
    if (report.tracks.length > MAX_TRACK_ROWS) lines.push(`- … 还有 ${report.tracks.length - MAX_TRACK_ROWS} 条支线`)
  }
  if (report.notes.length > 0) {
    lines.push('', '## 备注')
    for (const note of report.notes.slice(0, MAX_NOTE_ROWS)) lines.push(`- ${note}`)
    if (report.notes.length > MAX_NOTE_ROWS) lines.push(`- … 还有 ${report.notes.length - MAX_NOTE_ROWS} 条备注`)
  }
  return lines.join('\n')
}

/**
 * Render one day plan bundle, including its plan blocks, task window, integrity
 * warnings, and brief windows.
 * @param {GanttStore} store
 * @param {unknown} date
 * @returns {string}
 */
export function renderDayView(store, date) {
  const bundle = store.dayPlan(typeof date === 'string' && date !== '' ? date : todayIso())
  const day = bundle.day
  /** @type {string[]} */
  const lines = [`# 日计划（${bundle.brief.date}）`]
  if (day === null) {
    lines.push('- 没有 day_plans 记录（未计划日）')
  } else {
    lines.push(`- 日型：${day.dayKind} · 星期：${day.weekday} · 市场开盘：${day.marketOpen ? '是' : '否'}`)
    if (day.label !== '') lines.push(`- 标签：${day.label}`)
    if (day.coreGoal !== '') lines.push(`- 核心目标：${day.coreGoal}`)
  }
  lines.push(`- 计划块：${bundle.stats.total}（完成 ${bundle.stats.done}，进行中 ${bundle.stats.inProgress}，跳过 ${bundle.stats.skipped}，剩余 ${bundle.stats.remaining}）`)
  lines.push('', '## 计划块')
  if (bundle.blocks.length === 0) lines.push('（无计划块）')
  for (const block of bundle.blocks.slice(0, MAX_VIEW_ROWS)) {
    const time = block.startTime === '' || block.endTime === '' ? '--:--' : `${block.startTime}-${block.endTime}`
    const meta = [block.slot, block.category, block.landing, block.estimate, block.inspiration]
      .filter(part => part !== '')
      .join(' · ')
    const notes = block.notes === '' ? '' : ` · 备注：${block.notes}`
    lines.push(`- [${block.status}] ${time} ${block.title}（${block.id}）${meta === '' ? '' : ` · ${meta}`}${notes}`)
  }
  if (bundle.blocks.length > MAX_VIEW_ROWS) lines.push(`- … 还有 ${bundle.blocks.length - MAX_VIEW_ROWS} 个计划块`)
  lines.push('', '## 任务窗口')
  if (bundle.nodes.length === 0) lines.push('（窗口内没有任务）')
  for (const node of bundle.nodes) {
    const state = node.state === '' ? '' : ` · ${node.state}`
    lines.push(`- ${node.ref} ${node.title}（${node.kind}${state} · ${node.startDate} → ${node.endDate}）`)
  }
  lines.push('', '## 完整性')
  if (bundle.integrity.length === 0) lines.push('（无完整性告警）')
  for (const item of bundle.integrity) {
    lines.push(`- ${item.code}${item.blockId === undefined ? '' : `（${item.blockId}）`}`)
  }
  lines.push('', '## 今日窗口', ...briefWindowLines(bundle.brief))
  return lines.join('\n')
}

/**
 * Render the stable context export document (tree plus one day plan).
 * @param {GanttStore} store
 * @param {{ date?: unknown, root?: unknown, limit?: unknown }} args
 * @returns {string}
 */
export function renderExportView(store, args) {
  const result = store.contextDocument({
    date: args.date === undefined || args.date === null || args.date === '' ? undefined : textOf(args.date),
    root: args.root === undefined || args.root === null || args.root === '' ? undefined : textOf(args.root),
    limit: args.limit === undefined || args.limit === null || args.limit === '' ? undefined : /** @type {number} */ (args.limit),
  })
  return result.truncated ? `${result.markdown}\n\n（已按 limit 截断）` : result.markdown
}

/** Validate the optional day count against the HTTP routes' range.
 * @param {unknown} value @param {number} fallback @returns {number}
 */
function viewDays(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 365) {
    throw new GanttError('days must be an integer between 1 and 365')
  }
  return value
}

/**
 * Render the plugin usage health report.
 * @param {GanttStore} store
 * @param {{ days?: unknown, titles?: import('./session-titles.js').SessionTitles | null }} options
 * @returns {Promise<string>}
 */
export async function renderHealthView(store, options) {
  const days = viewDays(options.days, 30)
  const report = store.healthReport({ days })
  const titles = options.titles ?? null
  const resolved = titles === null
    ? new Map()
    : await titles.resolve(report.sessions.map((/** @type {any} */ session) => session.sessionId))
  const sessionLabel = (/** @type {string} */ sessionId) => {
    const title = resolved.get(sessionId) ?? ''
    if (sessionId === '') return '（无会话）'
    return title === '' ? sessionId : `${title}（${sessionId}）`
  }
  const tree = report.tree
  const classification = report.classification
  const context = report.context
  /** @type {string[]} */
  const lines = [
    `# 甘特图使用健康（近 ${report.days} 天）`,
    `- 生成时间：${report.generatedAt} · 统计起点：${report.since}`,
    '',
    '## 任务树',
    `- 任务总数：${tree.total} · 叶子 ${tree.leaves} · 完成标准覆盖 ${rateText(tree.doneWhenCoverage)} · 最大深度 ${tree.maxDepth} · 深层任务 ${tree.deepTasks}`,
    `- 重复标题：${tree.duplicateTitleGroups} 组 / ${tree.duplicateTitleTasks} 个任务 · 类型：${Object.entries(tree.kinds).map(([kind, count]) => `${kind}=${count}`).join(' ')}`,
    '',
    '## 落点判定',
    `- 尝试 ${classification.attempts} · 唯一 ${classification.unique} · 并列 ${classification.multi} · 近重复 ${classification.reuse} · 空树 ${classification.empty}`,
    `- 唯一率 ${rateText(classification.uniqueRate)} · 并列率 ${rateText(classification.multiRate)} · 纠错率 ${rateText(classification.correctionRate)} · 解决率 ${rateText(classification.resolvedRate)} · Top1 率 ${rateText(classification.top1Rate)} · 观测准确率 ${rateText(classification.observedAccuracy)}`,
    `- 判定分布：${Object.entries(classification.decisions).map(([key, value]) => `${key}=${value}`).join(' ')}`,
    '',
    '## 上下文加载',
    `- 调用 ${context.calls}（聚焦 ${context.focus} · 概览 ${context.overview} · 下钻 ${context.drilldown} · 建议 ${context.suggest} · 错误 ${context.errors} · 未变化 ${context.unchanged}）`,
    `- 平均每次会话 ${context.avgCallsPerSession.toFixed(2)} 次 · 下钻 ${context.avgDrilldownPerSession.toFixed(2)} 次 · 下钻命中率 ${rateText(context.drilldownFindRate)}`,
    '',
    '## 工具调用',
  ]
  const tools = Object.entries(report.tools).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  if (tools.length === 0) lines.push('（暂无工具调用）')
  for (const [name, count] of tools.slice(0, MAX_TOOL_ROWS)) lines.push(`- ${name}: ${count}`)
  if (tools.length > MAX_TOOL_ROWS) lines.push(`- … 还有 ${tools.length - MAX_TOOL_ROWS} 个工具`)
  lines.push('', `## 告警（${report.alerts.length}）`)
  if (report.alerts.length === 0) lines.push('（无告警）')
  for (const alert of report.alerts.slice(0, MAX_ALERT_ROWS)) {
    const values = Object.entries(alert.values).map(([key, value]) => `${key}=${value === null ? '—' : value}`).join(', ')
    lines.push(`- [${alert.severity}] ${alert.code} · ${sessionLabel(alert.sessionId ?? '')}${values === '' ? '' : ` · ${values}`}`)
  }
  if (report.alerts.length > MAX_ALERT_ROWS) lines.push(`- … 还有 ${report.alerts.length - MAX_ALERT_ROWS} 条告警`)
  lines.push('', `## 会话（最近 ${Math.min(report.sessions.length, MAX_SESSION_ROWS)} / ${report.sessions.length}）`)
  if (report.sessions.length === 0) lines.push('（暂无会话）')
  for (const session of report.sessions.slice(0, MAX_SESSION_ROWS)) {
    const sessionTools = Object.entries(session.tools)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, 5)
      .map(([name, count]) => `${name}:${count}`).join(' ')
    lines.push(`- ${sessionLabel(session.sessionId)} · 事件 ${session.events} · 最近 ${session.lastActivity}${sessionTools === '' ? '' : ` · ${sessionTools}`}`)
  }
  if (report.sessions.length > MAX_SESSION_ROWS) lines.push(`- … 还有 ${report.sessions.length - MAX_SESSION_ROWS} 个会话`)
  return lines.join('\n')
}

/**
 * Render the health metric timeline: a recent-day table, the latest values of
 * every metric, and the change markers.
 * @param {GanttStore} store
 * @param {{ days?: unknown, titles?: import('./session-titles.js').SessionTitles | null,
 * modelUsage?: import('./model-usage.js').ModelUsageScanner }} options
 * @returns {Promise<string>}
 */
export async function renderTimelineView(store, options) {
  const days = viewDays(options.days, 90)
  const modelUsage = options.modelUsage
  const usage = modelUsage === undefined ? undefined : await modelUsage.daily()
  const recall = modelUsage !== undefined && typeof modelUsage.recall === 'function' ? await modelUsage.recall() : undefined
  const report = store.healthTimeline({ days, modelUsage: usage, recallUsage: recall })
  const titles = options.titles ?? null
  const sessionIds = [...new Set(report.changes.map((/** @type {any} */ change) => change.sessionId ?? '').filter((/** @type {string} */ id) => id !== ''))]
  const resolved = titles === null ? new Map() : await titles.resolve(sessionIds)
  const axis = report.series.days
  const metrics = report.series.metrics
  const recentDays = axis.slice(-7)
  const recentKeys = [
    'sessions', 'attempts', 'uniqueRate', 'multiRate', 'corrections', 'calls', 'focus', 'drilldown',
    'treeTotal', 'doneWhenCoverage', 'completionEvidenceRate', 'missedFollowups',
  ].filter(key => Array.isArray(metrics[key]))
  /** @type {string[]} */
  const lines = [
    `# 健康指标时序（近 ${report.days} 天）`,
    `- 生成时间：${report.generatedAt} · 区间：${axis[0] ?? '—'} → ${axis.at(-1) ?? '—'}`,
    '',
    '## 最近 7 天',
  ]
  if (recentKeys.length === 0 || recentDays.length === 0) {
    lines.push('（暂无指标）')
  } else {
    lines.push(`| 指标 | ${recentDays.join(' | ')} |`)
    lines.push(`| --- | ${recentDays.map(() => '---').join(' | ')} |`)
    for (const key of recentKeys) {
      const values = recentDays.map((/** @type {string} */ day) => metricText(key, metrics[key][axis.indexOf(day)]))
      lines.push(`| ${key} | ${values.join(' | ')} |`)
    }
  }
  lines.push('', `## 最新值（${axis.at(-1) ?? '—'}）`)
  const latestIndex = axis.length - 1
  const keys = Object.keys(metrics).sort()
  if (keys.length === 0) lines.push('（暂无指标）')
  for (const key of keys) {
    lines.push(`- ${key}: ${latestIndex >= 0 ? metricText(key, metrics[key][latestIndex]) : '—'}`)
  }
  lines.push('', `## 变更标记（最近 ${Math.min(report.changes.length, MAX_CHANGE_ROWS)} / ${report.changes.length}）`)
  if (report.changes.length === 0) lines.push('（暂无变更标记）')
  for (const change of report.changes.slice(0, MAX_CHANGE_ROWS)) {
    const session = change.sessionId === undefined || change.sessionId === '' ? '' : ` · ${resolved.get(change.sessionId) ?? change.sessionId}`
    const subject = textOf(change.subject)
    const task = change.taskNumber === undefined || change.taskNumber === null ? '' : ` · 任务 ${change.taskNumber}`
    lines.push(`- [${change.kind}] ${change.day} ${textOf(change.ref)} ${subject}${task}${session}`)
  }
  if (report.changes.length > MAX_CHANGE_ROWS) lines.push(`- … 还有 ${report.changes.length - MAX_CHANGE_ROWS} 条变更`)
  return lines.join('\n')
}
