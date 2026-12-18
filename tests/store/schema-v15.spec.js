import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { GanttStore, SCHEMA_VERSION } from '../../src/host/store.js'
import { makeTempDir, removeTempDir } from '../helpers/gantt.js'

let dir
let store

afterEach(() => {
  store?.close()
  store = undefined
  if (dir) removeTempDir(dir)
  dir = undefined
})

/** Open a fresh store backed by a throwaway file. */
function freshStore() {
  dir = makeTempDir('dsh-gantt-schema-v15-')
  store = new GanttStore(path.join(dir, 'tasks.db'))
  return store
}

/** Tables the v15 layer adds. */
function tableNames(db) {
  return /** @type {{ name: string }[]} */ (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
    .map(row => row.name)
}

describe('schema v15', () => {
  it('creates the change ledger and snapshot tables on a fresh database', () => {
    const active = freshStore()
    const names = tableNames(active.db)
    expect(names).toContain('change_events')
    expect(names).toContain('metric_snapshots')
    expect(active.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(15)
    // The ledger dedupe index backs the idempotent version/commit recording.
    const indexes = /** @type {{ name: string }[]} */ (
      active.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'change_events'").all()
    ).map(row => row.name)
    expect(indexes).toContain('idx_change_events_ref')
  })

  it('upgrades a v14 database additively, tasks and telemetry intact', () => {
    const active = freshStore()
    const created = active.create({ title: 'Survives the upgrade' })
    active.recordUsage({ kind: 'context', tool: 'gantt_context', sessionId: 's', turn: 1, result: 'focus', meta: {} })
    active.close()
    store = undefined
    const older = new DatabaseSync(path.join(dir, 'tasks.db'))
    older.exec('PRAGMA user_version = 14')
    older.close()

    store = new GanttStore(path.join(dir, 'tasks.db'))
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(tableNames(store.db)).toContain('change_events')
    expect(tableNames(store.db)).toContain('metric_snapshots')
    expect(store.getRow(created.id)?.title).toBe('Survives the upgrade')
    expect(store.healthReport({ days: 30 }).context.calls).toBe(1)
    // Re-opening the upgraded database takes no action and changes nothing.
    store.close()
    store = new GanttStore(path.join(dir, 'tasks.db'))
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
  })
})
