// Historical backfill for the metric timeline (`/api/gantt/health/timeline`).
// Two durable sources predate the v14/v15 ledgers:
//   1. Session JSONL logs (`<DSH_HOME>/sessions/*/*/session.vN.jsonl.zstd`)
//      hold every gantt_context call and its rendered markdown result.
//   2. The task-tracker git history (`TREE.md`) plus `tasks.created_at` hold
//      the tree shape of past task days.
// Backfill only appends (`INSERT OR IGNORE`), marks reconstructed rows with
// `backfilled: true`, and never rewrites rows recorded live. Landing-classifier
// metrics (`classify`/`resolve`) are not fabricated for days before the
// classifier existed, and unknown tool-output shapes are skipped rather than
// guessed.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { zstdDecompress } from 'node:zlib'
import { resolveSessionsRoot } from '../model-usage.js'
import { taskTimeZone, zonedParts } from '../clock.js'
import { resolveTrackerDir } from '../tracker/files.js'
import { parseTree } from '../tracker/tree.js'
import { addDays, materializeTracker, todayIso } from '../tree.js'
import { treeHealth } from './health.js'

const decompress = promisify(zstdDecompress)
const SESSION_LOG_PATTERN = /^session\.v(\d+)\.jsonl\.zstd$/
const CACHED_CONTEXT_HEADER = '# 甘特图上下文（与上次读取一致）'
const CONTEXT_HEADER = '# 甘特图任务上下文'
const NO_FOCUS_HEADER = '## 当前会话没有聚焦任务'
const SCAN_BATCH = 8

/** @typedef {import('./gantt.js').GanttStore} GanttStore */
/** @typedef {import('./gantt.js').TaskRow} TaskRow */
/**
 * @typedef {object} SessionToolCall
 * @property {string} callId
 * @property {string} sessionId
 * @property {string} name
 * @property {Record<string, any>} args
 * @property {number | null} turn
 * @property {number} time
 * @property {string} at
 * @property {number} seq
 * @property {boolean} ok
 * @property {string} text
 */
/**
 * @typedef {object} TrackerTreeVersion
 * @property {string} at
 * @property {number} ms
 * @property {import('../tracker/tree.js').TrackInput[]} tracks
 * @property {import('../tracker/tree.js').NodeInput[]} nodes
 */

/**
 * Unwrap a direct or toolbox-wrapped gantt tool call.
 * @param {any} data
 * @returns {{ name: string, args: Record<string, any> } | null}
 */
function unwrapToolCall(data) {
  let name = data?.name
  let rawArgs = data?.arguments
  if (name === 'toolbox') {
    try {
      const outer = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs
      if (outer?.action !== 'call' || typeof outer.tool !== 'string') return null
      name = outer.tool
      rawArgs = outer.arguments
    } catch {
      return null
    }
  }
  if (typeof name !== 'string' || !name.startsWith('gantt_')) return null
  let args = {}
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      args = parsed
    } catch {
      return null
    }
  } else if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
    return null
  } else if (rawArgs !== undefined) {
    args = rawArgs
  }
  return { name, args }
}

/**
 * Pair gantt tool calls with their results in one decompressed session log,
 * ordered by call time. Calls without a result (mid-write tail) are omitted.
 * @param {string} text
 * @param {string} sessionId
 * @returns {SessionToolCall[]}
 */
export function extractGanttCalls(text, sessionId) {
  /** @type {Map<string, SessionToolCall>} */
  const pending = new Map()
  /** @type {SessionToolCall[]} */
  const completed = []
  for (const line of text.split('\n')) {
    if (!line.includes('"tool/')) continue
    /** @type {any} */
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    const data = event?.data
    if (event?.type === 'tool/call') {
      const unwrapped = unwrapToolCall(data)
      const time = event.time
      if (unwrapped === null || typeof data?.callId !== 'string' || typeof time !== 'number' || !Number.isFinite(time) || time <= 0) continue
      pending.set(data.callId, {
        callId: data.callId,
        sessionId,
        name: unwrapped.name,
        args: unwrapped.args,
        turn: Number.isInteger(data.turn) ? data.turn : null,
        time,
        at: new Date(time).toISOString(),
        seq: Number.isInteger(event.seq) ? event.seq : 0,
        ok: false,
        text: '',
      })
    } else if (event?.type === 'tool/result') {
      const callId = data?.toolCallId ?? data?.message?.toolCallId
      const call = typeof callId === 'string' ? pending.get(callId) : undefined
      if (call === undefined) continue
      pending.delete(callId)
      const content = Array.isArray(data?.message?.content) ? data.message.content : []
      call.text = content
        .filter(/** @param {any} part */ part => part?.type === 'text' && typeof part.text === 'string')
        .map(/** @param {any} part */ part => part.text)
        .join('\n')
      call.ok = data?.isError !== true && data?.message?.isError !== true
      completed.push(call)
    }
  }
  completed.sort((left, right) => left.time - right.time || left.seq - right.seq || left.callId.localeCompare(right.callId))
  return completed
}

