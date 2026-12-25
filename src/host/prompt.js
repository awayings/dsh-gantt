// Model-facing task protocol and per-conversation background context.
//
// The static protocol section teaches every conversation how a Gantt task is
// finished: close each round with exactly one of gantt_update_task,
// gantt_decompose, gantt_create_task, gantt_delete_task, gantt_batch, or a
// summary-only gantt_update_task — complete the task, advance it, open
// subtasks, open a sibling, record an unshaped idea through create_task,
// batch several writes, delete a task, or record the round without a tree
// write. The
// dynamic context registers the focused task's ancestor chain and its recent
// trajectory for the calling conversation; DSH materializes a new
// runtime-context snapshot only when the rendered text changes, so the cache
// prefix stays stable while the focus moves.

import { agentNameMap } from './store/agents.js'
import { knowledgeForFocus } from './store/knowledge.js'
import { flattenTree } from './tree.js'
import { findFocus, focusChain, renderFocusChain, renderFocusChildren, renderFocusDetail, renderTrajectory } from './tree/chain.js'

/** @typedef {import('./store.js').GanttStore} GanttStore */

/** Static protocol section injected into every system prompt. Kept to the two
 * flow policies: how a no-focus conversation opens (one suggest call for the
 * landing decision and the first-level overview, focus state read off the
 * injected block instead of probed) and how a focused conversation closes a
 * round. Detailed tool semantics live in each tool description (fetched on
 * demand through toolbox), so the always-on prompt stays small. */
export const PROTOCOL_SECTION = `## 甘特图任务协议

聚焦免探测：提示含「甘特图聚焦上下文」块即已聚焦，无块即无聚焦。
- 无聚焦新工作：先 \`gantt_suggest_landing\`（附第一层概览；多候选自带紧凑上下文，可据此直接带 parent/id 调 \`gantt_create_task\` 或只传 summary 调 \`gantt_update_task\`，无需再调 \`gantt_context\`；完整详情才传 id 查）；判定唯一 → \`gantt_create_task\` 落账，拿不准按候选重调一次。
- 聚焦/任务映射会话每轮收尾：必须以一次甘特写工具调用落账，不能只回文字结束。单条用 \`gantt_update_task\`、\`gantt_decompose\`、\`gantt_create_task\`；多条写用 \`gantt_batch\`；删除用 \`gantt_delete_task\`；没写树用 \`gantt_update_task\` 只传 \`summary\`。
- 收尾状态：完成 → \`gantt_update_task\` 设 \`done\`，\`summary\` 写证据与验证；部分完成 → \`gantt_decompose\` 拆剩余（父级进度/状态自动汇总）；阻塞 → 设 \`blocked\` 并给 \`blockedReason\`；等验证/等时间 → 设 \`waiting\`。
收尾回复用点号编号（如 1.2.1）引用任务，说明状态变化与新增子任务。`

/** Content code points one injected knowledge entry renders, the most entries
 * one focus injects, and the block's total budget: knowledge is background, so
 * it must stay a bounded share of the prompt, never the bulk of it. */
const KNOWLEDGE_ENTRY_CHARS = 240
const KNOWLEDGE_MAX_ENTRIES = 5
const KNOWLEDGE_MAX_CHARS = 1200

/** Whole focus-block cap, confirmed by the owner as 6000 tokens. Counting one
 * code point per unit is conservative for this Chinese-heavy block; the
 * renderer trims by section instead of letting the prompt grow without bound. */
const FOCUS_MAX_CHARS = 6000
const FOCUS_TRIM_NOTE = '> 聚焦块已按 6000 字符预算裁剪；完整上下文用 gantt_context 读取。'

/** Code-point length, matching the knowledge and report excerpts.
 * @param {string} text @returns {number} */
function focusChars(text) {
  return [...text].length
}

/** Keep as many whole lines as fit.
 * @param {string[]} lines @param {number} maxChars @returns {string[]} */
function fitLines(lines, maxChars) {
  /** @type {string[]} */
  const kept = []
  let used = 0
  for (const line of lines) {
    const add = (kept.length === 0 ? 0 : 1) + focusChars(line)
    if (used + add > maxChars) break
    kept.push(line)
    used += add
  }
  return kept
}

/** Cut one entry body to {@link KNOWLEDGE_ENTRY_CHARS} code points.
 * @param {string} content
 * @returns {string}
 */
function knowledgeExcerpt(content) {
  const chars = [...content]
  return chars.length <= KNOWLEDGE_ENTRY_CHARS ? content : `${chars.slice(0, KNOWLEDGE_ENTRY_CHARS).join('')}…`
}

