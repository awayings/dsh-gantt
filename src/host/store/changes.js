// The change ledger behind the metric timeline: which plugin build went live
// when, and which checkout commits it carried. Rows are append-only and
// deduplicated by (kind, ref), so restarting or reinstalling the same build
// records nothing, and the timeline can overlay "what changed" on the metric
// series. Tree-quality snapshots ride the same family: one row per task day,
// refreshed at boot and by the 08:00 scheduler. Nothing here writes the task
// tree and nothing throws on unreadable package or git metadata.

import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GanttError } from '../errors.js'
import { todayIso } from '../clock.js'
import { treeHealth } from './health.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */

/** One ledger row to append. `at` is the marker time: the commit's author
 * date for commits, the boot instant for versions.
 * @typedef {object} ChangeInput
 * @property {unknown} [kind]
 * @property {unknown} [ref]
 * @property {unknown} [subject]
 * @property {unknown} [at]
 * @property {unknown} [meta]
 */
/** One appended ledger row, or null when (kind, ref) was already recorded.
 * @typedef {object} ChangeEvent
 * @property {string} id
 * @property {'version' | 'commit'} kind
 * @property {string} ref
 * @property {string} subject
 * @property {string} at
 * @property {Record<string, any>} meta
 */
/** One checkout commit as the package can read it.
 * @typedef {object} CommitProvenance
 * @property {string} hash
 * @property {string} at
 * @property {string} subject
 */

/** Trailing gantt point number of a commit subject, e.g. `(3.1.3.1.56)`. */
const TASK_NUMBER = /\((\d+(?:\.\d+)*)\)\s*$/
/** How many commits one boot scans; the ledger deduplicates by hash, so the
 * bound only caps the startup cost of a fresh database. */
const COMMIT_SCAN_LIMIT = 200
/** One git scan per process per minute: repeated boots in one worker (unit
 * harnesses) reuse the first result instead of spawning git every time. */
const COMMIT_SCAN_TTL_MS = 60_000

/** @type {Map<string, { at: number, commits: CommitProvenance[] }>} */
const commitScans = new Map()

/**
 * The plugin's own package root, resolved from this module's location so a
 * linked deployment reads its checkout and a tarball install reads its copy.
 * @returns {string}
 */
function packageDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
}

/**
 * The trailing gantt point number of a commit subject ("feat(x): … (3.1.3.1.56)"),
 * or null when the subject carries none.
 * @param {string} subject
 * @returns {string | null}
 */
export function parseTaskNumber(subject) {
  const found = TASK_NUMBER.exec(subject)
  return found === null ? null : found[1]
}

/**
 * Validate and append one change event. The unique (kind, ref) index makes the
 * write idempotent: a duplicate returns null instead of a second row.
 * @param {GanttStore} store
 * @param {ChangeInput} entry
 * @returns {ChangeEvent | null}
 */