/**
 * Direct children rendered by renderTreeOverview for a drill-down.
 * @param {string} markdown
 * @returns {number}
 */
export function countDrilldownChildren(markdown) {
  return markdown.split('\n').filter(line => line.startsWith('- ')).length
}

/**
 * Map one historical tool call to a usage event, or null when the call has no
 * faithful pre-telemetry equivalent. `focused` tracks the conversation focus
 * state from its context reads so cached re-reads keep their mode.
 * @param {SessionToolCall} call
 * @param {boolean} focused
 * @returns {{ entry: Record<string, any> | null, focused: boolean }}
 */
export function usageFromCall(call, focused) {
  if (call.name === 'gantt_context') {
    const view = typeof call.args.view === 'string' ? call.args.view.trim() : ''
    if (view !== '') {
      if (!call.ok) return { entry: null, focused }
      return {
        entry: {
          kind: 'context',
          tool: call.name,
          result: view,
          meta: { mode: view, chars: call.text.length, backfilled: true },
        },
        focused,
      }
    }
    if (typeof call.args.id === 'string' && call.args.id.trim() !== '') {
      if (!call.ok) {
        return {
          entry: { kind: 'context', tool: call.name, result: 'error', meta: { mode: 'drilldown', requested: call.args.id, backfilled: true } },
          focused,
        }
      }
      return {
        entry: {
          kind: 'context',
          tool: call.name,
          result: 'drilldown',
          meta: { mode: 'drilldown', childCount: countDrilldownChildren(call.text), chars: call.text.length, backfilled: true },
        },
        focused,
      }
    }
    if (typeof call.args.for === 'string' && call.args.for.trim() !== '') {
      return {
        entry: {
          kind: 'context',
          tool: call.name,
          result: 'suggest',
          meta: { mode: 'suggest', focus: focused, chars: call.text.length, backfilled: true },
        },
        focused,
      }
    }
    if (call.text.startsWith(CACHED_CONTEXT_HEADER)) {
      const mode = focused ? 'focus' : 'overview'
      return { entry: { kind: 'context', tool: call.name, result: mode, meta: { mode, cached: true, backfilled: true } }, focused }
    }
    if (call.text.includes(NO_FOCUS_HEADER)) {
      return {
        entry: { kind: 'context', tool: call.name, result: 'overview', meta: { mode: 'overview', cached: false, chars: call.text.length, backfilled: true } },
        focused: false,
      }
    }
    if (call.text.startsWith(CONTEXT_HEADER)) {
      return {
        entry: { kind: 'context', tool: call.name, result: 'focus', meta: { mode: 'focus', cached: false, chars: call.text.length, backfilled: true } },
        focused: true,
      }
    }
    return { entry: null, focused }
  }
  if (call.name === 'gantt_update_task' && call.ok && typeof call.args.moveTo === 'string' && call.args.moveTo.trim() !== '') {
    const taskId = typeof call.args.id === 'string' ? call.args.id : ''
    return {
      entry: { kind: 'correction', tool: call.name, taskId, result: 'moved', meta: { taskId, backfilled: true } },
      focused,
    }
  }
  return { entry: null, focused }
}

/**
 * Parse the `--format=%H%x1f%aI` lines of one git log defensively: a line
 * without both fields or with an unparseable date is dropped.
 * @param {string} stdout
 * @returns {{ hash: string, at: string, ms: number }[]}
 */
export function parseTrackerLog(stdout) {
  const entries = []
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const separator = line.indexOf('\x1f')
    if (separator === -1) continue
    const hash = line.slice(0, separator)
    const at = line.slice(separator + 1)
    const ms = Date.parse(at)
    if (!/^[0-9a-f]{40}$/.test(hash) || Number.isNaN(ms)) continue
    entries.push({ hash, at, ms })
  }
  return entries
}

/**
 * Read every committed version of `TREE.md` in the tracker repository, oldest
 * first. A missing directory, non-git tracker, or unreadable revision yields
 * no history instead of failing the backfill.
 * @param {string} [trackerDir]
 * @returns {TrackerTreeVersion[]}
 */
