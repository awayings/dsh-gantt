// Layered overview of the task tree: the default view renders every root only,
// carrying the child count plus how many children are in progress or overdue —
// enough to see where the work is without listing 155 rows; a parent reference
// renders the one level below it, and `levels: 2` widens the root view to
// include direct children. Pure and deterministic: it never reads the clock
// (the caller passes today) and never touches the store.

import { blockedByText } from './blocked-by.js'
import { KIND_LABELS, STATUS_LABELS } from './chain.js'

/** @typedef {import('./build.js').TreeTaskNode} TreeTaskNode */

/**
 * The child marker of a root row: the child count plus the in-progress and
 * overdue tally. Cancelled children keep the count honest but never read as
 * overdue, and waiting children are not overdue either (their work is done and
 * only awaiting verification); a zero tally renders nothing extra.
 * @param {TreeTaskNode[]} children
 * @param {string} today
 * @returns {string}
 */
function childSummary(children, today) {
  if (children.length === 0) return ''
  const active = children.filter(child => child.status !== 'cancelled')
  const parts = []
  const inProgress = active.filter(child => child.status === 'in_progress').length
  const overdue = active.filter(child => child.status !== 'done' && child.status !== 'waiting' && child.endDate < today).length
  if (inProgress > 0) parts.push(`${inProgress} 进行中`)
  if (overdue > 0) parts.push(`${overdue} 逾期`)
  return ` · ${children.length} 个子任务${parts.length === 0 ? '' : `（${parts.join(' · ')}）`}`
}

/**
 * The overview line of one task: its point number, title, kind and status, plus
 * the child marker that marks it as drillable. The point number is the locator
 * every read tool accepts, so it — not the external ref — leads the line.
 * @param {TreeTaskNode} task
 * @param {number} depth the rendered indent, counting the view root as 1
 * @param {string} today task-day ISO date
 * @param {boolean} summarize render the child marker with its status tally
 * @returns {string}
 */
function overviewLine(task, depth, today, summarize) {
  const kind = KIND_LABELS[task.kind] ?? task.kind
  const status = STATUS_LABELS[task.status] ?? task.status
  const children = summarize
    ? childSummary(task.children, today)
    : (task.children.length === 0 ? '' : ` · ${task.children.length} 个子任务`)
  const blocked = blockedByText(task)
  const blockSuffix = blocked === '' ? '' : ` · ${blocked}`
  return `${'  '.repeat(depth - 1)}- ${task.number} ${task.title}（${kind} · ${status}）${children}${blockSuffix}`
}

/**
 * Render the layered overview as one markdown document. Without a parent it
 * covers the whole tree at `levels` (1 by default: roots only; 2 adds their
 * direct children); with a parent it covers the one level below that task.
 * The closing hint appears only when at least one rendered row is drillable.
 * @param {TreeTaskNode[]} tree
 * @param {TreeTaskNode | null} [parent]
 * @param {number} [levels] root-view depth: 1 or 2
 * @param {string} [today] task-day ISO date, for the overdue tally
 * @returns {string}
 */
export function renderTreeOverview(tree, parent = null, levels = 1, today = '') {
  /** @type {string[]} */
  const lines = []
  /** @type {TreeTaskNode[]} */
  let rows
  if (parent === null) {
    const depth = levels === 2 ? 2 : 1
    const tracks = tree.filter(task => task.kind === 'track').length
    const roots = tree.length - tracks
    const parts = []
    if (tracks > 0) parts.push(`${tracks} 条支线`)
    if (roots > 0) parts.push(`${roots} 个顶层任务`)
    const scope = depth === 2 ? '前两层' : '第一层'
    lines.push(parts.length === 0 ? `# 任务树概览（${scope}）` : `# 任务树概览（${parts.join(' · ')} · ${scope}）`, '')
    if (tree.length === 0) lines.push('（任务树为空。）')
    rows = []
    for (const root of tree) {
      lines.push(overviewLine(root, 1, today, depth === 1))
      rows.push(root)
      if (depth === 2) {
        for (const child of root.children) {
          lines.push(overviewLine(child, 2, today, false))
          rows.push(child)
        }
      }
    }
  } else {
    const kind = KIND_LABELS[parent.kind] ?? parent.kind
    const status = STATUS_LABELS[parent.status] ?? parent.status
    lines.push(`# ${parent.number} ${parent.title}（${kind} · ${status}）的下一层`, '')
    if (parent.children.length === 0) lines.push('（无子任务——已是最细一层。）')
    rows = parent.children
    for (const child of parent.children) lines.push(overviewLine(child, 1, today, false))
  }
  if (rows.some(task => task.children.length > 0)) {
    lines.push('', '带「N 个子任务」后缀的条目还有下一层，把它的点号作为下钻父任务再查一层即可。')
  }
  return `${lines.join('\n')}\n`
}
