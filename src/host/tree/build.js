// Tree building, parent rollups, and the stats summary.

import { todayIso } from '../clock.js'

/** @typedef {import('./refs.js').TaskKind} TaskKind */
/** @typedef {import('./refs.js').TaskStatus} TaskStatus */
/** @typedef {import('./links.js').TaskLink} TaskLink */

/**
 * A task row as exposed by the API (camelCase, links already parsed).
 * @typedef {object} TreeTask
 * @property {string} id
 * @property {string | null} parentId
 * @property {string} title
 * @property {string} description
 * @property {TaskStatus} status
 * @property {number} progress
 * @property {string} startDate
 * @property {string} endDate
 * @property {number} sortOrder
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {TaskKind} kind
 * @property {string} ref
 * @property {string} state
 * @property {string} lane
 * @property {string} dep
 * @property {string} doneWhen
 * @property {string} landing
 * @property {string} estimate
 * @property {string} category
 * @property {string} inspiration
 * @property {TaskLink[]} links
 * @property {string[]} tags
 * @property {string} source
 * @property {string} operatorId
 * @property {string} completedById
 * @property {string} report
 * @property {string} blockedReason
 * @property {string | null} workSessionId
 */

/**
 * A task row placed in the nested tree, with its hierarchy number and rollups.
 * The number is the task's permanent slot under its parent (`sortOrder + 1`),
 * not its position among the current siblings: deleting a sibling leaves the
 * other numbers untouched.
 * @typedef {TreeTask & { number: string, hasChildren: boolean, children: TreeTaskNode[],
 *   blockedBy: BlockedBy | null }} TreeTaskNode
 */

/**
 * The task a blocked node is actually stuck on: the nearest blocking task in
 * document order. A blocked leaf points at itself; a parent whose derived
 * status is blocked carries its blocked child's `blockedBy`, so a rolled-up
 * branch names the leaf that has to move. Derived at read time, never stored.
 * @typedef {object} BlockedBy
 * @property {string} id
 * @property {string} number
 * @property {string} title
 * @property {string} reason
 */

/**
 * Derive the read-time status of a task that owns children.
 *
 * The rule follows the tracker's own renderer for parents that carry a raw
 * tracker state, in this order: every child done → done; the parent's own state
 * is 进行 → in_progress; any child blocked → blocked; any child in_progress or
 * done → in_progress; every unfinished active child waiting (and at least one
 * waiting) → waiting; otherwise todo. Manual parents (state === '') keep the
 * child-only rule: every child done → done, any blocked child → blocked, any
 * in_progress child → in_progress, every unfinished active child waiting →
 * waiting, positive rolled-up progress → in_progress, else todo. Waiting wins
 * over the progress rule so a branch whose remaining work waits for
 * verification reads waiting instead of in_progress. Cancelled children are
 * dropped before the rule: they neither hold a parent open nor count towards
 * its progress, and a parent whose children are all cancelled is itself
 * cancelled. `progress` is the mean of the active children.
 * @param {{ status: TaskStatus }[]} children
 * @param {number} progress
 * @param {string} [state] the parent's own normalized tracker state ('' for manual)
 * @returns {TaskStatus}
 */
export function deriveSummaryStatus(children, progress, state = '') {
  const active = children.filter(child => child.status !== 'cancelled')
  if (children.length > 0 && active.length === 0) return 'cancelled'
  if (children.length > 0 && active.every(child => child.status === 'done')) return 'done'
  const allWaiting = active.length > 0
    && active.some(child => child.status === 'waiting')
    && active.every(child => child.status === 'done' || child.status === 'waiting')
  if (state !== '') {
    if (state === '进行') return 'in_progress'
    if (active.some(child => child.status === 'blocked')) return 'blocked'
    if (active.some(child => child.status === 'in_progress' || child.status === 'done')) return 'in_progress'
    if (allWaiting) return 'waiting'
    return 'todo'
  }
  if (active.some(child => child.status === 'blocked')) return 'blocked'
  if (active.some(child => child.status === 'in_progress')) return 'in_progress'
  if (allWaiting) return 'waiting'
  if (progress > 0) return 'in_progress'
  return 'todo'
}

/**
 * Recompute a node's cached rollup fields from its current children, applying
 * the documented child rules. `buildTree` runs it on the full tree; read-time
 * tag filtering runs it again on the pruned children so a filtered parent still
 * summarizes the subtree the caller can see. The caller guarantees that
 * `node.children` is non-empty.
 * @param {TreeTaskNode} node
 * @returns {void}
 */
