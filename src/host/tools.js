// Host-side assistant tools. A DSH conversation gets gantt_context,
// gantt_search, gantt_decompose, gantt_update_task, gantt_track,
// gantt_create_task, and gantt_capture on the host tools service, so the model
// can read the chain the user focused in the sidebar panel and write track
// associations, siblings, decomposition results, and captured ideas straight
// into the task tree. The tools write through the store (no sandboxed file or
// shell work), so they need no approval.

import { createHash } from 'node:crypto'
import { GanttError } from './errors.js'
import { LINK_TYPES, flattenTree } from './tree.js'
import { suggestLanding } from './tree/classify.js'
import { STATUS_LABELS } from './tree/chain.js'
import { currentTurn, noteClassification, noteResolution, noteUsage, sessionIdOf } from './telemetry.js'
import { SEARCH_TOOL_NAME, createSearchTool } from './tool-search.js'
import {
  contextMarkdown,
  landingAdviceLines,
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
  decompose: 'gantt_decompose',
  update: 'gantt_update_task',
  track: 'gantt_track',
  createTask: 'gantt_create_task',
  capture: 'gantt_capture',
  suggestLanding: 'gantt_suggest_landing',
  deleteTask: 'gantt_delete_task',
  search: SEARCH_TOOL_NAME,
}

/** Date parameters shared by the task create/update/decompose schemas. */
const DATE_PROPERTIES = {
  startDate: { type: 'string', description: '可选，YYYY-MM-DD。' },
  endDate: { type: 'string', description: '可选，YYYY-MM-DD。' },
}

