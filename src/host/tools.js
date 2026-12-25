// Host-side assistant tools. A DSH conversation gets the eight task-tree
// tools — gantt_context, gantt_search, gantt_suggest_landing,
// gantt_create_task, gantt_update_task, gantt_decompose, gantt_delete_task,
// and gantt_batch — on the host tools service, so the model can read the
// focused chain, shape new work or unshaped ideas, advance and correct tasks,
// split them, delete them, batch independent writes, and record a round's
// trajectory without a tree write. The tools write through the store (no
// sandboxed file or shell work), so they need no approval.

import { createHash } from 'node:crypto'
import { GanttError } from './errors.js'
import { flattenTree } from './tree.js'
import { suggestLanding } from './tree/classify.js'
import { STATUS_LABELS } from './tree/chain.js'
import { currentTurn, noteClassification, noteResolution, noteUsage, sessionIdOf } from './telemetry.js'
import { SEARCH_TOOL_NAME, createSearchTool } from './tool-search.js'
import { BATCH_OPERATION_PROPERTIES, runBatch } from './tool-batch.js'
import { CHILD_PROPERTIES, DATE_PROPERTIES, METADATA_PROPERTIES } from './tool-properties.js'
import {
  contextMarkdown,
  landingAdviceLines,
  landingCandidateContextLines,
  landingCandidateLines,
  landingLabels,
  renderBriefView,
  renderDayView,
  renderExportView,
  renderHealthView,
  renderTimelineView,
} from './tool-views.js'

/** @typedef {import('./store.js').GanttStore} GanttStore */
/** @typedef {import('./tree/classify.js').LandingDecision} LandingDecision */
/** @typedef {import('./tree/classify.js').LandingEmpty} LandingEmpty */
/** @typedef {import('./tree/classify.js').LandingRow} LandingRow */
/** @typedef {{ name: string, description: string, parameters: Record<string, unknown>,
 * output: { schema: Record<string, unknown>, render: (args: unknown, value: any) => any[] },
 * execute: (args: any, exec: any) => Promise<unknown> }} GanttTool */

/** Model-facing tool names. */
export const TOOL_NAMES = {
  context: 'gantt_context',
  search: SEARCH_TOOL_NAME,
  suggestLanding: 'gantt_suggest_landing',
  createTask: 'gantt_create_task',
  update: 'gantt_update_task',
  decompose: 'gantt_decompose',
  deleteTask: 'gantt_delete_task',
  batch: 'gantt_batch',
}

/** Digest of the last context a conversation read, keyed by session id. An
 * unchanged re-read answers with one line instead of re-entering the whole
 * document, so a long-lived dispatch conversation keeps its token budget. */
const lastContextBySession = new Map()

/** Conversations remembered at once; beyond that the oldest entry drops. */
const LAST_CONTEXT_CAP = 512

/**
 * Remember one conversation's context digest, evicting the oldest entries
 * beyond the cap.
 * @param {string} sessionId
 * @param {string} digest
 * @returns {void}
 */
function rememberContext(sessionId, digest) {
  lastContextBySession.set(sessionId, digest)
  while (lastContextBySession.size > LAST_CONTEXT_CAP) {
    const oldest = /** @type {string} */ (lastContextBySession.keys().next().value)
    lastContextBySession.delete(oldest)
  }
}

/** Provenance of the calling conversation for writes beyond the task tree
 * (knowledge entries): the session id and current turn, or undefined when no
 * agent session drives the call.
 * @param {any} exec
 * @returns {{ sessionId: string, turn: number | null } | undefined}
 */
export function sessionOriginOf(exec) {
  const sessionId = sessionIdOf(exec)
  if (sessionId === '') return undefined
  return { sessionId, turn: currentTurn(exec) }
}

/** Provenance for one assistant write: the calling conversation and turn plus
 * the model-supplied summary. Undefined when there is no conversation, so the
 * manual routes never fabricate a session.
 * @param {any} exec
 * @param {unknown} [summary]
 * @returns {{ sessionId: string, turn: number | null, summary: string } | undefined}
 */
function originOf(exec, summary) {
  const origin = sessionOriginOf(exec)
  return origin === undefined ? undefined : { ...origin, summary: typeof summary === 'string' ? summary : '' }
}

