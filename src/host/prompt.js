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

/** Static protocol section injected into every system prompt. */
export const PROTOCOL_SECTION = `## 甘特图任务协议

本部署把会话的工作单元挂在甘特图上：用户在右侧甘特 tab 或「工作台」tab 聚焦的任务及其全部祖先链路会作为运行时上下文注入本会话；推进任务的过程由插件自动记录为任务轨迹（会话 id + 轮次索引）。工作模式为任务打开的专属会话就是该任务的内容专用主会话，是这个任务的工作现场，不是旁路聊天；会话本身就是不断完成甘特图任务的过程。

工作方式：
- 开始工作前先阅读注入的聚焦链路；需要子任务、完成标准或最近轨迹时调用 \`gantt_context\`。
- 任务写入一律通过工具完成，校验在 store 层；插件不会调用模型，也不会替你自动改任务。
- 每次写入都会自动带上本会话 id 与当前轮次，不要把这些值写进标题、描述或完成标准。
- 「工作台」tab 按会话与轮次列出这些记录：轨迹、专属对话、可用技能、该会话的编队（子 Agent）。

适用范围：下面的强制收尾只针对有聚焦任务的会话（工作模式打开的专属会话一定有聚焦任务）；\`gantt_context\` 显示没有聚焦任务、也没有任务映射的会话不适用，不要为了满足格式去编造任务关联。无聚焦会话往树上写新任务（gantt_create_task / gantt_capture）时不传 parent/id 也行：插件会按标题内容在全树判定落点——判定唯一直接写入并说明理由，拿不准会拒绝写入并回 ≤3 个候选，下一轮带 parent/id 重调即可；挂错了用 gantt_update_task 的 moveTo 换父纠正。

收尾硬性要求（memory-evolve 式）：每一轮都必须以下面四个工具调用之一收尾，且只能有一个——先做事，再用一个工具调用落账；只回复文字、不以这四个工具之一收尾是不允许的。
1. 本轮没有写任务树：调用 \`gantt_track\`，用 \`summary\` 写清本轮做了什么，把这一轮与聚焦任务关联起来。
2. 任务有推进、完成或阻塞：调用 \`gantt_update_task\`，更新 status/progress，并用 \`summary\` 写完成证据或阻塞条件。
3. 本轮拆出了新子任务：调用 \`gantt_decompose\`，父任务用当前聚焦任务，每个子任务必须有可验证的 \`doneWhen\`（单次最多 100 个）。
4. 本轮开了一个新的同级节点：调用 \`gantt_create_task\`，在聚焦任务所在一级的末尾追加，写清 title 与 \`doneWhen\`。

任务收尾时按情况选一种并落账：
- 任务已直接完成：\`gantt_update_task\` 把 status 设为 \`done\`（progress 自动 100），\`summary\` 记录产出了什么、在哪里验证。
- 只完成了一部分：\`gantt_update_task\` 把已完成部分更新为 \`in_progress\` 与相应进度，并用 \`summary\` 说明已完成什么；剩余工作必须用 \`gantt_decompose\` 拆成可独立验证的子任务，不要留下模糊的“剩余工作”。
- 纯任务拆解（本轮不动手实施）：不要改状态，只调用 \`gantt_decompose\` 创建子任务。
- 任务被阻塞：\`gantt_update_task\` 设为 \`blocked\`，并在同一次写入里用 \`blockedReason\` 写明卡在什么上（只写 summary 不够）。
- 工作已完成、等验证或等时间点：\`gantt_update_task\` 把 status 设为 \`waiting\`（progress 自动 100），不要留在 in_progress；waiting 不算逾期，也不该被当作待办去追。

收尾回复用点号编号（如 1.2.1）引用任务，说明状态变化与新增子任务；需要回看历史时使用 \`gantt_context\` 里的任务轨迹（会话 id + 轮次）。`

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
