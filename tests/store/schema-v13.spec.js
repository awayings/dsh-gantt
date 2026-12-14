import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { GanttStore, SCHEMA_VERSION } from '../../src/host/store.js'
import { makeTempDir, removeTempDir } from '../helpers/gantt.js'
import { writeV2Database } from '../helpers/v2.js'

let dir
let store

afterEach(() => {
  store?.close()
  store = undefined
  if (dir) removeTempDir(dir)
  dir = undefined
})

/** The status CHECK of a table, read back from sqlite_master. @param {DatabaseSync} db @param {string} table */
function checkOf(db, table) {
  const row = /** @type {{ sql: string }} */ (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  )
  return row.sql
}

/** A v7-shaped database: the cancelled CHECK, no blocked_reason, one row. */
function writeV7Database(file) {
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
        progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'task',
        ref TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT '',
        lane TEXT NOT NULL DEFAULT '',
        dep TEXT NOT NULL DEFAULT '',
        done_when TEXT NOT NULL DEFAULT '',
        landing TEXT NOT NULL DEFAULT '',
        estimate TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        inspiration TEXT NOT NULL DEFAULT '',
        links TEXT NOT NULL DEFAULT '[]',
        tags TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'manual',
        operator_id TEXT NOT NULL DEFAULT '',
        completed_by_id TEXT NOT NULL DEFAULT '',
        report TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_tasks_parent ON tasks(parent_id, sort_order, created_at);
      CREATE UNIQUE INDEX idx_tasks_ref ON tasks(kind, ref) WHERE ref <> '';
      INSERT INTO tasks (id, title, status, progress, start_date, end_date, sort_order, created_at, updated_at)
        VALUES ('v7-blocked', 'Old blocked', 'blocked', 0, '2026-01-01', '2026-01-02', 0, 'x', 'x');
      PRAGMA user_version = 7;
    `)
  } finally {
    db.close()
  }
  return file
}

describe('schema v13', () => {
  it('rebuilds a v12 database with the waiting vocabulary and keeps every row', () => {
    dir = makeTempDir('dsh-gantt-v12-to-v13-')
    const file = path.join(dir, 'tasks.db')
    const raw = new DatabaseSync(file)
    raw.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
        progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'task',
        ref TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT '',
        lane TEXT NOT NULL DEFAULT '',
        dep TEXT NOT NULL DEFAULT '',
        done_when TEXT NOT NULL DEFAULT '',
        landing TEXT NOT NULL DEFAULT '',
        estimate TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        inspiration TEXT NOT NULL DEFAULT '',
        links TEXT NOT NULL DEFAULT '[]',
        tags TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'manual',
        operator_id TEXT NOT NULL DEFAULT '',
        completed_by_id TEXT NOT NULL DEFAULT '',
        report TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_tasks_parent ON tasks(parent_id, sort_order, created_at);
      CREATE UNIQUE INDEX idx_tasks_ref ON tasks(kind, ref) WHERE ref <> '';
      INSERT INTO tasks (id, title, status, progress, start_date, end_date, sort_order, created_at, updated_at)
        VALUES ('blocked-1', 'Stuck', 'blocked', 0, '2026-01-01', '2026-01-02', 0, 'x', 'x');
      CREATE TABLE focus (session_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, updated_at TEXT NOT NULL);
      INSERT INTO focus (session_id, task_id, updated_at) VALUES ('s1', 'blocked-1', 'x');
      CREATE TABLE task_events (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL DEFAULT '',
        turn INTEGER,
        action TEXT NOT NULL CHECK (action IN ('create', 'update', 'complete', 'decompose', 'track')),
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      INSERT INTO task_events (id, task_id, action, created_at) VALUES ('e1', 'blocked-1', 'update', 'x');
      CREATE TABLE work_sessions (task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, session_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO work_sessions (task_id, session_id, created_at, updated_at) VALUES ('blocked-1', 'sess', 'x', 'x');
      CREATE TABLE dispatch_notices (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '' CHECK (status IN ('', 'todo', 'in_progress', 'blocked', 'done', 'cancelled')),
        agent_name TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        completed_at TEXT,
        delivered_at TEXT,
        outcome TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'steered', 'expired'))
      );
      INSERT INTO dispatch_notices (id, task_id, status, created_at) VALUES ('n1', 'blocked-1', '', 'x');
      PRAGMA user_version = 12;
    `)
    raw.close()

    store = new GanttStore(file)
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(13)
    // Every row and every reference survives the two rebuilds.
    expect(store.getRow('blocked-1').blockedReason).toBe('')
    expect(store.create({ title: 'Waiting', status: 'waiting' }).status).toBe('waiting')
    expect(store.db.prepare('SELECT task_id AS taskId FROM focus WHERE session_id = ?').get('s1')).toEqual({ taskId: 'blocked-1' })
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM task_events').get()).toEqual({ count: 1 })
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM work_sessions').get()).toEqual({ count: 1 })
    expect(store.db.prepare('SELECT status FROM dispatch_notices WHERE id = ?').get('n1')).toEqual({ status: '' })
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    // Both CHECK constraints accept the widened vocabulary and still reject junk.
    expect(checkOf(store.db, 'tasks')).toContain("'waiting'")
    expect(checkOf(store.db, 'dispatch_notices')).toContain("'waiting'")
    expect(() => store.create({ title: 'Bad', status: 'nope' })).toThrow()
    store.db.prepare("INSERT INTO dispatch_notices (id, task_id, status, created_at) VALUES ('n2', 'blocked-1', 'waiting', 'x')").run()
    expect(store.db.prepare('SELECT status FROM dispatch_notices WHERE id = ?').get('n2')).toEqual({ status: 'waiting' })
    expect(() => store.db.prepare("INSERT INTO dispatch_notices (id, task_id, status, created_at) VALUES ('n3', 'blocked-1', 'junk', 'x')").run()).toThrow()
    // A grandfathered blocked row is still editable without inventing a reason.
    expect(store.update('blocked-1', { title: 'Stuck again' }).blockedReason).toBe('')
    expect(store.db.prepare('PRAGMA index_list(tasks)').all().map(row => row.name)).toEqual(
      expect.arrayContaining(['idx_tasks_parent']),
    )
  })

  it('adds blocked_reason to a v7 database and reaches v13', () => {
    dir = makeTempDir('dsh-gantt-v7-to-v13-')
    const file = writeV7Database(path.join(dir, 'tasks.db'))

    store = new GanttStore(file)
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(store.getRow('v7-blocked').blockedReason).toBe('')
    expect(store.getRow('v7-blocked').status).toBe('blocked')
    expect(checkOf(store.db, 'tasks')).toContain("'waiting'")
    expect(store.create({ title: 'Wait', status: 'waiting' }).progress).toBe(100)
  })

  it('migrates the committed v2 fixture straight to v13', () => {
    dir = makeTempDir('dsh-gantt-v2-to-v13-')
    const file = writeV2Database(path.join(dir, 'tasks.db'))

    store = new GanttStore(file)
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    const titles = store.listRows().map(row => row.title)
    expect(titles).toEqual(expect.arrayContaining(['投资系统', '数据底座', '运营管控视图整理']))
    // The v2 → v7 rebuild carries the column so the v13 copy finds it.
    expect(store.listRows().every(row => row.blockedReason === '')).toBe(true)
    expect(store.getRow(store.listRows().find(row => row.title === '运营管控视图整理').id).status).toBe('blocked')
    expect(store.create({ title: 'Waiter', status: 'waiting' }).status).toBe('waiting')
  })
})