export function readTrackerTreeHistory(trackerDir = resolveTrackerDir()) {
  /** @type {string} */
  let log
  try {
    log = execFileSync('git', ['-C', trackerDir, 'log', '--format=%H%x1f%aI', '--', './TREE.md'], { encoding: 'utf8' })
  } catch {
    return []
  }
  /** @type {TrackerTreeVersion[]} */
  const versions = []
  for (const { hash, at, ms } of parseTrackerLog(log)) {
    try {
      const markdown = execFileSync('git', ['-C', trackerDir, 'show', `${hash}:./TREE.md`], { encoding: 'utf8' })
      const { tracks, nodes } = parseTree(markdown)
      versions.push({ at, ms, tracks, nodes })
    } catch {
      // TREE.md did not exist at this revision or could not be read.
    }
  }
  versions.sort((left, right) => left.ms - right.ms)
  return versions
}

/**
 * UTC millisecond of the last instant of one task day in the task-day zone.
 * @param {string} day
 * @param {string} [timeZone]
 * @returns {number}
 */
export function endOfDayMs(day, timeZone = taskTimeZone()) {
  const [year, month, date] = day.split('-').map(Number)
  const wall = Date.UTC(year, month - 1, date, 23, 59, 59, 999)
  const parts = zonedParts(new Date(wall), timeZone)
  const zonedWall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
  const offset = zonedWall - Math.floor(wall / 1000) * 1000
  return wall - offset
}

/**
 * Rebuild the task rows visible at the end of one task day: the tracker tree
 * from the latest TREE.md commit on or before that instant (limited to refs
 * already imported into `tasks` by then), plus every manual task created on
 * or before it. Parent links to tracker rows resolve through their stable
 * `kind:ref` key; a parent absent on that day degrades to root.
 * @param {{ day: string, history: TrackerTreeVersion[], rows: TaskRow[], timeZone?: string }} input
 * @returns {TaskRow[]}
 */
export function reconstructDayRows({ day, history, rows, timeZone = taskTimeZone() }) {
  const cutoff = endOfDayMs(day, timeZone)
  /** @type {TrackerTreeVersion | undefined} */
  let version
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].ms <= cutoff) {
      version = history[index]
      break
    }
  }
  /** @type {Map<string, number>} */
  const trackerImportedAt = new Map()
  for (const row of rows) {
    if (row.source === 'tracker' && row.ref !== '') {
      trackerImportedAt.set(`${row.kind}\u0000${row.ref}`, Date.parse(row.createdAt))
    }
  }
  /** @type {TaskRow[]} */
  const rebuilt = []
  /** @type {Map<string, string>} */
  const idMap = new Map()
  /** @type {Set<string>} */
  const trackerIds = new Set()
  if (version !== undefined) {
    const { inserts } = materializeTracker({ tracks: version.tracks, nodes: version.nodes, existing: [], today: day })
    for (const draft of inserts) {
      const importedMs = trackerImportedAt.get(`${draft.kind}\u0000${draft.ref}`)
      if (importedMs !== undefined && (Number.isNaN(importedMs) || importedMs > cutoff)) continue
      const id = `tracker:${draft.ref}`
      trackerIds.add(id)
      idMap.set(id, id)
      rebuilt.push({
        ...draft,
        id,
        parentId: draft.parentRef === null ? null : `tracker:${draft.parentRef}`,
        createdAt: version.at,
        updatedAt: version.at,
        tags: [],
        operatorId: '',
        completedById: '',
        report: '',
        workSessionId: null,
      })
    }
  }
  for (const row of rows) {
    if (row.source === 'tracker' && row.ref !== '' && trackerIds.has(`tracker:${row.ref}`)) {
      idMap.set(row.id, `tracker:${row.ref}`)
    }
  }
  for (const row of rows) {
    if (row.source === 'tracker') continue
    const createdMs = Date.parse(row.createdAt)
    if (Number.isNaN(createdMs) || createdMs > cutoff) continue
    idMap.set(row.id, row.id)
    rebuilt.push(row)
  }
  return rebuilt.map(row => ({
    ...row,
    parentId: row.parentId === null ? null : (idMap.get(row.parentId) ?? null),
  }))
}

/**
 * List the newest session log per conversation with its session id.
 * @param {string} sessionsRoot
 * @returns {Promise<{ sessionId: string, file: string }[]>}
 */
async function listSessionLogs(sessionsRoot) {
  /** @type {{ sessionId: string, file: string }[]} */
  const logs = []
  /** @param {string} dir */
  const childDirs = async (dir) => {
    try {
      const entries = await readdir(dir, { withFileTypes: true })
      return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => path.join(dir, entry.name))
    } catch {
      return []
    }
  }
  for (const workspaceDir of await childDirs(sessionsRoot)) {
    for (const sessionDir of await childDirs(workspaceDir)) {
      try {
        /** @type {Map<number, string>} */
        const byGeneration = new Map()
        for (const name of await readdir(sessionDir)) {
          const match = SESSION_LOG_PATTERN.exec(name)
          if (match === null) continue
          byGeneration.set(Number(match[1]), name)
        }
        const newest = [...byGeneration.entries()].sort((left, right) => right[0] - left[0])[0]
        if (newest !== undefined) logs.push({ sessionId: path.basename(sessionDir), file: path.join(sessionDir, newest[1]) })
      } catch {
        continue
      }
    }
  }
  logs.sort((left, right) => left.sessionId.localeCompare(right.sessionId))
  return logs
}

