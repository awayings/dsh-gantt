// One-shot handoff from the conversation-sidebar task tree to the full Gantt
// page: select the task there and open its complete detail dialog.

let pending = null
let sequence = 0
/** @type {Set<() => void>} */
const listeners = new Set()

function notify() {
  for (const listener of [...listeners]) listener()
}

/**
 * Whether this host can switch the center column to the plugin's Gantt page.
 * @param {any} ctx
 * @returns {boolean}
 */
export function canOpenTaskDetail(ctx) {
  const layout = typeof ctx?.get === 'function' ? ctx.get('layout') : null
  return typeof layout?.selectPanel === 'function'
}

/**
 * The pending detail request, for `useSyncExternalStore`.
 * @returns {{ taskId: string, revision: number } | null}
 */
export function taskDetailSnapshot() {
  return pending
}

/**
 * Subscribe to detail requests.
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeTaskDetail(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Open a task on the Gantt page with its full detail dialog showing.
 * @param {any} ctx
 * @param {string} taskId
 * @returns {boolean} whether the page navigation started
 */
export function openTaskDetail(ctx, taskId) {
  const layout = typeof ctx?.get === 'function' ? ctx.get('layout') : null
  if (typeof layout?.selectPanel !== 'function' || typeof taskId !== 'string' || taskId === '') return false
  try {
    layout.selectPanel('gantt')
  } catch {
    return false
  }
  pending = { taskId, revision: ++sequence }
  notify()
  return true
}

/**
 * Drop a request once the Gantt page has handled it.
 * @param {number} revision the request revision that was handled
 * @returns {void}
 */
export function clearTaskDetail(revision) {
  if (pending?.revision !== revision) return
  pending = null
  notify()
}
