// Cross-session memory recall signals folded from one session's durable
// `tool/call` log. A session-day counts as a Gantt recall read when it calls a
// Gantt read tool (directly or through `toolbox`), and as a fallback when the
// same session-day also reads the raw SQLite database or digs through
// historical session logs by hand instead of relying on the Gantt read surface.

import { todayIso } from './tree.js'

/** Tool names that count as reading Gantt for recall. */
const GANTT_READ_TOOLS = new Set(['gantt_context', 'gantt_search', 'gantt_suggest_landing'])
/** History-search tool names that count as bypassing Gantt recall. */
const HISTORY_TOOLS = new Set(['hermes-history', 'session_search', 'sessions_search'])
/** Shell-like tool names whose command may touch SQLite or session logs. */
const SHELL_TOOLS = new Set(['bash', 'shell', 'sh', 'exec'])
/** File/search tools whose path argument may point into session logs. */
const PATH_TOOLS = new Set(['grep', 'read'])

const SQLITE_TOOL_PATTERN = /\bsqlite3\b|node:sqlite/
const DB_NAME_PATTERN = /tasks\.db/i
const DB_READ_PATTERN = /\bSELECT\b|sqlite3|DatabaseSync|mode=ro/i
const DB_WRITE_ONLY_PATTERN = /\b(?:INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|DROP\s+TABLE|ALTER\s+TABLE)\b/i
const SELECT_PATTERN = /\bSELECT\b/i
const SESSION_LOG_PATH_PATTERN = /(?:^|[/\\])sessions[/\\][^\s/"'\\]+[/\\][^\s/"'\\]+[/\\]session\.v\d+\.jsonl/

/**
 * @typedef {{ ganttRead: boolean, dbFallback: boolean, historyFallback: boolean }} RecallDayFlags
 * @typedef {Record<string, RecallDayFlags>} SessionRecall
 * @typedef {{ ganttSessions: number, fallbackSessions: number }} RecallDayBucket
 * @typedef {Record<string, RecallDayBucket>} DailyRecallUsage
 * @typedef {{ name: string, args: Record<string, any>, raw: string }} ToolCall
 */

/**
 * Unwrap a direct or `toolbox`-wrapped tool call. Only the unwrapped inner
 * arguments are inspected so a `description` or schema listing never trips a
 * command/path pattern.
 * @param {any} data
 * @returns {ToolCall | null}
 */
function unwrapToolCall(data) {
  let name = data?.name
  let rawArgs = data?.arguments
  if (name === 'toolbox') {
    try {
      const outer = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs
      if (outer === null || typeof outer !== 'object' || outer.action !== 'call' || typeof outer.tool !== 'string') return null
      name = outer.tool
      rawArgs = outer.arguments
    } catch {
      return null
    }
  }
  if (typeof name !== 'string') return null
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return { name, args: parsed, raw: '' }
      return { name, args: {}, raw: '' }
    } catch {
      return { name, args: {}, raw: rawArgs }
    }
  }
  if (rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return { name, args: rawArgs, raw: '' }
  return { name, args: {}, raw: '' }
}

/**
 * The command text of a shell call, ignoring its human description.
 * @param {ToolCall} call
 * @returns {string}
 */
function shellCommand(call) {
  for (const key of ['command', 'cmd', 'script', 'code']) {
    const value = call.args[key]
    if (typeof value === 'string') return value
  }
  return call.raw
}

/**
 * Whether a shell command reads the Gantt SQLite database directly. Pure
 * write/migration statements are excluded so normal writes do not count as a
 * memory-read fallback.
 * @param {string} command
 * @returns {boolean}
 */
export function isDbFallback(command) {
  if (DB_WRITE_ONLY_PATTERN.test(command) && !SELECT_PATTERN.test(command)) return false
  if (SQLITE_TOOL_PATTERN.test(command)) return true
  return DB_NAME_PATTERN.test(command) && DB_READ_PATTERN.test(command)
}

/**
 * Whether one tool call bypasses Gantt recall through a history-search tool or
 * a direct read of a session's `session.vN.jsonl` log.
 * @param {ToolCall} call
 * @returns {boolean}
 */
function isHistoryFallback(call) {
  if (HISTORY_TOOLS.has(call.name)) return true
  if (SHELL_TOOLS.has(call.name)) return SESSION_LOG_PATH_PATTERN.test(shellCommand(call))
  if (PATH_TOOLS.has(call.name)) {
    const target = call.args.file_path ?? call.args.path
    return typeof target === 'string' && SESSION_LOG_PATH_PATTERN.test(target)
  }
  return false
}

/**
 * Fold one decompressed session log into per-task-day recall flags.
 * @param {string} text
 * @returns {SessionRecall}
 */
export function parseSessionRecall(text) {
  /** @type {SessionRecall} */
  const days = {}
  for (const line of text.split('\n')) {
    if (!line.includes('"tool/call"')) continue
    /** @type {any} */
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    // Boxing is total over JSON values (null, primitives, arrays, objects).
    if (Object(event).type !== 'tool/call') continue
    const at = event.time
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue
    const call = unwrapToolCall(event.data)
    if (call === null) continue
    const day = todayIso(new Date(at))
    const bucket = days[day] ??= { ganttRead: false, dbFallback: false, historyFallback: false }
    if (GANTT_READ_TOOLS.has(call.name)) bucket.ganttRead = true
    if (SHELL_TOOLS.has(call.name) && isDbFallback(shellCommand(call))) bucket.dbFallback = true
    if (isHistoryFallback(call)) bucket.historyFallback = true
  }
  return days
}

/**
 * Structural guard for untrusted cached per-session recall rollups.
 * @param {unknown} value
 * @returns {value is SessionRecall}
 */
export function isSessionRecall(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  for (const flags of Object.values(value)) {
    if (flags === null || typeof flags !== 'object' || Array.isArray(flags)) return false
    if (typeof flags.ganttRead !== 'boolean' || typeof flags.dbFallback !== 'boolean' || typeof flags.historyFallback !== 'boolean') return false
  }
  return true
}

/**
 * Aggregate per-session recall flags into per-day session counts. Days with no
 * Gantt recall reads are omitted so the timeline reports `null` rather than 0.
 * @param {Iterable<SessionRecall>} recalls
 * @returns {DailyRecallUsage}
 */
export function aggregateSessionRecall(recalls) {
  /** @type {DailyRecallUsage} */
  const totals = {}
  for (const recall of recalls) {
    for (const [day, flags] of Object.entries(recall)) {
      if (!flags.ganttRead) continue
      const bucket = totals[day] ??= { ganttSessions: 0, fallbackSessions: 0 }
      bucket.ganttSessions += 1
      if (flags.dbFallback || flags.historyFallback) bucket.fallbackSessions += 1
    }
  }
  return totals
}