/**
 * Resolve a model-supplied task reference to the internal id: the exact id, a
 * track/node ref, or the rendered point number (1.1.1) all work.
 * @param {GanttStore} store
 * @param {unknown} value
 * @returns {string}
 */
export function resolveTaskId(store, value) {
  if (typeof value !== 'string' || value.trim() === '') throw new GanttError('id is required')
  const input = value.trim()
  if (store.getRow(input) !== null) return input
  const match = flattenTree(store.tree()).find(node => (node.ref !== '' && node.ref === input) || node.number === input)
  if (match === undefined) throw new GanttError(`task ${input} was not found`, 404)
  return match.id
}

/**
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function decompose(store, args, exec) {
  const parentId = resolveTaskId(store, args.id)
  const origin = originOf(exec, args.summary)
  const result = store.decompose(parentId, Array.isArray(args.children) ? args.children : [], args.planDate, origin)
  const parent = result.parent
  const parentRef = parent === null ? args.id : (parent.ref === '' ? parent.number : parent.ref)
  const created = result.children.map(node => `- ${node.ref === '' ? node.number : node.ref} ${node.title}（完成标准：${node.doneWhen}）`)
  const recorded = origin === undefined ? '' : '\n已自动记录会话与轮次索引。'
  return {
    ok: true,
    message: [`已在 ${parentRef} ${parent === null ? '' : parent.title} 下创建 ${result.children.length} 个子任务：`, ...created].join('\n') + recorded,
  }
}

/**
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function updateTask(store, args, exec) {
  const fields = [
    'title', 'description', 'status', 'progress', 'doneWhen', 'blockedReason',
    'startDate', 'endDate', 'lane', 'dep', 'landing', 'estimate', 'category', 'inspiration', 'links', 'tags',
  ]
  const hasUpdateField = fields.some(field => args[field] !== undefined) || args.moveTo !== undefined
  // A summary-only call is the round-closing trajectory write; it never
  // touches the task tree. Any task field enters the normal update path,
  // where an explicit id is required.
  if (!hasUpdateField) return track(store, args, exec)
  const id = resolveTaskId(store, args.id)
  /** @type {Record<string, unknown>} */
  const patch = {}
  for (const field of fields) {
    if (args[field] !== undefined) patch[field] = args[field]
  }
  /** @type {string | null} */
  let moveToLabel = null
  /** @type {string} */
  let fromParentId = ''
  if (typeof args.moveTo === 'string' && args.moveTo.trim() !== '') {
    fromParentId = store.requireRow(id).parentId ?? ''
    patch.parentId = resolveTaskId(store, args.moveTo)
    moveToLabel = taskLabel(/** @type {any} */ (store.getNode(/** @type {string} */ (patch.parentId))))
  }
  if (Object.keys(patch).length === 0) throw new GanttError('nothing to update')
  const origin = originOf(exec, args.summary)
  // A move reports the label the caller referenced plus the slot the task
  // took, so the message stays meaningful with either numbering.
  const beforeLabel = moveToLabel === null
    ? ''
    : taskLabel(/** @type {any} */ (store.getNode(id)))
  const task = store.update(id, patch, origin)
  if (task === null) throw new GanttError(`task ${id} was not found`, 404)
  if (moveToLabel !== null) {
    noteUsage(store, exec, {
      kind: 'correction',
      tool: TOOL_NAMES.update,
      taskId: id,
      result: 'moved',
      meta: { taskId: id, fromParentId, toParentId: patch.parentId },
    })
  }
  const recorded = origin === undefined ? '' : ' 已自动记录会话与轮次索引。'
  const label = moveToLabel === null ? taskLabel(task) : `${beforeLabel} → ${taskLabel(task)}`
  const moved = moveToLabel === null ? '' : `，已移动到 ${moveToLabel} 下`
  return { ok: true, message: `已更新 ${label} ${task.title}：状态 ${STATUS_LABELS[task.status] ?? task.status}，进度 ${task.progress}%${moved}。${recorded}` }
}

/**
 * Count one task node and all of its descendants.
 * @param {any} node
 * @returns {number}
 */
function countTreeNodes(node) {
  let count = 1
  for (const child of node.children ?? []) count += countTreeNodes(child)
  return count
}