export function insertChange(store, entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new GanttError('change entry must be an object')
  const kind = typeof entry.kind === 'string' ? entry.kind.trim() : ''
  if (kind !== 'version' && kind !== 'commit') throw new GanttError('change kind must be version or commit')
  const ref = typeof entry.ref === 'string' ? entry.ref.trim() : ''
  if (ref === '') throw new GanttError('change ref is required')
  if (ref.length > 200) throw new GanttError('change ref must be at most 200 characters')
  const subject = typeof entry.subject === 'string' ? entry.subject : ''
  if (subject.length > 300) throw new GanttError('change subject must be at most 300 characters')
  const at = typeof entry.at === 'string' && entry.at !== '' ? entry.at : new Date().toISOString()
  const meta = entry.meta === undefined ? {} : entry.meta
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw new GanttError('change meta must be an object')
  const id = randomUUID()
  const serialized = JSON.stringify(meta)
  const result = store.db.prepare(
    `INSERT OR IGNORE INTO change_events (id, kind, ref, subject, at, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, kind, ref, subject, at, serialized, at)
  if (result.changes === 0) return null
  return { id, kind: /** @type {'version' | 'commit'} */ (kind), ref, subject, at, meta: /** @type {Record<string, any>} */ (meta) }
}

/**
 * The package's own version, or '' when the manifest is unreadable.
 * @param {string} [dir]
 * @returns {string}
 */
export function readPackageVersion(dir = packageDir()) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : ''
  } catch {
    return ''
  }
}

/**
 * Commits of one git checkout, newest first. A package deployed from a
 * tarball has no `.git` directory: the scan returns an empty list instead of
 * failing the boot. Results are memoized per directory for a minute.
 * @param {string} [gitDir]
 * @returns {CommitProvenance[]}
 */
export function readCheckoutCommits(gitDir = packageDir()) {
  const cached = commitScans.get(gitDir)
  if (cached !== undefined && Date.now() - cached.at < COMMIT_SCAN_TTL_MS) return cached.commits
  const log = spawnSync(
    'git',
    ['-C', gitDir, 'log', `-n${COMMIT_SCAN_LIMIT}`, '--no-merges', '--format=%H%x1f%aI%x1f%s'],
    { encoding: 'utf8' },
  )
  const commits = log.error === undefined && log.status === 0 && typeof log.stdout === 'string'
    ? parseCommitLog(log.stdout)
    : []
  commitScans.set(gitDir, { at: Date.now(), commits })
  return commits
}

/**
 * The `--format=%H%x1f%aI%x1f%s` lines of one git log, defensively: a line
 * missing any field is dropped rather than corrupting the ledger.
 * @param {string} stdout
 * @returns {CommitProvenance[]}
 */
export function parseCommitLog(stdout) {
  /** @type {CommitProvenance[]} */
  const commits = []
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const [hash, at, ...rest] = line.split('\x1f')
    const subject = rest.join('\x1f')
    if (hash === undefined || at === undefined || at === '' || subject === '') continue
    commits.push({ hash, at, subject })
  }
  return commits
}

/**
 * Record the running build into the change ledger: one version row for the
 * package version that just went live (deduplicated per version) and one
 * commit row per checkout commit not yet recorded, carrying its author date
 * and trailing task point number. Never throws: a failed read records
 * nothing and never blocks the boot.
 * @param {GanttStore} store
 * @param {{ version?: string, commits?: CommitProvenance[], now?: Date }} [options]
 * @returns {{ version: string | null, commits: number }}
 */
export function recordBuildProvenance(store, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const version = options.version !== undefined ? options.version : readPackageVersion()
  const commits = options.commits !== undefined ? options.commits : readCheckoutCommits()
  let recorded = null
  if (version !== '') {
    recorded = insertChange(store, { kind: 'version', ref: version, subject: version, at: now.toISOString() })
  }
  let count = 0
  for (const commit of commits) {
    const taskNumber = parseTaskNumber(commit.subject)
    const change = insertChange(store, {
      kind: 'commit',
      ref: commit.hash,
      subject: commit.subject,
      at: commit.at,
      meta: taskNumber === null ? {} : { taskNumber },
    })
    if (change !== null) count += 1
  }
  return { version: recorded === null ? null : recorded.ref, commits: count }
}

/**
 * Refresh today's tree-quality snapshot: one row per task day, so past days
 * are never rewritten and a host that was down all day simply has no row.
 * @param {GanttStore} store
 * @param {{ now?: Date }} [options]
 * @returns {{ day: string, tree: ReturnType<typeof treeHealth> }}
 */
export function recordTreeSnapshot(store, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const day = todayIso(now)
  const tree = treeHealth(store.listRows())
  store.db.prepare('INSERT OR REPLACE INTO metric_snapshots (day, at, tree) VALUES (?, ?, ?)')
    .run(day, now.toISOString(), JSON.stringify(tree))
  return { day, tree }
}
