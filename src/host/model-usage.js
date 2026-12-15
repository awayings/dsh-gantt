// Daily per-model prompt-cache usage folded from the host's durable session
// JSONL logs (`<dshHome>/sessions/<workspace>/<session>/session.vN.jsonl.zstd`).
// Decompression runs asynchronously on the libuv thread pool, never blocking
// the host event loop; each file's per-day token buckets are cached by
// (mtimeMs, size) so a steady-state timeline read only re-reads the sessions
// touched since the previous pass. The same pass also folds cross-session
// recall fallback flags (see session-recall.js). Best-effort throughout:
// missing logs, mid-write trailing frames, or an unwritable cache never fail
// a route.

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { zstdDecompress } from 'node:zlib'
import { promisify } from 'node:util'
import { CACHE_HIT_MODELS } from '../shared/model-usage.js'
import { aggregateSessionRecall, isSessionRecall, parseSessionRecall } from './session-recall.js'
import { resolveDatabasePath } from './store/db.js'
import { todayIso } from './tree.js'

const decompress = promisify(zstdDecompress)

/** Bump when the persisted per-file rollup shape changes. */
const CACHE_VERSION = 2
/** Minimum gap between automatic re-scans triggered by timeline reads. */
const REFRESH_INTERVAL_MS = 30_000
/** Concurrent session logs read and decompressed per batch. */
const SCAN_BATCH = 8
const SESSION_LOG_PATTERN = /^session\.v(\d+)\.jsonl\.zstd$/

/**
 * @typedef {{ input: number, read: number, write: number }} TokenBucket
 * @typedef {Record<string, Record<string, TokenBucket>>} DailyModelUsage
 * @typedef {import('./session-recall.js').SessionRecall} SessionRecall
 * @typedef {import('./session-recall.js').DailyRecallUsage} DailyRecallUsage
 * @typedef {{ mtimeMs: number, size: number, days: DailyModelUsage, recall: SessionRecall }} FileEntry
 * @typedef {{ version: number, files: Record<string, FileEntry> }} CacheDocument
 * @typedef {{ daily: DailyModelUsage, recall: DailyRecallUsage }} ScanTotals
 * @typedef {object} ModelUsageScanner
 * @property {(force?: boolean) => Promise<DailyModelUsage>} daily
 * @property {(force?: boolean) => Promise<DailyRecallUsage>} recall
 * @property {() => () => void} start
 */

/**
 * Default session-log root, matching the profile's `DSH_HOME`.
 * @returns {string}
 */
export function resolveSessionsRoot() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'sessions')
}

/**
 * Default rollup cache location beside the plugin database.
 * @returns {string}
 */
export function resolveUsageCachePath() {
  return path.join(path.dirname(resolveDatabasePath()), 'model-usage-cache.json')
}

/**
 * Non-negative finite token count, or zero.
 * @param {unknown} value
 * @returns {number}
 */
function tokenCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Structural guard for untrusted cached day rollups.
 * @param {unknown} value
 * @returns {value is DailyModelUsage}
 */
function isDailyUsage(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  for (const models of Object.values(value)) {
    if (models === null || typeof models !== 'object' || Array.isArray(models)) return false
    for (const model of CACHE_HIT_MODELS) {
      const bucket = models[model]
      if (bucket === undefined) continue
      if (bucket === null || typeof bucket !== 'object'
        || typeof bucket.input !== 'number' || typeof bucket.read !== 'number' || typeof bucket.write !== 'number') return false
    }
  }
  return true
}

/**
 * Fold one decompressed session log into per-day buckets for the tracked
 * models. A message's own `source.model` wins over the session's latest
 * `request/header` / `model/selection` route.
 * @param {string} text
 * @returns {DailyModelUsage}
 */