/**
 * Delete one task and all of its descendants. The linked knowledge entries
 * survive as unlinked rows (the schema's ON DELETE SET NULL), so a lesson
 * outlives the task it was learned on. The deletion is recorded as a track
 * event on the surviving parent when there is one.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function deleteTask(store, args, exec) {
  const id = resolveTaskId(store, args.id)
  const node = store.getNode(id)
  if (node === null) throw new GanttError(`task ${id} was not found`, 404)
  const total = countTreeNodes(node)
  const label = taskLabel(node)
  const title = node.title
  const parentId = node.parentId
  const origin = originOf(exec)
  store.delete(id)
  if (origin !== undefined && parentId !== null) {
    store.recordTrack({
      taskId: parentId,
      sessionId: origin.sessionId,
      turn: origin.turn,
      detail: `deleted ${label} ${title} (${total} tasks)`,
    })
  }
  return { ok: true, message: `已删除任务 ${label} ${title}（含 ${total - 1} 个子任务，共 ${total} 个任务）。关联知识只解绑不删除。` }
}

/**
 * Resolve the task a round-closing tool acts on: the explicit reference when
 * given, else the task the calling conversation is focused on.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {string}
 */
export function resolveTarget(store, args, exec) {
  if (typeof args.id === 'string' && args.id.trim() !== '') return resolveTaskId(store, args.id)
  const sessionId = sessionIdOf(exec)
  const focus = sessionId === '' ? null : store.focusOf(sessionId)
  if (focus === null) throw new GanttError('id is required when this conversation has no focused task')
  return focus
}

/**
 * The explicit-or-focused reference a write targets, or null when neither is
 * given — the caller then runs the landing classifier.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {string | null}
 */
function explicitTarget(store, args, exec) {
  if (typeof args.id === 'string' && args.id.trim() !== '') return resolveTaskId(store, args.id)
  const sessionId = sessionIdOf(exec)
  const focus = sessionId === '' ? null : store.focusOf(sessionId)
  return focus
}

/**
 * The landing decision for a no-focus write: the new work's own words scored
 * against the whole tree. `track` has no title, so the round summary is the
 * query.
 * @param {GanttStore} store
 * @param {any} args
 * @param {'track' | 'create'} purpose
 * @returns {{ rows: LandingRow[], decision: LandingDecision | LandingEmpty }}
 */
function landingDecisionOf(store, args, purpose) {
  const rows = store.listRows()
  // `track` validated its summary is a non-blank string before landing.
  const query = purpose === 'track'
    ? { title: /** @type {string} */ (args.summary) }
    : { title: args.title, doneWhen: args.doneWhen, description: args.description, inspiration: args.inspiration }
  return { rows, decision: suggestLanding(rows, query) }
}

/**
 * Refuse one write and hand the candidates back: this is round one ending
 * without a write, so the model re-calls with the explicit parent or
 * reference.
 * @param {GanttStore} store
 * @param {LandingDecision} decision
 * @param {'track' | 'create'} purpose
 * @returns {never}
 */
function landingRefusal(store, decision, purpose) {
  const labels = landingLabels(store)
  const head = decision.decision === 'reuse'
    ? `树内已有 ${labels.labelOf(/** @type {string} */ (decision.attachId))} ${labels.titleOf(/** @type {string} */ (decision.attachId))} 覆盖此工作（${decision.reason}）：${
      purpose === 'track'
        ? `下一轮用 gantt_update_task 只传 summary 与 id=${labels.labelOf(/** @type {string} */ (decision.attachId))} 记录到它`
        : '下一轮用 gantt_update_task 更新它'
    }，或在标题里写出差异后重试。`
    : decision.decision === 'orphan'
      ? `全树没有覆盖此工作的节点（${decision.reason}）。可挂支线候选：`
      : `本轮落点无法唯一判定，未写入（${decision.reason}）。候选：`
  const lines = [head, ...landingCandidateLines(decision, labels)]
  if (purpose === 'track') {
    lines.push(decision.decision === 'orphan'
      ? '下一轮用 gantt_update_task 只传 summary 与候选 id 记录到它；新工作改用 gantt_create_task 带 parent/id 落账。'
      : '下一轮用 gantt_update_task 只传 summary 与候选 id 重调；新工作改用 gantt_create_task。')
  } else {
    lines.push(decision.decision === 'orphan'
      ? '下一轮带 parent/id 重调 gantt_create_task，或请用户在工作台定位后告知点号。'
      : '下一轮带 parent/id 重调 gantt_create_task。')
  }
  throw new GanttError(lines.join('\n'), decision.decision === 'reuse' ? 409 : 400)
}