/** Render the knowledge a focus pulls in: entries linked to the focused task,
 * its nearest ancestor next, and entries sharing a tag with the chain — so the
 * material a conversation needs when it reaches a task arrives without asking.
 * Returns [] when the store holds nothing for this focus, which keeps the
 * snapshot byte-identical for every conversation that has no such knowledge.
 * @param {GanttStore} store
 * @param {import('./tree.js').TreeTaskNode[]} tasks
 * @param {import('./tree.js').TreeTaskNode} focus
 * @param {number} [maxChars] whole-section budget, never above the standard cap
 * @returns {string[]}
 */
function renderKnowledgeContext(store, tasks, focus, maxChars = KNOWLEDGE_MAX_CHARS) {
  const chain = focusChain(tasks, focus)
  /** @type {import('./store/knowledge.js').KnowledgeEntry[]} */
  let entries
  try {
    entries = knowledgeForFocus(store, {
      taskIds: chain.map(task => task.id).reverse(),
      tags: [...new Set(chain.flatMap(task => task.tags))],
      limit: KNOWLEDGE_MAX_ENTRIES,
    })
  } catch {
    // Supplementary context must never fail prompt assembly for the request.
    return []
  }
  if (entries.length === 0) return []
  const labels = new Map(flattenTree(tasks).map(task => [task.id, task.ref === '' ? task.number : task.ref]))
  const budget = Math.max(0, Math.min(maxChars, KNOWLEDGE_MAX_CHARS))
  const lines = [
    '',
    '## 相关任务知识（随聚焦自动注入）',
    '> 以下条目按当前聚焦任务、其上级链路与标签从知识库带出；与本轮无关时忽略。',
  ]
  let used = focusChars(lines.join('\n'))
  let count = 0
  for (const entry of entries) {
    // A linked entry always names a task in the tree: deletion unlinks the
    // entry (task_id NULL) instead of removing it, so the label lookup holds.
    const linked = entry.taskId === null ? '标签匹配' : `任务 ${labels.get(entry.taskId)}`
    const head = `- [${entry.kind}] ${entry.title}（${linked} · ${entry.createdAt.slice(0, 10)}）`
    const body = `  ${knowledgeExcerpt(entry.content).split(/\r?\n/).join('\n  ')}`
    const add = 1 + focusChars(head) + 1 + focusChars(body)
    if (used + add > budget) break
    lines.push(head, body)
    used += add
    count += 1
  }
  return count === 0 ? [] : lines
}

/** Fit the direct-child list into `remaining`, naming the omitted count. The
 * section boundary itself costs one newline.
 * @param {string[]} children @param {number} remaining @returns {string[]} */
function fitChildren(children, remaining) {
  const header = children[0]
  if (children.length === 1) return 1 + focusChars(header) <= remaining ? children : []
  const entries = children.slice(1)
  const total = entries.length
  let chars = 1 + focusChars(header)
  let picked = -1
  for (let k = 0; k < total; k += 1) {
    const omission = `  - …另有 ${total - k} 个直接子任务，完整列表见 gantt_context`
    if (chars + 1 + focusChars(omission) <= remaining) picked = k
    const add = 1 + focusChars(entries[k])
    if (chars + add > remaining) break
    chars += add
  }
  if (picked < 0) return []
  return [
    header,
    ...entries.slice(0, picked),
    `  - …另有 ${total - picked} 个直接子任务，完整列表见 gantt_context`,
  ]
}

/** Keep header, chain, and detail inside `budget`, clipping only the user
 * description when the fixed fields still fit.
 * @param {string} header
 * @param {string[]} chain
 * @param {import('./tree.js').TreeTaskNode[]} tasks
 * @param {import('./tree.js').TreeTaskNode} focus
 * @param {Map<string, string>} agents
 * @param {number} budget
 * @returns {string[]} */
function trimCore(header, chain, tasks, focus, agents, budget) {
  const withoutDescription = { ...focus, description: '' }
  const detail = renderFocusDetail(tasks, withoutDescription, agents, { children: false })
  const base = [header, ...chain, ...detail]
  const whole = [header, ...chain, ...renderFocusDetail(tasks, focus, agents, { children: false })]
  if (focusChars(whole.join('\n')) <= budget) return whole
  if (typeof focus.description === 'string' && focus.description !== '') {
    let room = budget - focusChars(base.join('\n')) - 7
    while (room > 1) {
      const text = `${[...focus.description].slice(0, room - 1).join('')}…`
      const clipped = { ...focus, description: text }
      const candidate = [header, ...chain, ...renderFocusDetail(tasks, clipped, agents, { children: false })]
      const size = focusChars(candidate.join('\n'))
      if (size <= budget) return candidate
      room -= Math.max(1, size - budget)
    }
  }
  if (focusChars(base.join('\n')) <= budget) return base
  // Ancestor standards alone can exceed the cap. The focused task's own
  // fields outrank its ancestors, so keep them and trim the chain.
  const room = budget - focusChars(detail.join('\n')) - 2
  const ancestors = room > 0 ? fitLines([header, ...chain], room) : []
  if (ancestors.length > 0) return [...ancestors, ...detail]
  return [header, ...fitLines(detail, Math.max(0, budget - focusChars(header) - 1))]
}

