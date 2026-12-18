import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { GanttStore, SCHEMA_VERSION } from '../../src/host/store.js'
import { queryKnowledge, saveKnowledge } from '../../src/host/store/knowledge.js'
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
  dir = makeTempDir('dsh-gantt-schema-v16-')
  store = new GanttStore(path.join(dir, 'tasks.db'))
  return store
}

describe('schema v16', () => {
  it('creates the pending knowledge table on a fresh database', () => {
    const active = freshStore()
    const names = /** @type {{ name: string }[]} */ (
      active.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    ).map(row => row.name)
    expect(names).toContain('knowledge_suggestions')
    expect(active.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 16 })
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(16)
  })

  it('upgrades a v15 database additively, keeping confirmed knowledge intact', () => {
    const active = freshStore()
    saveKnowledge(active, { title: 'Confirmed', content: 'Still here' })
    active.close()
    store = undefined
    const older = new DatabaseSync(path.join(dir, 'tasks.db'))
    older.exec('PRAGMA foreign_keys = OFF')
    older.exec('DROP TABLE knowledge_suggestions')
    older.exec('PRAGMA user_version = 15')
    older.close()

    store = new GanttStore(path.join(dir, 'tasks.db'))
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 16 })
    const names = /** @type {{ name: string }[]} */ (
      store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    ).map(row => row.name)
    expect(names).toContain('knowledge_suggestions')
    expect(queryKnowledge(store, {})).toMatchObject([{ title: 'Confirmed', content: 'Still here' }])
  })
})
