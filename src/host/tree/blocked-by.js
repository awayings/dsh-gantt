// The "卡在 …" line every markdown surface appends for a blocked task: which
// task it is actually stuck on and the reason recorded for that block. The
// shape is derived at read time (build.js `blockedBy`), never stored.

/** @typedef {import('./build.js').BlockedBy} BlockedBy */

/**
 * Render the blocking task of one node as `卡在 <number>：<title>（<reason>）`,
 * or the empty string when nothing blocks it. An empty reason is omitted so a
 * legacy blocked row still names the task without an empty pair of brackets.
 * @param {{ blockedBy?: BlockedBy | null }} task
 * @returns {string}
 */
export function blockedByText(task) {
  const blocked = task.blockedBy ?? null
  if (blocked === null) return ''
  const reason = blocked.reason === '' ? '' : `（${blocked.reason}）`
  return `卡在 ${blocked.number}：${blocked.title}${reason}`
}