/** Full task metadata parameters shared by the task tool schemas. */
const METADATA_PROPERTIES = {
  lane: { type: 'string', description: '可选，泳道。' },
  dep: { type: 'string', description: '可选，依赖（通常为 node:... 或任务编号）。' },
  landing: { type: 'string', description: '可选，落点。' },
  estimate: { type: 'string', description: '可选，预计耗时，如 30min。' },
  category: { type: 'string', description: '可选，A/B 类或自定义分类。' },
  inspiration: { type: 'string', description: '可选，灵感来源。' },
  links: {
    type: 'array',
    description: '可选，链接数组，最多 20 条；传空数组清空。',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        type: { type: 'string', enum: [...LINK_TYPES], description: '链接类型。' },
        ref: { type: 'string', description: '链接目标。' },
        label: { type: 'string', description: '可选，显示名。' },
      },
      required: ['type', 'ref'],
    },
  },
  tags: { type: 'array', items: { type: 'string' }, description: '可选，标签数组，最多 20 个；传空数组清空。' },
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
  const id = resolveTaskId(store, args.id)
  /** @type {Record<string, unknown>} */
  const patch = {}
  for (const field of [
    'title', 'description', 'status', 'progress', 'doneWhen', 'blockedReason',
    'startDate', 'endDate', 'lane', 'dep', 'landing', 'estimate', 'category', 'inspiration', 'links', 'tags',
  ]) {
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
 * @param {'track' | 'create' | 'capture'} purpose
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
 * @param {'track' | 'create' | 'capture'} purpose
 * @returns {never}
 */
function landingRefusal(store, decision, purpose) {
  const labels = landingLabels(store)
  const head = decision.decision === 'reuse'
    ? `树内已有 ${labels.labelOf(/** @type {string} */ (decision.attachId))} ${labels.titleOf(/** @type {string} */ (decision.attachId))} 覆盖此工作（${decision.reason}）：请直接 gantt_track 到它，或在标题里写出差异后重试。`
    : decision.decision === 'orphan'
      ? `全树没有覆盖此工作的节点（${decision.reason}）。可挂支线候选：`
      : `本轮落点无法唯一判定，未写入（${decision.reason}）。候选：`
  const lines = [head, ...landingCandidateLines(decision, labels)]
  if (purpose !== 'track') {
    lines.push(decision.decision === 'orphan'
      ? '下一轮带 parent/id 重调本工具（gantt_capture 传 id），或请用户在工作台定位后告知点号。'
      : '下一轮带 parent/id 重调本工具（gantt_capture 传 id）。')
  } else {
    lines.push('下一轮带 id 重调 gantt_track；如属新工作，改用 gantt_create_task / gantt_capture 落地。')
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
    noteClassification(store, exec, TOOL_NAMES.track, 'write', summary, decision)
    if (decision.decision === 'empty') throw new GanttError('任务树为空，无法判定落点；请先建支线，或带 id 重调。')
    if (!decision.decisive) landingRefusal(store, decision, 'track')
    landed = decision
    taskId = decision.scores.best.id
  }
  const event = store.recordTrack({ taskId, sessionId: sessionIdOf(exec), turn: currentTurn(exec), detail: summary })
  if (explicit !== null) noteResolution(store, exec, TOOL_NAMES.track, 'track', taskId, taskId)
  const task = /** @type {any} */ (store.getNode(event.taskId))
  const recorded = event.turn === null ? '轮次未知' : `第 ${event.turn} 轮`
  const reason = landed === null ? '' : `（按内容最贴合：${landed.reason}）`
  return { ok: true, message: `已记录本轮与 ${taskLabel(task)} ${task.title} 的关联（${recorded}）${reason}。` }
}

/**
 * Capture an unshaped idea as a new child of the reference/focused task: no
 * completion standard, no schedule — just a title plus the words that sparked
 * it (required), kept verbatim in `inspiration`. Shaping (a doneWhen, real
 * dates) happens later, when the idea is picked up. Without a reference and a
 * focus, the landing classifier decides the container.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function capture(store, args, exec) {
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  const inspiration = typeof args.inspiration === 'string' ? args.inspiration.trim() : ''
  if (inspiration === '') throw new GanttError('inspiration is required')
  if (title === '') throw new GanttError('title is required')
  const explicit = explicitTarget(store, args, exec)
  /** @type {LandingDecision | null} */
  let landed = null
  /** @type {string} */
  let containerId
  if (explicit !== null) {
    containerId = explicit
  } else {
    const { decision } = landingDecisionOf(store, args, 'capture')
    if (decision.decision === 'empty') {
      noteClassification(store, exec, TOOL_NAMES.capture, 'write', title, decision)
      throw new GanttError('任务树为空，无法判定落点；请先建支线，或带 id 重调。')
    }
    if (decision.decision === 'reuse' || !decision.decisive) {
      noteClassification(store, exec, TOOL_NAMES.capture, 'write', title, decision)
      landingRefusal(store, decision, 'capture')
    }
    landed = decision
    containerId = /** @type {string} */ (decision.attachId)
  }
  const container = /** @type {any} */ (store.getNode(containerId))
  const origin = originOf(exec)
  // The verbatim words are the idea-tier marker — the Inspiration label and
  // the unshaped row both key on them — so a capture without them is not a
  // capture: the row would look like an ordinary task forever.
  const created = /** @type {import('./tree.js').TaskNode} */ (store.create({
    parentId: containerId,
    title: args.title,
    description: args.description,
    inspiration,
    category: args.category,
    lane: args.lane,
    dep: args.dep,
    landing: args.landing,
    estimate: args.estimate,
    links: args.links,
    tags: args.tags,
    status: 'todo',
  }))
  // create() records no origin of its own; write the trajectory explicitly and
  // leave a track event on the container so its workbench shows the capture.
  store.recordOrigin(created.id, 'create', origin, landed === null
    ? `在 ${taskLabel(container)} 下捕捉灵感`
    : `落地判定 ${landed.decision}：${landed.reason}`)
  if (origin !== undefined) {
    store.recordTrack({
      taskId: containerId,
      sessionId: origin.sessionId,
      turn: origin.turn,
      detail: `captured idea ${taskLabel(created)} ${created.title}`,
    })
  }
  if (landed !== null) {
    noteClassification(store, exec, TOOL_NAMES.capture, 'write', title, landed, { createdTaskId: created.id, createdTitle: created.title })
  } else {
    noteResolution(store, exec, TOOL_NAMES.capture, 'capture', containerId, containerId)
  }
  const recorded = origin === undefined ? '' : '\n已自动记录会话与轮次索引。'
  const landedNote = landed === null ? '' : `（${landed.reason}）`
  const landedPrefix = landed === null ? '已在' : '已按落地判定在'
  return {
    ok: true,
    message: `${landedPrefix} ${taskLabel(container)} ${container.title} 下捕捉灵感 ${taskLabel(created)} ${created.title}（未定型：灵感原话已记录，无完成标准，日期为占位）${landedNote}。${recorded}`,
  }
}