/**
 * One landed write: the created node under the decided attach, with the
 * landing reason recorded in the trajectory.
 * @param {GanttStore} store
 * @param {string} attachId
 * @param {Record<string, unknown>} fields
 * @param {{ sessionId: string, turn: number | null } | undefined} origin
 * @param {string} reason
 * @returns {any}
 */
function createUnderLanding(store, attachId, fields, origin, reason) {
  const created = /** @type {import('./tree.js').TaskNode} */ (store.create({ parentId: attachId, ...fields }))
  store.recordOrigin(created.id, 'create', origin, `落地判定：${reason}`)
  if (origin !== undefined) {
    store.recordTrack({
      taskId: attachId,
      sessionId: origin.sessionId,
      turn: origin.turn,
      detail: `auto-landing ${taskLabel(created)} ${created.title}`,
    })
  }
  return created
}

/**
 * Rendered label of one task: its external ref, else its point number.
 * @param {any} node
 * @returns {string}
 */
function taskLabel(node) {
  return node.ref === '' ? node.number : node.ref
}

/**
 * Record the current round against a task without writing the task tree.
 * Without a reference and a focus, the round summary itself picks the task:
 * a decisive classifier match records against the best node, everything else
 * hands the candidates back for an explicit re-call.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function track(store, args, exec) {
  const summary = typeof args.summary === 'string' ? args.summary.trim() : ''
  if (summary === '') throw new GanttError('summary is required')
  const explicit = explicitTarget(store, args, exec)
  let taskId = explicit
  /** @type {LandingDecision | null} */
  let landed = null
  if (explicit === null) {
    const { decision } = landingDecisionOf(store, args, 'track')
    noteClassification(store, exec, TOOL_NAMES.update, 'write', summary, decision)
    if (decision.decision === 'empty') {
      throw new GanttError('任务树为空，无法判定落点；请先建支线，或带 id 重调 gantt_update_task（只传 summary 与 id），新工作用 gantt_create_task 落账。')
    }
    if (!decision.decisive) landingRefusal(store, decision, 'track')
    landed = decision
    taskId = decision.scores.best.id
  }
  const event = store.recordTrack({ taskId, sessionId: sessionIdOf(exec), turn: currentTurn(exec), detail: summary })
  if (explicit !== null) noteResolution(store, exec, TOOL_NAMES.update, 'track', taskId, taskId)
  const task = /** @type {any} */ (store.getNode(event.taskId))
  const recorded = event.turn === null ? '轮次未知' : `第 ${event.turn} 轮`
  const reason = landed === null ? '' : `（按内容最贴合：${landed.reason}）`
  return { ok: true, message: `已记录本轮与 ${taskLabel(task)} ${task.title} 的关联（${recorded}）${reason}。` }
}

