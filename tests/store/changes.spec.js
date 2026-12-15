import path from 'node:path'
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { GanttError } from '../../src/host/errors.js'
import {
  insertChange,
  parseTaskNumber,
  parseCommitLog,
  readCheckoutCommits,
  readPackageVersion,
  recordBuildProvenance,
  recordTreeSnapshot,
} from '../../src/host/store/changes.js'
import { GanttStore } from '../../src/host/store.js'
import { makeTempDir, removeTempDir } from '../helpers/gantt.js'

let dir
let store
const savedZone = process.env.DSH_GANTT_TZ

afterEach(() => {
  store?.close()
  store = undefined
  if (dir) removeTempDir(dir)
  dir = undefined
  if (savedZone === undefined) delete process.env.DSH_GANTT_TZ
  else process.env.DSH_GANTT_TZ = savedZone
})

/** A fresh store backed by a throwaway file. */
function freshStore() {
  dir = makeTempDir('dsh-gantt-changes-')
  store = new GanttStore(path.join(dir, 'tasks.db'))
  return store
}

/** Rows of the change ledger, oldest first. */
function ledgerRows(activeStore) {
  return activeStore.db.prepare('SELECT * FROM change_events ORDER BY at, rowid').all()
}

describe('change ledger', () => {
  it('validates and appends one change event', () => {
    store = new GanttStore(':memory:')
    const change = insertChange(store, {
      kind: 'version',
      ref: '1.9.0',
      subject: '1.9.0',
      at: '2026-12-15T02:00:00.000Z',
      meta: {},
    })
    expect(change).toMatchObject({ kind: 'version', ref: '1.9.0', subject: '1.9.0', at: '2026-12-15T02:00:00.000Z' })
    expect(change.id).toBeTruthy()
    expect(ledgerRows(store)).toHaveLength(1)
  })

  it('rejects hostile input', () => {
    store = new GanttStore(':memory:')
    expect(() => insertChange(store, null)).toThrow(GanttError)
    expect(() => insertChange(store, [1])).toThrow(GanttError)
    expect(() => insertChange(store, { kind: 'commit' })).toThrow('change ref is required')
    expect(() => insertChange(store, { ref: 'x' })).toThrow('change kind must be version or commit')
    expect(() => insertChange(store, { kind: 'deploy', ref: 'x' })).toThrow('change kind must be version or commit')
    expect(() => insertChange(store, { kind: 'commit', ref: '   ' })).toThrow('change ref is required')
    expect(() => insertChange(store, { kind: 'commit', ref: 'x'.repeat(201) })).toThrow('at most 200 characters')
    expect(() => insertChange(store, { kind: 'commit', ref: 'x', subject: 'y'.repeat(301) })).toThrow('at most 300 characters')
    expect(() => insertChange(store, { kind: 'commit', ref: 'x', meta: 'nope' })).toThrow('change meta must be an object')
    expect(() => insertChange(store, { kind: 'commit', ref: 'x', meta: [1] })).toThrow('change meta must be an object')
    expect(ledgerRows(store)).toHaveLength(0)
  })

  it('defaults the marker time and trims the ref', () => {
    store = new GanttStore(':memory:')
    const change = insertChange(store, { kind: 'commit', ref: ' abc123 ' })
    expect(change.ref).toBe('abc123')
    expect(Date.parse(change.at)).toBeGreaterThan(Date.parse('2026-01-01T00:00:00.000Z'))
  })

  it('is idempotent per (kind, ref): duplicates record nothing', () => {
    store = new GanttStore(':memory:')
    const first = insertChange(store, { kind: 'commit', ref: 'abc', subject: 'one' })
    const second = insertChange(store, { kind: 'commit', ref: 'abc', subject: 'two' })
    expect(first).not.toBeNull()
    expect(second).toBeNull()
    expect(ledgerRows(store)).toHaveLength(1)
    expect(ledgerRows(store)[0].subject).toBe('one')
    const otherKind = insertChange(store, { kind: 'version', ref: 'abc' })
    expect(otherKind).not.toBeNull()
  })
})

describe('commit subject task numbers', () => {
  it('parses the trailing gantt point number', () => {
    expect(parseTaskNumber('feat(health): add the monitor (3.1.3.1.56)')).toBe('3.1.3.1.56')
    expect(parseTaskNumber('fix: keep slots (3.2)')).toBe('3.2')
    expect(parseTaskNumber('fix: keep slots (3.2) ')).toBe('3.2')
    expect(parseTaskNumber('feat: no number')).toBeNull()
    expect(parseTaskNumber('feat: mid (3.2) number')).toBeNull()
    expect(parseTaskNumber('feat: not a number (abc)')).toBeNull()
  })
})

