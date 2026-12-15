// The eighth assistant tool, `gantt_search`: one read-only entry point for
// whole-tree keyword lookup and task-day completion-window recall, so a
// conversation can answer "what did we finish yesterday/today" or find a
// remembered concept without walking every branch or opening SQLite.

import { shortSessionId } from '../shared/session.js'
import { taskTimeZone, todayIso, zonedParts } from './clock.js'
import { GanttError } from './errors.js'
import { normalizeOptionalStatus } from './store/search.js'
import { STATUS_LABELS } from './tree/chain.js'
import { noteUsage } from './telemetry.js'

/** @typedef {import('./tools.js').GanttTool} GanttTool */
/** @typedef {import('./store.js').GanttStore} GanttStore */
/** @typedef {import('./store.js').SearchTask} SearchTask */
/** @typedef {import('./store.js').CompletionSearchRow} CompletionSearchRow */

/** Stable tool name, mirrored on `TOOL_NAMES.search` in tools.js. */
export const SEARCH_TOOL_NAME = 'gantt_search'

const EVIDENCE_EXCERPT_CHARS = 240
/** @type {Record<string, string>} */
const FIELD_LABELS = { title: '标题', description: '描述', doneWhen: '完成标准' }

/** @param {number} value @returns {string} */
function pad(value) {
  return String(value).padStart(2, '0')
}

/**
 * Truncate free-form evidence by code point so a large page stays bounded.
 * @param {string} text
 * @returns {string}
 */
function excerpt(text) {
  const chars = [...text]
  if (chars.length <= EVIDENCE_EXCERPT_CHARS) return text
  return `${chars.slice(0, EVIDENCE_EXCERPT_CHARS).join('')}…`
}

/**
 * Format one UTC completion timestamp as local `YYYY-MM-DD HH:mm`.
 * @param {string} iso
 * @param {string} timeZone
 * @returns {string}
 */
function formatMinute(iso, timeZone) {
  const parts = zonedParts(new Date(iso), timeZone)
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`
}

/**
 * Render an ancestor chain from its track root down to the parent.
 * @param {Array<{ number: string, title: string }>} chain
 * @returns {string}
 */
function chainText(chain) {
  if (chain.length === 0) return '（无上级链路）'
  return chain.map(node => `${node.number} ${node.title}`).join(' › ')
}

/**
 * @param {{ number: string, ref: string, title: string, status: string }} task
 * @returns {string}
 */
function taskHeading(task) {
  const ref = task.ref === '' ? '' : `（${task.ref}）`
  return `**${task.number}**${ref} ${task.title}（${STATUS_LABELS[task.status] ?? task.status}）`
}

/**
 * @param {CompletionSearchRow} task
 * @param {number} index
 * @param {string} timeZone
 * @returns {string[]}
 */
function completionLines(task, index, timeZone) {
  const repeat = task.completions > 1 ? ` · 窗口内完成 ${task.completions} 次` : ''
  const session = task.sessionId === '' ? '手动接口' : `会话 ${shortSessionId(task.sessionId)}`
  const turn = task.turn === null ? '轮次未知' : `第 ${task.turn} 轮`
  const detail = task.detail.trim()
  return [
    `${index + 1}. ${taskHeading(task)}`,
    `   - 完成时间：${formatMinute(task.completedAt, timeZone)}${repeat} · ${session} · ${turn}`,
    `   - 链路：${chainText(task.chain)}`,
    `   - 完成证据：${detail === '' ? '（未填写）' : excerpt(detail)}`,
  ]
}

/**
 * @param {SearchTask} task
 * @param {number} index
 * @returns {string[]}
 */
function keywordLines(task, index) {
  const fields = task.matchedFields.map(field => FIELD_LABELS[field] ?? field).join('、')
  const standard = task.doneWhen === '' ? [] : [`   - 完成标准：${excerpt(task.doneWhen)}`]
  return [
    `${index + 1}. ${taskHeading(task)}`,
    `   - 链路：${chainText(task.chain)}`,
    `   - 匹配字段：${fields}`,
    ...standard,
  ]
}

/**
 * Render the Chinese markdown answer for either search mode.
 * @param {{ q: string, total: number, tasks: Array<SearchTask | CompletionSearchRow>,
 * since?: string | null, until?: string | null, timeZone?: string }} result
 * @param {{ hasQuery: boolean, hasWindow: boolean, status: import('./tree.js').TaskStatus | null }} criteria
 * @returns {string}
 */
export function renderSearchMarkdown(result, criteria) {
  const { hasQuery, hasWindow, status } = criteria
  const lines = [`# 甘特任务检索（今天 ${todayIso()}）`]
  const filters = []
  if (hasQuery) filters.push(`关键词「${result.q}」`)
  if (hasWindow) {
    const since = result.since ?? '…'
    const until = result.until ?? '…'
    filters.push(`完成时间窗 ${since} ～ ${until}（${result.timeZone ?? taskTimeZone()}）`)
  }
  if (status !== null) filters.push(`状态 ${STATUS_LABELS[status] ?? status}`)
  lines.push(`- 条件：${filters.join('；')}`)
  const capped = result.total > result.tasks.length ? '（已达 limit 上限，可缩小关键词或时间窗）' : ''
  lines.push(`- 命中 ${result.total} 项，返回 ${result.tasks.length} 项${capped}`)
  if (result.tasks.length === 0) {
    lines.push('', '（没有符合条件的甘特任务；可放宽关键词、时间窗或状态过滤）')
    return lines.join('\n')
  }
  const timeZone = result.timeZone ?? taskTimeZone()
  result.tasks.forEach((task, index) => {
    lines.push('')
    if (hasWindow && 'completedAt' in task) lines.push(...completionLines(task, index, timeZone))
    else if ('matchedFields' in task) lines.push(...keywordLines(task, index))
  })
  return lines.join('\n')
}