/** Render the automatic background context for one conversation: the focused
 * task's ancestor chain, its own detail, the knowledge the focus pulls in, and
 * its recent trajectory. Returns '' when the conversation has no focus, so DSH
 * materializes no snapshot.
 * @param {GanttStore} store
 * @param {unknown} sessionId
 * @returns {string}
 */
export function renderFocusContext(store, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return ''
  /** @type {string | null} */
  let focusId
  try {
    focusId = store.focusOf(sessionId)
  } catch {
    // A malformed session id must not fail prompt assembly for the request.
    return ''
  }
  const tasks = store.tree()
  const focus = findFocus(tasks, focusId)
  if (focus === null) return ''
  const agents = agentNameMap(store.listAgents({ limit: 100 }))
  const events = store.trajectory({ taskId: focus.id, limit: 5 })
  const header = '# 甘特图聚焦上下文'
  const chain = renderFocusChain(tasks, focus)
  const trajectory = [
    '',
    '## 任务轨迹（会话与轮次）',
    ...(events.length === 0 ? ['（暂无会话记录）'] : renderTrajectory(events)),
  ]
  const full = [
    header,
    ...chain,
    ...renderFocusDetail(tasks, focus, agents),
    ...renderKnowledgeContext(store, tasks, focus),
    ...trajectory,
  ].join('\n')
  if (focusChars(full) <= FOCUS_MAX_CHARS) return full

  // Reserve the pointer first, so appending it never pushes the block over.
  const budget = FOCUS_MAX_CHARS - focusChars(FOCUS_TRIM_NOTE) - 2
  const core = trimCore(header, chain, tasks, focus, agents, budget)
  let used = focusChars(core.join('\n'))
  const knowledge = renderKnowledgeContext(store, tasks, focus, Math.max(0, budget - used - 1))
  /** @type {{ knowledge: string[], trajectory: string[], children: string[] }} */
  const sections = { knowledge: [], trajectory: [], children: [] }
  if (knowledge.length > 0 && used + 1 + focusChars(knowledge.join('\n')) <= budget) {
    sections.knowledge = knowledge
    used += 1 + focusChars(knowledge.join('\n'))
  }
  let trajectoryFull = false
  const trajectoryRoom = budget - used
  if (trajectoryRoom > 0) {
    if (1 + focusChars(trajectory.join('\n')) <= trajectoryRoom) {
      sections.trajectory = trajectory
      used += 1 + focusChars(trajectory.join('\n'))
      trajectoryFull = true
    } else {
      const partial = fitLines(trajectory, trajectoryRoom - 1)
      if (partial.length > 1) {
        sections.trajectory = partial
        used += 1 + focusChars(partial.join('\n'))
      }
    }
  }
  // The child list is the bulk and owns the lowest priority: it gets what the
  // higher-priority sections leave, and the model reads the full list through
  // gantt_context when the pointer says entries were dropped.
  if (trajectoryFull) {
    const children = renderFocusChildren(focus)
    const room = budget - used
    if (1 + focusChars(children.join('\n')) <= room) sections.children = children
    else sections.children = fitChildren(children, room)
  }
  return [
    ...core,
    ...sections.children,
    ...sections.knowledge,
    ...sections.trajectory,
    '',
    FOCUS_TRIM_NOTE,
  ].join('\n')
}

/** Register the static protocol section and the dynamic focus context on the
 * host's system-prompt service. Interpolation is disabled because task titles
 * are user data and may contain brace sequences the renderer would reject.
 * @param {import('./routes/http.js').GanttContext} ctx
 * @param {GanttStore} store
 * @returns {void}
 */
export function installPrompt(ctx, store) {
  const prompt = /** @type {{ section: (section: unknown) => () => void, context: (context: unknown) => () => void }} */ (ctx.systemPrompt)
  ctx.effect(() => prompt.section({
    name: 'gantt:protocol',
    order: 700,
    text: PROTOCOL_SECTION,
    interpolate: false,
  }), 'gantt: task protocol section')
  ctx.effect(() => prompt.context({
    name: 'gantt:focus',
    order: 530,
    text: /** @param {any} context */ context => renderFocusContext(store, context?.agent?.session?.id),
    interpolate: false,
  }), 'gantt: focused task context')
}