/**
 * Backfill missing historical `usage_events` and `metric_snapshots` rows.
 * Idempotent: deterministic primary keys and `INSERT OR IGNORE` leave every
 * live-recorded row and already-snapshotted day untouched.
 * @param {GanttStore} store
 * @param {{ sessionsRoot?: string | null, trackerDir?: string, now?: Date, timeZone?: string }} [options]
 * @returns {Promise<{ usageInserted: number, snapshotsInserted: number, firstDay: string | null,
 *   lastDay: string | null, liveSince: string | null }>}
 */
export async function backfillTimeline(store, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const timeZone = options.timeZone ?? taskTimeZone()
  const today = todayIso(now, timeZone)
  // The boundary is the first live-recorded row; backfilled rows must not
  // shrink it, or a later re-run would skip still-missing history.
  const liveSince = /** @type {{ at: string | null }} */ (store.db.prepare(
    "SELECT MIN(created_at) AS at FROM usage_events WHERE id NOT LIKE 'backfill:%'",
  ).get()).at
  const sessionsRoot = options.sessionsRoot === undefined ? resolveSessionsRoot() : options.sessionsRoot
  const insertUsage = store.db.prepare(
    `INSERT OR IGNORE INTO usage_events (id, kind, tool, session_id, turn, task_id, result, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  let usageInserted = 0
  if (sessionsRoot !== null) {
    const logs = await listSessionLogs(sessionsRoot)
    for (let offset = 0; offset < logs.length; offset += SCAN_BATCH) {
      const batch = logs.slice(offset, offset + SCAN_BATCH)
      const scanned = await Promise.all(batch.map(async (log) => {
        try {
          return extractGanttCalls((await decompress(await readFile(log.file))).toString('utf8'), log.sessionId)
        } catch {
          return []
        }
      }))
      store.transaction(() => {
        for (const calls of scanned) {
          let focused = false
          for (const call of calls) {
            const mapped = usageFromCall(call, focused)
            focused = mapped.focused
            if (mapped.entry === null) continue
            if (liveSince !== null && call.at >= liveSince) continue
            const entry = mapped.entry
            const meta = /** @type {Record<string, any>} */ (entry.meta)
            const id = `backfill:${createHash('sha256').update(`${call.sessionId}:${call.callId}:${entry.kind}`).digest('hex')}`
            const result = insertUsage.run(
              id,
              entry.kind,
              entry.tool,
              call.sessionId,
              call.turn,
              typeof entry.taskId === 'string' ? entry.taskId : '',
              entry.result,
              JSON.stringify(meta),
              call.at,
            )
            usageInserted += Number(result.changes)
          }
        }
      })
    }
  }

  const firstTask = /** @type {{ at: string | null }} */ (store.db.prepare('SELECT MIN(created_at) AS at FROM tasks').get()).at
  const firstTaskMs = firstTask === null ? Number.NaN : Date.parse(firstTask)
  const history = readTrackerTreeHistory(options.trackerDir)
  const rows = store.listRows()
  const existingDays = new Set(/** @type {{ day: string }[]} */ (store.db.prepare('SELECT day FROM metric_snapshots').all()).map(row => row.day))
  const insertSnapshot = store.db.prepare('INSERT OR IGNORE INTO metric_snapshots (day, at, tree) VALUES (?, ?, ?)')
  /** @type {string[]} */
  const missingDays = []
  if (!Number.isNaN(firstTaskMs)) {
    const firstDay = todayIso(new Date(firstTaskMs), timeZone)
    for (let day = firstDay; day < today; day = addDays(day, 1)) {
      if (!existingDays.has(day)) missingDays.push(day)
    }
  }
  store.transaction(() => {
    for (const day of missingDays) {
      const dayRows = reconstructDayRows({ day, history, rows, timeZone })
      const tree = { ...treeHealth(dayRows), backfilled: true }
      const at = new Date(endOfDayMs(day, timeZone)).toISOString()
      insertSnapshot.run(day, at, JSON.stringify(tree))
    }
  })
  return {
    usageInserted,
    snapshotsInserted: missingDays.length,
    firstDay: missingDays[0] ?? null,
    lastDay: missingDays[missingDays.length - 1] ?? null,
    liveSince,
  }
}