export function rollupNode(node) {
  const { children } = node
  const active = children.filter(child => child.status !== 'cancelled')
  const rollup = active.length > 0 ? active : children
  node.startDate = rollup.reduce((min, child) => (child.startDate < min ? child.startDate : min), rollup[0].startDate)
  node.endDate = rollup.reduce((max, child) => (child.endDate > max ? child.endDate : max), rollup[0].endDate)
  node.progress = active.length === 0 ? 0 : Math.round(active.reduce((sum, child) => sum + child.progress, 0) / active.length)
  node.status = deriveSummaryStatus(children, node.progress, node.state)
}

/**
 * Build the nested tree, assigning hierarchical numbers from each row's
 * permanent slot (`sortOrder`) and computing rollup fields. Siblings are
 * ordered by that slot, then by creation time and id.
 * @param {TreeTask[]} rows
 * @returns {TreeTaskNode[]}
 */
export function buildTree(rows) {
  const ids = new Set(rows.map(row => row.id))
  /** @type {Map<string | null, TreeTask[]>} */
  const byParent = new Map()
  for (const row of rows) {
    const parentId = row.parentId && ids.has(row.parentId) ? row.parentId : null
    const siblings = byParent.get(parentId)
    if (siblings) siblings.push({ ...row, parentId })
    else byParent.set(parentId, [{ ...row, parentId }])
  }
  for (const siblings of byParent.values()) {
    siblings.sort((left, right) => (
      left.sortOrder - right.sortOrder
      || left.createdAt.localeCompare(right.createdAt)
      || left.id.localeCompare(right.id)
    ))
  }

  /**
   * @param {string | null} parentId
   * @param {string} prefix
   * @returns {TreeTaskNode[]}
   */
  const build = (parentId, prefix) => (byParent.get(parentId) ?? []).map((row) => {
    const slot = row.sortOrder + 1
    const number = prefix ? `${prefix}.${slot}` : String(slot)
    const children = build(row.id, number)
    /** @type {TreeTaskNode} */
    const node = { ...row, number, hasChildren: children.length > 0, children, blockedBy: null }
    if (children.length > 0) rollupNode(node)
    node.blockedBy = blockedByOf(node)
    return node
  })

  return build(null, '')
}

/**
 * The blocking task of one rolled-up node. A blocked leaf points at itself; a
 * parent whose derived status is blocked takes the first blocked child's
 * `blockedBy`, because that child already resolved the blocking leaf. Any other
 * status carries none.
 * @param {TreeTaskNode} node
 * @returns {BlockedBy | null}
 */
function blockedByOf(node) {
  if (node.status !== 'blocked') return null
  if (node.children.length === 0) {
    return { id: node.id, number: node.number, title: node.title, reason: node.blockedReason }
  }
  // A blocked parent always has a blocked child (deriveSummaryStatus), and that
  // child already resolved the blocking leaf, so the first one carries the
  // answer without a defensive branch.
  const blockedChild = /** @type {TreeTaskNode} */ (node.children.find(child => child.blockedBy !== null))
  return blockedChild.blockedBy
}

/**
 * Flatten a forest depth-first into document order.
 * @param {TreeTaskNode[]} nodes
 * @param {TreeTaskNode[]} [output]
 * @returns {TreeTaskNode[]}
 */
export function flattenTree(nodes, output = []) {
  for (const node of nodes) {
    output.push(node)
    flattenTree(node.children, output)
  }
  return output
}

/**
 * @typedef {object} TaskStats
 * @property {number} total
 * @property {number} done
 * @property {number} inProgress
 * @property {number} waiting
 * @property {number} blocked
 * @property {number} cancelled
 * @property {number} overdue
 * @property {number} progress
 */

/**
 * Summarize every task in the forest for the snapshot's stats bar.
 * @param {TreeTaskNode[]} nodes
 * @returns {TaskStats}
 */
export function summarize(nodes) {
  const flat = flattenTree(nodes)
  const today = todayIso()
  let done = 0
  let inProgress = 0
  let waiting = 0
  let blocked = 0
  let cancelled = 0
  let overdue = 0
  for (const task of flat) {
    if (task.status === 'done') done += 1
    else if (task.status === 'cancelled') cancelled += 1
    else {
      if (task.status === 'in_progress') inProgress += 1
      if (task.status === 'waiting') waiting += 1
      if (task.status === 'blocked') blocked += 1
      // Waiting work is not overdue: it is done and only awaiting verification or
      // a scheduled moment, so chasing it as late would be wrong.
      if (task.status !== 'waiting' && task.endDate < today) overdue += 1
    }
  }
  const active = flat.length - cancelled
  return {
    total: flat.length,
    done,
    inProgress,
    waiting,
    blocked,
    cancelled,
    overdue,
    progress: active === 0 ? 0 : Math.round((done / active) * 100),
  }
}