export function parseSessionUsage(text) {
  /** @type {DailyModelUsage} */
  const days = {}
  let routeModel = ''
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"') && !line.includes('"model"')) continue
    /** @type {any} */
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof event !== 'object') continue
    if (event.type === 'request/header') {
      const model = event.data?.header?.config?.model
      if (typeof model === 'string') routeModel = model
      continue
    }
    if (event.type === 'model/selection') {
      const model = event.data?.model
      if (typeof model === 'string') routeModel = model
      continue
    }
    if (event.type !== 'assistant/message') continue
    const usage = event.data?.usage
    const sourceModel = event.data?.message?.source?.model
    const model = typeof sourceModel === 'string' && sourceModel !== '' ? sourceModel : routeModel
    if (!CACHE_HIT_MODELS.includes(model) || usage === null || typeof usage !== 'object') continue
    const input = tokenCount(usage.inputTokens)
    const read = tokenCount(usage.cacheReadTokens)
    const write = tokenCount(usage.cacheWriteTokens)
    const at = event.time
    if (input + read + write === 0 || typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue
    const day = todayIso(new Date(at))
    const bucket = days[day] ??= {}
    const entry = bucket[model] ??= { input: 0, read: 0, write: 0 }
    entry.input += input
    entry.read += read
    entry.write += write
  }
  return days
}

/**
 * List the newest `.jsonl.zstd` generation of every session log, with its
 * stat fingerprint. Unreadable or concurrently removed directories are skipped.
 * @param {string} sessionsRoot
 * @returns {Promise<{ file: string, mtimeMs: number, size: number }[]>}
 */
async function listSessionLogs(sessionsRoot) {
  /** @type {{ file: string, mtimeMs: number, size: number }[]} */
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
      /** @type {string | null} */
      let newest = null
      let newestGeneration = 0
      try {
        for (const name of await readdir(sessionDir)) {
          const match = SESSION_LOG_PATTERN.exec(name)
          if (match !== null && Number(match[1]) > newestGeneration) {
            newest = path.join(sessionDir, name)
            newestGeneration = Number(match[1])
          }
        }
      } catch {
        continue
      }
      if (newest === null) continue
      try {
        const info = await stat(newest)
        if (info.isFile()) logs.push({ file: newest, mtimeMs: info.mtimeMs, size: info.size })
      } catch {
        // Removed between readdir and stat; the next pass will settle it.
      }
    }
  }
  logs.sort((left, right) => left.file.localeCompare(right.file))
  return logs
}

/**
 * Read one log defensively; returns null when the file is mid-write (an
 * incomplete trailing zstd frame) or unreadable, so the caller keeps the
 * previous fingerprint and retries on the next pass.
 * @param {string} file
 * @returns {Promise<{ days: DailyModelUsage, recall: SessionRecall } | null>}
 */
async function readLogUsage(file) {
  try {
    const text = (await decompress(await readFile(file))).toString('utf8')
    return { days: parseSessionUsage(text), recall: parseSessionRecall(text) }
  } catch {
    return null
  }
}

/**
 * Load a persisted rollup cache; a missing, foreign-version, or damaged file
 * starts empty and is rebuilt from the logs.
 * @param {string | null} cachePath
 * @returns {Promise<CacheDocument>}
 */
