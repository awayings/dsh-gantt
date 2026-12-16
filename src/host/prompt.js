// Model-facing task protocol and per-conversation background context.
//
// The static protocol section teaches every conversation how a Gantt task is
// finished: close each round with exactly one of gantt_track, gantt_update_task,
// gantt_decompose, or gantt_create_task — complete the task, advance it, open
// subtasks, open a sibling, or record the round without a tree write. The
// dynamic context registers the focused task's ancestor chain and its recent
// trajectory for the calling conversation; DSH materializes a new
// runtime-context snapshot only when the rendered text changes, so the cache
// prefix stays stable while the focus moves.

import { agentNameMap } from './store/agents.js'
import { knowledgeForFocus } from './store/knowledge.js'
import { flattenTree } from './tree.js'
import { findFocus, focusChain, renderFocusChain, renderFocusDetail, renderTrajectory } from './tree/chain.js'

/** @typedef {import('./store.js').GanttStore} GanttStore */

/** Static protocol section injected into every system prompt. Kept to the two
 * flow policies: how a no-focus conversation opens (one suggest call for the
 * landing decision and the first-level overview, focus state read off the
 * injected block instead of probed) and how a focused conversation closes a
 * round. Detailed tool semantics live in each tool description (fetched on
 * demand through toolbox), so the always-on prompt stays small. */
export const PROTOCOL_SECTION = `## 甘特图任务协议

聚焦免探测：提示含「甘特图聚焦上下文」块即已聚焦，无块即无聚焦。
- 无聚焦新工作：先 \`gantt_suggest_landing\`（附第一层概览）；判定唯一 → \`gantt_create_task\`/\`gantt_capture\` 落账，拿不准按候选带 parent/id 重调一次。
- 聚焦/任务映射会话每轮收尾：必须以一次甘特写工具调用落账，不能只回文字结束。写树用 \`gantt_update_task\`、\`gantt_decompose\`、\`gantt_create_task\`、\`gantt_capture\`；没写树用 \`gantt_track\`，\`summary\` 写清本轮。
- 收尾状态：完成 → \`gantt_update_task\` 设 \`done\`，\`summary\` 写证据与验证；部分完成 → 更新 \`progress\` 后用 \`gantt_decompose\` 拆剩余；阻塞 → 设 \`blocked\` 并给 \`blockedReason\`；等验证/等时间 → 设 \`waiting\`。
收尾回复用点号编号（如 1.2.1）引用任务，说明状态变化与新增子任务。`

/** Content code points one injected knowledge entry renders, the most entries
 * one focus injects, and the block's total budget: knowledge is background, so
 * it must stay a bounded share of the prompt, never the bulk of it. */
const KNOWLEDGE_ENTRY_CHARS = 240
const KNOWLEDGE_MAX_ENTRIES = 5
const KNOWLEDGE_MAX_CHARS = 1200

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
 * @returns {string[]}
 */
function renderKnowledgeContext(store, tasks, focus) {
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
  const lines = [
    '',
    '## 相关任务知识（随聚焦自动注入）',
    '> 以下条目按当前聚焦任务、其上级链路与标签从知识库带出；与本轮无关时忽略。',
  ]
  let used = 0
  for (const entry of entries) {
    // A linked entry always names a task in the tree: deletion unlinks the
    // entry (task_id NULL) instead of removing it, so the label lookup holds.
    const linked = entry.taskId === null ? '标签匹配' : `任务 ${labels.get(entry.taskId)}`
    const head = `- [${entry.kind}] ${entry.title}（${linked} · ${entry.createdAt.slice(0, 10)}）`
    const body = `  ${knowledgeExcerpt(entry.content).split(/\r?\n/).join('\n  ')}`
    if (used > 0 && used + head.length + body.length > KNOWLEDGE_MAX_CHARS) break
    lines.push(head, body)
    used += head.length + body.length
  }
  return lines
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
  const events = store.trajectory({ taskId: focus.id, limit: 5 })
  return [
    '# 甘特图聚焦上下文',
    ...renderFocusChain(tasks, focus),
    ...renderFocusDetail(tasks, focus, agentNameMap(store.listAgents({ limit: 100 }))),
    ...renderKnowledgeContext(store, tasks, focus),
    '',
    '## 任务轨迹（会话与轮次）',
    ...(events.length === 0 ? ['（暂无会话记录）'] : renderTrajectory(events)),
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
