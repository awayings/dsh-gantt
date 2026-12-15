// The task-day 08:00 recompute timer.

import { nextEightAm, todayIso } from '../clock.js'
import { computeDailyBrief } from './brief.js'
import { recordTreeSnapshot } from './changes.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */

/**
 * Recompute today's report every task-day 08:00; returns an idempotent disposer.
 * @param {GanttStore} store
 * @returns {() => void}
 */
export function startScheduler(store) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  const schedule = () => {
    timer = setTimeout(() => {
      // The morning pass also refreshes today's tree-quality snapshot, so the
      // metric timeline gains one row per day the host is alive.
      try {
        computeDailyBrief(store, todayIso(), { source: 'auto' })
        recordTreeSnapshot(store)
      } finally { schedule() }
    }, nextEightAm(new Date()).getTime() - Date.now())
    timer.unref()
  }
  schedule()
  return () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
}