async function loadCache(cachePath) {
  if (cachePath === null) return { version: CACHE_VERSION, files: {} }
  try {
    const parsed = JSON.parse(await readFile(cachePath, 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && parsed.version === CACHE_VERSION
      && parsed.files !== null && typeof parsed.files === 'object' && !Array.isArray(parsed.files)) {
      return parsed
    }
  } catch {
    // First run or damaged cache: fall through to an empty document.
  }
  return { version: CACHE_VERSION, files: {} }
}

/**
 * Build the incremental session-usage scanner. Pass `sessionsRoot: null` to
 * disable scanning (in-memory harnesses and hosts without session logs).
 * @param {{ sessionsRoot?: string | null, cachePath?: string | null }} [options]
 * @returns {ModelUsageScanner}
 */
export function createModelUsageScanner(options = {}) {
  const sessionsRoot = options.sessionsRoot === undefined ? resolveSessionsRoot() : options.sessionsRoot
  const cachePath = options.cachePath === undefined ? resolveUsageCachePath() : options.cachePath
  if (sessionsRoot === null) {
    return {
      daily: async () => ({}),
      recall: async () => ({}),
      start: () => () => {},
    }
  }

  /** @type {CacheDocument | null} */
  let cache = null
  let lastScanAt = 0
  let disposed = false
  /** @type {Promise<ScanTotals> | null} */
  let inFlight = null

  /**
   * Aggregate all cached files into token buckets and recall session counts.
   * @param {CacheDocument} document
   * @returns {ScanTotals}
   */
  const aggregate = (document) => {
    /** @type {DailyModelUsage} */
    const totals = {}
    for (const entry of Object.values(document.files)) {
      for (const [day, models] of Object.entries(entry.days)) {
        for (const model of CACHE_HIT_MODELS) {
          const bucket = models[model]
          if (bucket === undefined) continue
          const dayTotals = totals[day] ??= {}
          const target = dayTotals[model] ??= { input: 0, read: 0, write: 0 }
          target.input += bucket.input
          target.read += bucket.read
          target.write += bucket.write
        }
      }
    }
    return {
      daily: totals,
      recall: aggregateSessionRecall(Object.values(document.files).map(entry => entry.recall)),
    }
  }

  /**
   * Persist the cache atomically; a read-only data directory only loses the
   * cross-restart shortcut, never the in-memory result.
   * @param {CacheDocument} document
   */
  const persist = async (document) => {
    if (cachePath === null || disposed) return
    const temp = `${cachePath}.${process.pid}.tmp`
    try {
      await mkdir(path.dirname(cachePath), { recursive: true })
      await writeFile(temp, JSON.stringify(document), { mode: 0o600 })
      await rename(temp, cachePath)
    } catch {
      // Best-effort cache write.
    }
  }

  /**
   * @param {boolean} [force]
   * @returns {Promise<ScanTotals>}
   */
  const refresh = (force = false) => {
    if (inFlight !== null) return inFlight
    const snapshot = cache
    if (!force && snapshot !== null && lastScanAt > 0 && Date.now() - lastScanAt < REFRESH_INTERVAL_MS) {
      return Promise.resolve(aggregate(snapshot))
    }
    inFlight = (async () => {
      const current = cache ?? await loadCache(cachePath)
      cache = current
      const logs = await listSessionLogs(sessionsRoot)
      /** @type {Record<string, FileEntry>} */
      const files = {}
      let changed = Object.keys(current.files).length !== logs.length
      for (let offset = 0; offset < logs.length; offset += SCAN_BATCH) {
        const batch = logs.slice(offset, offset + SCAN_BATCH)
        const scanned = await Promise.all(batch.map(async (log) => {
          const previous = current.files[log.file]
          if (previous !== undefined && previous.mtimeMs === log.mtimeMs && previous.size === log.size
            && isDailyUsage(previous.days) && isSessionRecall(previous.recall)) {
            return { file: log.file, entry: previous, fresh: false }
          }
          const parsed = await readLogUsage(log.file)
          if (parsed === null) {
            return { file: log.file, entry: previous, fresh: false }
          }
          return { file: log.file, entry: { mtimeMs: log.mtimeMs, size: log.size, ...parsed }, fresh: true }
        }))
        for (const item of scanned) {
          if (item.entry !== undefined) files[item.file] = item.entry
          if (item.fresh) changed = true
        }
      }
      cache = { version: CACHE_VERSION, files }
      lastScanAt = Date.now()
      if (changed) await persist(cache)
      return aggregate(cache)
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  return {
    daily: async () => (await refresh(false)).daily,
    recall: async () => (await refresh(false)).recall,
    start: () => {
      disposed = false
      const warm = async () => {
        try {
          await refresh(true)
        } catch {
          // Background warm-up never surfaces into the host boot.
        }
      }
      void warm()
      return () => {
        disposed = true
      }
    },
  }
}