/**
 * Create a task: as the last child of `parent`, as the last sibling of the
 * `id` reference, or — with neither given in a no-focus conversation — where
 * the landing classifier decides. A decisive landing writes directly and
 * says why; anything else hands the candidates back. With `inspiration` set
 * and no `doneWhen`, the same call records an unshaped idea: `inspiration`
 * keeps the trimmed source words, the completion standard stays empty, and
 * the default dates are placeholders until a later update shapes it.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function createTask(store, args, exec) {
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (title === '') throw new GanttError('title is required')
  const origin = originOf(exec, args.summary)
  const fields = {
    title: args.title,
    doneWhen: args.doneWhen,
    description: args.description,
    status: args.status,
    progress: args.progress,
    blockedReason: args.blockedReason,
    startDate: args.startDate,
    endDate: args.endDate,
    lane: args.lane,
    dep: args.dep,
    landing: args.landing,
    estimate: args.estimate,
    category: args.category,
    inspiration: args.inspiration,
    links: args.links,
    tags: args.tags,
  }
  if (typeof args.parent === 'string' && args.parent.trim() !== '') {
    const parentId = resolveTaskId(store, args.parent)
    const parent = /** @type {any} */ (store.getNode(parentId))
    const created = createUnderLanding(store, parentId, fields, origin, `显式父容器 ${taskLabel(parent)}`)
    noteResolution(store, exec, TOOL_NAMES.createTask, 'create', parentId, '')
    const recorded = origin === undefined ? '' : '\n已自动记录会话与轮次索引。'
    return { ok: true, message: `已在 ${taskLabel(parent)} ${parent.title} 下创建任务 ${taskLabel(created)} ${created.title}。${recorded}` }
  }
  const explicit = explicitTarget(store, args, exec)
  if (explicit !== null) {
    const referenceId = explicit
    const created = store.createSibling(referenceId, fields, origin)
    const reference = /** @type {any} */ (store.getNode(referenceId))
    noteResolution(store, exec, TOOL_NAMES.createTask, 'create', created.parentId ?? '', referenceId)
    const recorded = origin === undefined ? '' : '\n已自动记录会话与轮次索引。'
    return {
      ok: true,
      message: `已在 ${taskLabel(reference)} ${reference.title} 同级末尾创建任务 ${taskLabel(created)} ${created.title}。${recorded}`,
    }
  }
  const { decision } = landingDecisionOf(store, args, 'create')
  if (decision.decision === 'empty') {
    noteClassification(store, exec, TOOL_NAMES.createTask, 'write', title, decision)
    throw new GanttError('任务树为空，无法判定落点；请先建支线，或带 parent/id 重调。')
  }
  if (decision.decision === 'reuse' || !decision.decisive) {
    noteClassification(store, exec, TOOL_NAMES.createTask, 'write', title, decision)
    landingRefusal(store, decision, 'create')
  }
  const created = createUnderLanding(store, /** @type {string} */ (decision.attachId), fields, origin, `${decision.decision}：${decision.reason}`)
  noteClassification(store, exec, TOOL_NAMES.createTask, 'write', title, decision, { createdTaskId: created.id, createdTitle: created.title })
  const attach = /** @type {any} */ (store.getNode(/** @type {string} */ (decision.attachId)))
  const recorded = origin === undefined ? '' : '\n已自动记录会话与轮次索引。'
  return {
    ok: true,
    message: `已按落地判定在 ${taskLabel(attach)} ${attach.title} 下创建任务 ${taskLabel(created)} ${created.title}（${decision.reason}）。${recorded}`,
  }
}

/**
 * Build the tool definitions. Kept pure so the host tests can call each tool
 * without a live tools service.
 * @param {GanttStore} store
 * @param {import('./session-titles.js').SessionTitles | null} [titles]
 * @param {import('./model-usage.js').ModelUsageScanner} [modelUsage]
 * @returns {GanttTool[]}
 */
