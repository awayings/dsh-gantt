// The layered tree overview behind the assistant `gantt_context` drill-down
// and the MCP `get_tree_overview` tool: roots only with a child status tally
// by default, the whole tree at two levels for the workers, or the one level
// below a chosen parent. Rendering is pure (tree/overview.js); this module owns
// parent resolution, the task-day clock, and the result shape.

import { todayIso } from '../clock.js'
import { flattenTree } from '../tree.js'
import { renderTreeOverview } from '../tree/overview.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */
/** @typedef {import('../tree.js').TaskNode} TaskNode */

/**
 * Render the layered overview. `parentId` is the internal id of the task to
 * drill into — the tool layers resolve point numbers and refs before calling —
 * or null for the whole tree. `levels` is the root-view depth: 1 (default)
 * renders roots with their child status tally, 2 adds every direct child. An
 * unknown id is a 404, matching every other task read.
 * @param {GanttStore} store
 * @param {string | null} [parentId]
 * @param {number} [levels] 1 or 2
 * @returns {{ parentId: string | null, markdown: string, chars: number }}
 */
export function treeOverview(store, parentId = null, levels = 1) {
  const tree = store.tree()
  const parent = parentId === null
    ? null
    : /** @type {TaskNode} */ (flattenTree(tree).find(node => node.id === store.requireRow(parentId).id))
  const markdown = renderTreeOverview(tree, parent, levels, todayIso())
  return { parentId: parent === null ? null : parent.id, markdown, chars: markdown.length }
}