/** Whether one optional completion bound carries a value (invalid types still
 * reach store validation so the caller gets the precise field error).
 * @param {unknown} value @returns {boolean} */
function hasBound(value) {
  if (value === undefined || value === null) return false
  return !(typeof value === 'string' && value.trim() === '')
}

/**
 * Execute one search call and record its telemetry event.
 * @param {GanttStore} store
 * @param {Record<string, any>} input
 * @param {any} exec
 * @returns {Promise<{ ok: true, markdown: string }>}
 */
async function runSearch(store, input, exec) {
  const hasQuery = typeof input.q === 'string' && input.q.trim() !== ''
  const hasWindow = hasBound(input.completedSince) || hasBound(input.completedUntil)
  try {
    if (!hasQuery && !hasWindow) throw new GanttError('q or completedSince/completedUntil is required')
    const status = normalizeOptionalStatus(input.status)
    const result = hasWindow
      ? store.searchCompletions({
        q: input.q,
        completedSince: input.completedSince,
        completedUntil: input.completedUntil,
        status,
        limit: input.limit,
      })
      : store.searchTasks({ q: input.q, status, limit: input.limit })
    const markdown = renderSearchMarkdown(result, { hasQuery, hasWindow, status })
    const query = hasQuery ? [...result.q] : []
    noteUsage(store, exec, {
      kind: 'context',
      tool: SEARCH_TOOL_NAME,
      result: hasWindow ? 'completed' : 'search',
      meta: {
        mode: 'search',
        chars: markdown.length,
        total: result.total,
        hits: result.tasks.length,
        hasQuery,
        hasWindow,
        ...(hasQuery ? { queryPreview: query.slice(0, 120).join(''), queryLength: query.length } : {}),
      },
    })
    return { ok: true, markdown }
  } catch (error) {
    noteUsage(store, exec, {
      kind: 'context',
      tool: SEARCH_TOOL_NAME,
      result: 'error',
      meta: {
        mode: 'search',
        chars: 0,
        total: 0,
        hits: 0,
        hasQuery,
        hasWindow,
        error: error instanceof Error ? error.message : String(error),
      },
    })
    throw error
  }
}

/**
 * Build the `gantt_search` tool definition (pure factory for host tests).
 * @param {GanttStore} store
 * @returns {GanttTool}
 */
export function createSearchTool(store) {
  return {
    name: SEARCH_TOOL_NAME,
    description: '检索甘特任务（只读）：按关键词在全树匹配标题、描述、完成标准（含已完成与已废弃，跨支线跨层级），和/或按完成时间窗（YYYY-MM-DD 闭区间，按任务日时区换算）查询完成记录。同一任务窗口内多次完成会去重为最新一次并附窗口内完成次数，结果带完成时间、完成证据、祖先链路、会话与轮次。查「今天/昨天完成了哪些任务」传 completedSince/completedUntil；q 与完成时间窗至少给一个，同时给时取交集。拿到点号后再聚焦或下钻查看。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        q: { type: 'string', description: '可选，关键词（trim 后 1–200 字）：大小写不敏感子串匹配标题、描述、完成标准；未给完成时间窗时必填。' },
        completedSince: { type: 'string', description: '可选，完成时间窗起点 YYYY-MM-DD（含当天，按任务日时区）；无 q 时与 completedUntil 至少给一个。' },
        completedUntil: { type: 'string', description: '可选，完成时间窗终点 YYYY-MM-DD（含当天，按任务日时区）；与起点跨度上限 366 天。' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，按任务当前状态过滤。' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: '可选，返回条数上限，默认 20。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean' }, markdown: { type: 'string' } },
        required: ['ok', 'markdown'],
      },
      render: (_args, value) => [{ type: 'text', text: value.markdown }],
    },
    async execute(args, exec) {
      return runSearch(store, args ?? {}, exec)
    },
  }
}