export function toolDefinitions(store, titles = null, modelUsage = undefined) {
  /** @type {GanttTool[]} */
  const definitions = [
    {
      name: TOOL_NAMES.context,
      description: '读取任务树上下文：默认返回本会话聚焦任务到支线根的链路、完成标准、直接子任务与最近轨迹；无聚焦时返回第一层全树概览。传 id 按父任务逐层下钻，传 view 读取只读视图：brief=每日简报、day=日计划、export=上下文导出、health=使用健康、timeline=健康指标时序（配合 date/days/root/limit）。树未变化时默认读取只回一行提示，完整重读传 full；查关键词或完成时间窗用 gantt_search。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          full: { type: 'boolean', description: '可选，强制完整重读；默认树未变化时回一行提示。' },
          id: { type: 'string', description: '可选，下钻父任务：内部 id、点号 id 或编号（如 1.12）；返回该任务下一层概览。' },
          view: { type: 'string', enum: ['brief', 'day', 'export', 'health', 'timeline'], description: '可选，改读只读视图：brief=每日简报、day=日计划、export=上下文导出、health=使用健康、timeline=健康指标时序。' },
          date: { type: 'string', description: '可选，YYYY-MM-DD；brief/day/export 的日期，默认今天。' },
          days: { type: 'integer', description: '可选，1–365；health 默认 30，timeline 默认 90。' },
          root: { type: 'string', description: '可选，export 的根任务：内部 id、点号 id 或编号。' },
          limit: { type: 'integer', description: '可选，export 字符上限，1000–60000，默认 12000。' },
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
        const view = typeof args.view === 'string' ? args.view.trim() : ''
        if (view !== '') {
          /** @type {string} */
          let markdown
          if (view === 'brief') markdown = renderBriefView(store, args.date)
          else if (view === 'day') markdown = renderDayView(store, args.date)
          else if (view === 'export') {
            const root = typeof args.root === 'string' && args.root.trim() !== '' ? resolveTaskId(store, args.root) : args.root
            markdown = renderExportView(store, { ...args, root })
          }
          else if (view === 'health') markdown = await renderHealthView(store, { days: args.days, titles })
          else if (view === 'timeline') markdown = await renderTimelineView(store, { days: args.days, titles, modelUsage })
          else throw new GanttError('view must be one of brief, day, export, health, timeline')
          noteUsage(store, exec, {
            kind: 'context',
            tool: TOOL_NAMES.context,
            result: view,
            meta: { mode: view, chars: markdown.length },
          })
          return { ok: true, markdown }
        }
        // A drill-down read is a different document each call, so it bypasses
        // the unchanged-since-last-read shortcut, which only covers the
        // default context.
        if (typeof args.id === 'string' && args.id.trim() !== '') {
          /** @type {string} */
          let resolved
          try {
            resolved = resolveTaskId(store, args.id)
          } catch (error) {
            noteUsage(store, exec, {
              kind: 'context',
              tool: TOOL_NAMES.context,
              result: 'error',
              meta: { mode: 'drilldown', requested: args.id, error: error instanceof Error ? error.message : String(error) },
            })
            throw error
          }
          const overview = store.treeOverview(resolved)
          const node = store.getNode(resolved)
          noteUsage(store, exec, {
            kind: 'context',
            tool: TOOL_NAMES.context,
            taskId: resolved,
            result: 'drilldown',
            meta: { mode: 'drilldown', childCount: node === null ? 0 : node.children.length, chars: overview.chars },
          })
          return { ok: true, markdown: overview.markdown }
        }
        const sessionId = sessionIdOf(exec)
        const markdown = await contextMarkdown(store, sessionId, titles)
        const focusId = sessionId === '' ? null : store.focusOf(sessionId)
        let cached = false
        if (args.full !== true && sessionId !== '') {
          const digest = createHash('sha256').update(markdown).digest('hex')
          if (lastContextBySession.get(sessionId) === digest) {
            cached = true
            noteUsage(store, exec, {
              kind: 'context',
              tool: TOOL_NAMES.context,
              taskId: focusId ?? '',
              result: focusId === null ? 'overview' : 'focus',
              meta: { mode: focusId === null ? 'overview' : 'focus', cached: true, chars: markdown.length },
            })
            return {
              ok: true,
              markdown: '# 甘特图上下文（与上次读取一致）\n任务树与聚焦内容自上次读取未变化；请沿用上次读取结果，需要完整重读时传 full: true。',
            }
          }
          rememberContext(sessionId, digest)
        }
        const result = focusId === null ? 'overview' : 'focus'
        noteUsage(store, exec, {
          kind: 'context',
          tool: TOOL_NAMES.context,
          taskId: focusId ?? '',
          result,
          meta: { mode: result, cached, chars: markdown.length },
        })
        return { ok: true, markdown }
      },
    },
    createSearchTool(store),
    {
      name: TOOL_NAMES.decompose,
      description: '把一个任务拆成 1–100 个子任务并写入任务树，每个子任务必须提供可验证的 doneWhen。拆解后父任务的状态、进度与起止日期由子任务自动汇总；summary 写本次拆解说明，写入自动记录会话与轮次。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '父任务：内部 id、点号 id 或编号（如 1.1.1）。' },
          planDate: { type: 'string', description: '可选，YYYY-MM-DD，子任务默认起止日期。' },
          summary: { type: 'string', description: '可选，本次拆解说明（写入任务轨迹）。' },
          children: {
            type: 'array',
            description: '要创建的子任务（1–100 个）。',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: CHILD_PROPERTIES,
              required: ['title', 'doneWhen'],
            },
          },
        },
        required: ['id', 'children'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
          required: ['ok', 'message'],
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args, exec) {
        return decompose(store, args, exec)
      },
    },
    {
      name: TOOL_NAMES.update,
      description: '更新任务字段：状态、进度、标题、描述、完成标准、起止日期或完整元数据（tags、links、lane、dep、landing、estimate、category、inspiration）；moveTo 把任务移到指定容器下作为末位子任务。省略全部任务字段、只传非空 summary 时记录本轮轨迹：在 id 指定任务、聚焦任务或无聚焦时按 summary 全树判定的任务上写 track 事件，不写任务树；无聚焦判定不唯一时拒绝并给候选，可带 id 重调或改用 gantt_create_task。done 时 summary 写完成证据与验证并自动记录完成会话与轮次；blocked 需同次给 blockedReason；waiting 表示工作已完成、等验证或等时间；有子任务的任务，状态、进度与起止日期由子任务自动汇总。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '任务：内部 id、点号 id 或编号（如 1.1.1）；带任何任务字段时必填，summary-only 时可省略以使用聚焦任务。' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，新状态；cancelled 表示废弃、不计入父任务进度，blocked 需同次给 blockedReason。' },
          progress: { type: 'integer', description: '可选，0–100 的进度。' },
          blockedReason: { type: 'string', description: '可选；status=blocked 时必填，说明卡在哪（最多 500 字符），离开 blocked 时自动清空。' },
          title: { type: 'string', description: '可选，新标题。' },
          description: { type: 'string', description: '可选，新描述（纯文本或 markdown，最多 4000 字符，空字符串清空）。' },
          doneWhen: { type: 'string', description: '可选，新的完成标准。' },
          ...DATE_PROPERTIES,
          ...METADATA_PROPERTIES,
          moveTo: { type: 'string', description: '可选，目标容器：内部 id、点号 id 或编号（如 1 或 1.4.3）；任务成为其末位子任务并按新位置取槽位。' },
          summary: { type: 'string', description: '可选，完成证据或更新说明；只传非空 summary（可配 id、省略全部任务字段）时记录本轮轨迹。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
          required: ['ok', 'message'],
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args, exec) {
        return updateTask(store, args, exec)
      },
    },
    {
      name: TOOL_NAMES.batch,
      description: '一次提交多条任务树写入，按 operations 顺序逐条执行，任一失败整批回滚。单次 1–20 条，每条用 op 指定 update、create 或 decompose，字段与对应工具一致：update 可只传 summary 记录本轮轨迹，create 可带 inspiration 记录未定型灵感。新任务的编号在批末返回，后续调用可引用；父任务状态、进度与起止日期由子任务自动汇总；删除仍用 gantt_delete_task。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          operations: {
            type: 'array',
            description: '1–20 条写操作，按顺序执行；每条 op 必填，其余字段同对应工具。',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: BATCH_OPERATION_PROPERTIES,
              required: ['op'],
            },
          },
        },
        required: ['operations'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
          required: ['ok', 'message'],
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args, exec) {
        return runBatch(store, args, exec, { update: updateTask, create: createTask, decompose })
      },
    },
    {
      name: TOOL_NAMES.createTask,
      description: '在任务树中创建一个任务：传 parent 作为该容器的末位子任务；传 id 作为参照任务的同级末尾任务；两者省略时使用聚焦任务，无聚焦则由落点判定选址。记录未定型灵感时传 inspiration 并省略 doneWhen：灵感原话存入 inspiration，不写完成标准，日期使用默认占位，之后用 gantt_update_task 定型。已定型任务建议带可验证的 doneWhen；status=blocked 需同次给 blockedReason；summary 写创建缘由，写入自动记录会话与轮次。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          parent: { type: 'string', description: '父容器：内部 id、点号 id 或编号（如 1 或 1.4.3）；传入时新任务作为它的末位子任务，与 id 二选一。' },
          id: { type: 'string', description: '参照任务：内部 id、点号 id 或编号（如 1.1.1）；新任务追加在其同级末尾。' },
          title: { type: 'string', description: '任务标题（1–200 字符）。' },
          doneWhen: { type: 'string', description: '可选，可验证的完成标准：做完了吗？怎么证明？' },
          description: { type: 'string', description: '可选，说明或备注（最多 4000 字符）。' },
          summary: { type: 'string', description: '可选，创建缘由或本轮进展说明（写入任务轨迹）。' },
          progress: { type: 'integer', description: '可选，0–100 的进度。' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，默认 todo；blocked 需同次给 blockedReason。' },
          blockedReason: { type: 'string', description: '可选；status=blocked 时必填，说明卡在哪（最多 500 字符）。' },
          ...DATE_PROPERTIES,
          ...METADATA_PROPERTIES,
        },
        required: ['title'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
          required: ['ok', 'message'],
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args, exec) {
        return createTask(store, args, exec)
      },
    },
    {
      name: TOOL_NAMES.suggestLanding,
      description: '预判一块新工作在任务树上的落点（只读）：传一句话标题（可加 doneWhen/description/inspiration），返回全树判定、建议容器与理由；并列或无强归属时给出 ≤3 个候选及各自紧凑上下文（祖先链路、状态进度、完成标准、描述节选、直接子任务与最近轨迹），通常可直接据此带 parent/id 调 gantt_create_task 或只传 summary 调 gantt_update_task，不必再调 gantt_context。无聚焦会话把它作为开场第一步：返回同时附第一层概览，判定唯一时可直接用 gantt_create_task 落账。候选上下文有单条与总量预算，截断处会提示用 gantt_context 传 id 看完整详情。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: '新工作的一句话标题（1–200 字符）。' },
          doneWhen: { type: 'string', description: '可选，完成标准，词面会参与判定。' },
          description: { type: 'string', description: '可选，补充说明，词面会参与判定。' },
          inspiration: { type: 'string', description: '可选，灵感原话，词面以半权重参与判定。' },
        },
        required: ['title'],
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
        const title = typeof args.title === 'string' ? args.title.trim() : ''
        if (title === '') throw new GanttError('title is required')
        const decision = suggestLanding(store.listRows(), {
          title, doneWhen: args.doneWhen, description: args.description, inspiration: args.inspiration,
        })
        noteClassification(store, exec, TOOL_NAMES.suggestLanding, 'suggest', title, decision)
        const lines = [
          `# 落点建议（${title}）`,
          ...landingAdviceLines(store, decision),
          ...landingCandidateContextLines(store, decision),
        ]
        // A no-focus conversation reads the first level here as well: one
        // call answers both where the work lands and what the tree looks
        // like, so the discovery overview pull leaves the health counts.
        const sessionId = sessionIdOf(exec)
        if (sessionId !== '' && store.focusOf(sessionId) === null) {
          lines.push('', store.treeOverview().markdown)
        }
        return { ok: true, markdown: lines.join('\n') }
      },
    },
    {
      name: TOOL_NAMES.deleteTask,
      description: '删除一个任务及其全部子任务，删除永久且无法恢复，只在用户明确要求删除时使用。关联知识条目解绑保留，删除记录写到父任务轨迹。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '要删除的任务：内部 id、点号 id 或编号（如 1.1.1）。' },
        },
        required: ['id'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
          required: ['ok', 'message'],
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args, exec) {
        return deleteTask(store, args, exec)
      },
    },
  ]
  // Registration order follows the documented inventory; batch stays last.
  const order = [
    TOOL_NAMES.context,
    TOOL_NAMES.search,
    TOOL_NAMES.suggestLanding,
    TOOL_NAMES.createTask,
    TOOL_NAMES.update,
    TOOL_NAMES.decompose,
    TOOL_NAMES.deleteTask,
    TOOL_NAMES.batch,
  ]
  return order.map(name => /** @type {GanttTool} */ (definitions.find(definition => definition.name === name)))
}

/**
 * Register the assistant tools on the host tools service. The plugin keeps
 * working without that service (unit harnesses, headless profiles), so a
 * missing service is not an error.
 * @param {{ get?: (name: string) => unknown, effect?: (fn: () => () => void, hint?: string) => unknown }} ctx
 * @param {GanttStore} store
 * @param {import('./session-titles.js').SessionTitles | null} [titles]
 * @param {import('./model-usage.js').ModelUsageScanner} [modelUsage]
 * @returns {void}
 */
export function registerTools(ctx, store, titles = null, modelUsage = undefined) {
  const tools = /** @type {{ register?: (definition: GanttTool) => () => void } | undefined} */ (
    typeof ctx.get === 'function' ? ctx.get('tools') : undefined
  )
  if (tools === undefined || tools === null || typeof tools.register !== 'function') return
  // ToolsService.register reads its own registry (`this.layers`), so keep the
  // service as the receiver instead of detaching the method.
  const register = tools.register.bind(tools)
  /** @type {Array<() => void>} */
  const disposers = toolDefinitions(store, titles, modelUsage).map(definition => register(definition))
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) dispose()
    }, 'gantt: assistant tools')
  }
}