describe('package and git provenance', () => {
  it('reads the packaged manifest version, tolerating a missing file', () => {
    const version = readPackageVersion()
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(readPackageVersion('/nonexistent-dsh-gantt-package')).toBe('')
    dir = makeTempDir('dsh-gantt-manifest-')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: 42 }), 'utf8')
    expect(readPackageVersion(dir)).toBe('')
  })

  it('returns no commits for a directory that is not a git checkout', () => {
    expect(readCheckoutCommits('/nonexistent-dsh-gantt-package')).toEqual([])
  })

  it('scans the real checkout into shaped commit entries', () => {
    const commits = readCheckoutCommits()
    expect(commits.length).toBeGreaterThan(0)
    for (const commit of commits) {
      expect(commit.hash).toMatch(/^[0-9a-f]{40}$/)
      expect(Number.isNaN(Date.parse(commit.at))).toBe(false)
      expect(commit.subject.length).toBeGreaterThan(0)
    }
  })

  it('parses git log lines defensively', () => {
    const hash = 'a'.repeat(40)
    expect(parseCommitLog(`${hash}\x1f2026-12-15T02:03:04+08:00\x1ffeat(x): one\n\n${'b'.repeat(40)}\x1f2026-12-14T02:03:04+08:00\x1fx`)).toEqual([
      { hash, at: '2026-12-15T02:03:04+08:00', subject: 'feat(x): one' },
      { hash: 'b'.repeat(40), at: '2026-12-14T02:03:04+08:00', subject: 'x' },
    ])
    // A line missing any field, or an empty subject, is dropped.
    expect(parseCommitLog('only-hash\x1f2026-12-15T02:03:04+08:00')).toEqual([])
    expect(parseCommitLog(`${hash}\x1f2026-12-15T02:03:04+08:00\x1f`)).toEqual([])
    expect(parseCommitLog(`${hash}\x1f\x1fsubject`)).toEqual([])
    expect(parseCommitLog('')).toEqual([])
  })
})

describe('recording the running build', () => {
  it('records the version once and every commit with its task number', () => {
    const active = freshStore()
    const result = recordBuildProvenance(active, {
      version: '2.0.0',
      commits: [
        { hash: 'a'.repeat(40), at: '2026-12-14T10:00:00+08:00', subject: 'feat(x): one (3.1.3.1.56)' },
        { hash: 'b'.repeat(40), at: '2026-12-15T10:00:00+08:00', subject: 'docs: no number' },
      ],
      now: new Date('2026-12-15T12:00:00.000Z'),
    })
    expect(result).toEqual({ version: '2.0.0', commits: 2 })
    const rows = ledgerRows(active)
    expect(rows).toHaveLength(3)
    expect(rows[0].kind).toBe('commit')
    expect(JSON.parse(rows[0].meta)).toEqual({ taskNumber: '3.1.3.1.56' })
    expect(rows[1].kind).toBe('commit')
    expect(JSON.parse(rows[1].meta)).toEqual({})
    expect(rows[2]).toMatchObject({ kind: 'version', ref: '2.0.0', at: '2026-12-15T12:00:00.000Z' })
  })

  it('records nothing new when the same provenance replays', () => {
    const active = freshStore()
    const provenance = {
      version: '2.0.0',
      commits: [{ hash: 'a'.repeat(40), at: '2026-12-14T10:00:00+08:00', subject: 'feat(x): one' }],
    }
    recordBuildProvenance(active, { ...provenance, now: new Date('2026-12-15T12:00:00.000Z') })
    const replay = recordBuildProvenance(active, { ...provenance, now: new Date('2026-12-16T12:00:00.000Z') })
    expect(replay).toEqual({ version: null, commits: 0 })
    expect(ledgerRows(active)).toHaveLength(2)
  })

  it('skips the version row when the manifest has no version', () => {
    const active = freshStore()
    const result = recordBuildProvenance(active, { version: '', commits: [] })
    expect(result).toEqual({ version: null, commits: 0 })
    expect(ledgerRows(active)).toHaveLength(0)
  })

  it('falls back to the packaged manifest when no version is supplied', () => {
    const active = freshStore()
    const result = recordBuildProvenance(active, { commits: [] })
    expect(result).toEqual({ version: readPackageVersion(), commits: 0 })
    expect(ledgerRows(active)).toHaveLength(1)
  })
})

describe('tree-quality snapshots', () => {
  it('upserts one row per day, the last write of the day winning', () => {
    process.env.DSH_GANTT_TZ = 'UTC'
    const active = freshStore()
    active.create({ title: 'Root task', doneWhen: 'it exists' })
    const first = recordTreeSnapshot(active, { now: new Date('2026-12-15T01:00:00.000Z') })
    expect(first.day).toBe('2026-12-15')
    expect(first.tree).toMatchObject({ total: 1, leaves: 1, leavesWithDoneWhen: 1, doneWhenCoverage: 1 })
    active.create({ title: 'Second task' })
    const second = recordTreeSnapshot(active, { now: new Date('2026-12-15T23:00:00.000Z') })
    expect(second.day).toBe(first.day)
    const rows = active.db.prepare('SELECT * FROM metric_snapshots').all()
    expect(rows).toHaveLength(1)
    expect(JSON.parse(rows[0].tree)).toMatchObject({ total: 2, leaves: 2, doneWhenCoverage: 0.5 })
    const nextDay = recordTreeSnapshot(active, { now: new Date('2026-12-16T00:30:00.000Z') })
    expect(nextDay.day).toBe('2026-12-16')
    expect(active.db.prepare('SELECT COUNT(*) AS count FROM metric_snapshots').get().count).toBe(2)
  })
})