/**
 * Create a task: as the last child of `parent`, as the last sibling of the
 * `id` reference, or — with neither given in a no-focus conversation — where
 * the landing classifier decides. A decisive landing writes directly and
 * says why; anything else hands the candidates back.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @returns {{ ok: boolean, message: string }}
 */
function createTask(store, args, exec) {
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (title === '') throw new GanttError('title is required')
  const origin = originOf(exec)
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
  return [
    {
      name: TOOL_NAMES.context,
      description: '读取用户的甘特图任务树，以及本会话当前聚焦的任务：该任务到支线根的链路、完成标准、直接子任务、最近的会话与轮次轨迹。聚焦状态免探测：系统提示含「甘特图聚焦上下文」块即已聚焦（链路已注入），无块即无聚焦；无聚焦会话的开场用 gantt_suggest_landing（附第一层概览与落点建议），不要用本工具探测聚焦状态。本工具用于：传 id 按父任务逐层下钻——就算找不到最细分的任务，先找到它的 parent 再逐层往下即可；未聚焦且要读概览时，可传 for=一句话标题在概览后附全树落点建议。树自上次读取未变化时只回一行提示（沿用上次读取结果即可）；需要完整重读时传 full。查关键词或某时间段完成的任务用 gantt_search，不要逐层翻全树。拆解任务或回答任务问题前，提示中的材料不够时再调用。传 view 可改读其他只读视图：brief=每日简报、day=日计划、export=上下文导出、health=使用健康、timeline=健康指标时序；配合 date/days/root/limit。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          full: { type: 'boolean', description: '可选，强制返回完整上下文；默认树未变化时只回一行提示。' },
          id: { type: 'string', description: '可选，下钻父任务：内部 id、点号 id 或编号（如 1.12）；传入时返回该任务下一层的子任务概览，带「N 个子任务」后缀的条目可继续下钻。' },
          for: { type: 'string', description: '可选，一句话标题：未聚焦时附上这块新工作的全树落点建议（gantt_suggest_landing 的同款判定）。' },
          view: { type: 'string', enum: ['brief', 'day', 'export', 'health', 'timeline'], description: '可选，改读只读视图：brief=每日简报、day=日计划、export=上下文导出、health=使用健康、timeline=健康指标时序；省略时读聚焦/概览上下文。' },
          date: { type: 'string', description: '可选，YYYY-MM-DD；view=brief/day/export 的日期，默认今天。' },
          days: { type: 'integer', description: '可选，1–365；view=health 默认 30，view=timeline 默认 90。' },
          root: { type: 'string', description: '可选；view=export 的根任务（内部 id、点号 id 或编号）。' },
          limit: { type: 'integer', description: '可选；view=export 的字符上限，默认 12000，范围 1000–60000。' },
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
        // default context. A `for` landing suggestion is per-query the same
        // way.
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
        const forTitle = typeof args.for === 'string' ? args.for : ''
        const hasForTitle = forTitle.trim() !== ''
        const forDecision = hasForTitle ? suggestLanding(store.listRows(), { title: forTitle }) : undefined
        const markdown = await contextMarkdown(store, sessionId, titles, forTitle, forDecision)
        const focusId = sessionId === '' ? null : store.focusOf(sessionId)
        if (hasForTitle) {
          noteClassification(store, exec, TOOL_NAMES.context, 'context_for', forTitle, /** @type {LandingDecision | LandingEmpty} */ (forDecision))
          noteUsage(store, exec, {
            kind: 'context',
            tool: TOOL_NAMES.context,
            taskId: focusId ?? '',
            result: 'suggest',
            meta: { mode: 'suggest', focus: focusId !== null, chars: markdown.length },
          })
          return { ok: true, markdown }
        }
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
      description: '把一个甘特图任务拆成子任务并写入任务树。父任务用 gantt_context 返回的聚焦任务；每个子任务必须有可验证的完成标准（doneWhen），单次最多 100 个，层级不设上限。写入会自动记录本会话 id 与轮次索引。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '父任务：内部 id、点号 id 或编号（如 1.1.1）。' },
          planDate: { type: 'string', description: '可选，YYYY-MM-DD，只作为子任务默认起止日期。' },
          summary: { type: 'string', description: '可选，这次拆解的说明（写入任务轨迹）。' },
          children: {
            type: 'array',
            description: '要创建的子任务（1–100 个）。',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                title: { type: 'string', description: '子任务标题。' },
                doneWhen: { type: 'string', description: '可验证的完成标准：做完了吗？怎么证明？' },
                description: { type: 'string', description: '可选，子任务描述（纯文本或 markdown，最多 4000 字符）。' },
                progress: { type: 'integer', description: '可选，0–100 的进度。' },
                ...DATE_PROPERTIES,
                ...METADATA_PROPERTIES,
                status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，默认 todo；status 为 blocked 时必须同时给出 blockedReason。' },
                blockedReason: { type: 'string', description: '可选；status 为 blocked 时必填，说明卡在什么上（最多 500 字符）。' },
              },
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
      description: '更新一个甘特图任务的状态、进度、标题、描述、完成标准、起止日期或完整元数据（tags、links、lane、dep、landing、estimate、category、inspiration）。标记 done 会自动记录完成它的会话与轮次；用 summary 写完成证据或更新说明。设为 blocked 时必须在同一次写入里给出 blockedReason（卡在哪）；waiting 表示工作已完成、等验证或等时间点，不是逾期。moveTo 把任务移动到指定容器下作为其末位子任务（误挂纠错出口：模型判定或人工复核发现挂错位置时用它换父）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '任务：内部 id、点号 id 或编号（如 1.1.1）。' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，新状态；cancelled 表示废弃，不计入父任务进度；blocked 需要同时给 blockedReason。' },
          progress: { type: 'integer', description: '可选，0–100 的进度。' },
          blockedReason: { type: 'string', description: '可选；status 为 blocked 时必填，说明卡在什么上（最多 500 字符）；离开 blocked 时自动清空。' },
          title: { type: 'string', description: '可选，新标题。' },
          description: { type: 'string', description: '可选，新描述（纯文本或 markdown，最多 4000 字符；传空字符串清空）。' },
          doneWhen: { type: 'string', description: '可选，新的完成标准。' },
          ...DATE_PROPERTIES,
          ...METADATA_PROPERTIES,
          moveTo: { type: 'string', description: '可选，移动到哪条支线或任务下：内部 id、点号 id 或编号（如 1 或 1.4.3）；任务会变成它的末位子任务，编号按新位置取槽位，其余任务编号不变。' },
          summary: { type: 'string', description: '可选，完成证据或更新说明（写入任务轨迹）。' },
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
        return updateTask(store, args, exec)
      },
    },
    {
      name: TOOL_NAMES.track,
      description: '记录本轮到甘特图任务的轨迹关联：本轮没有任务树写入时用它收尾。不传 id 时默认使用本会话的聚焦任务；无聚焦时按 summary 内容在全树里找最贴合的任务，拿不准会回候选清单，下一轮带 id 重调。写入会自动记录本会话 id 与轮次索引。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '任务：内部 id、点号 id 或编号（如 1.1.1）；省略时使用本会话的聚焦任务。' },
          summary: { type: 'string', description: '本轮做了什么（写入任务轨迹）。' },
        },
        required: ['summary'],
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
        return track(store, args, exec)
      },
    },
    {
      name: TOOL_NAMES.createTask,
      description: '创建一个任务并写入任务树，落点三选一：传 parent=容器 → 作为其末位子任务；传 id=参照任务 → 在其同级末尾追加（编号取固定槽位，已有同级编号不变）；两者都不传且本会话有聚焦 → 聚焦任务的同级。无聚焦且不传时由插件按标题在全树判定落点：判定唯一会直接写入并说明理由，拿不准会拒绝写入并回 ≤3 个候选，下一轮带 parent/id 重调。至少给出 title，建议同时给出可验证的 doneWhen。status 为 blocked 时必须同时给出 blockedReason。写入会自动记录本会话 id 与轮次索引。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          parent: { type: 'string', description: '父容器：内部 id、点号 id 或编号（如 1 或 1.4.3）；传入时新任务作为它的末位子任务，与 id 二选一。' },
          id: { type: 'string', description: '参照任务：内部 id、点号 id 或编号（如 1.1.1）；新任务追加在其同级末尾。' },
          title: { type: 'string', description: '新同级任务的标题。' },
          doneWhen: { type: 'string', description: '可选，可验证的完成标准：做完了吗？怎么证明？' },
          description: { type: 'string', description: '可选，说明或备注。' },
          progress: { type: 'integer', description: '可选，0–100 的进度。' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，默认 todo；blocked 需要同时给 blockedReason。' },
          blockedReason: { type: 'string', description: '可选；status 为 blocked 时必填，说明卡在什么上（最多 500 字符）。' },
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
      name: TOOL_NAMES.capture,
      description: '把一条未定型的灵感捕捉进任务树：在 id 所指的支线或任务下创建子任务，不写完成标准、不排期（日期为占位），灵感原话放进 inspiration 字段，之后由人挑时间定型。与 gantt_create_task 的分工：create_task 是已定型任务（建议带 doneWhen），capture 是先落账后定型。不传 id 时默认捕捉到本会话聚焦任务之下；无聚焦时由插件按标题判定容器，拿不准会回候选清单，下一轮带 id 重调。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '捕捉到哪条支线或任务下：内部 id、点号 id 或编号（如 1 或 1.4）；省略时使用本会话的聚焦任务。' },
          title: { type: 'string', description: '一句话标题。' },
          inspiration: { type: 'string', description: '灵感原话或来源，尽量原样保留；必填，它是灵感池与未定型标记的依据。' },
          description: { type: 'string', description: '可选，补充说明（最多 4000 字符）。' },
          category: { type: 'string', description: '可选，类别。' },
          lane: { type: 'string', description: '可选，泳道。' },
          dep: { type: 'string', description: '可选，依赖（通常为 node:... 或任务编号）。' },
          landing: { type: 'string', description: '可选，落点。' },
          estimate: { type: 'string', description: '可选，预计耗时，如 30min。' },
          links: METADATA_PROPERTIES.links,
          tags: METADATA_PROPERTIES.tags,
        },
        required: ['title', 'inspiration'],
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
        return capture(store, args, exec)
      },
    },
    {
      name: TOOL_NAMES.suggestLanding,
      description: '预判一块新工作在任务树上的落点（只读，不写入）：传一句话标题（可加 doneWhen/description），返回全树判定——唯一时给出建议父容器与理由，并列时给出 ≤3 个候选（各自标明作为子任务还是同级），全树无覆盖时说明无强归属。无聚焦会话把它当开场第一步：返回附第一层概览（等价 gantt_context 的无聚焦概览），一次调用同时拿到判定与树概览；判定唯一可直接 gantt_create_task / gantt_capture 落账（同一判定自动写入），拿不准按候选带 parent/id 重调。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: '新工作的一句话标题。' },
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
        const lines = [`# 落点建议（${title}）`, ...landingAdviceLines(store, decision)]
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
      description: '删除一个甘特图任务及其全部子任务（永久，无法恢复）。必须传 id；只在用户明确要求删除时使用。关联知识条目只解绑、不删除；删除会在父任务轨迹里留一条记录。',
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
