import { afterEach, describe, expect, it } from 'vitest'
import {
  aggregateSessionRecall,
  isDbFallback,
  isSessionRecall,
  parseSessionRecall,
} from '../../src/host/session-recall.js'
import { snapshotEnv } from '../helpers/gantt.js'

const T1 = Date.parse('2026-12-14T10:00:00.000Z')
const T2 = Date.parse('2026-12-15T10:00:00.000Z')
const savedZone = process.env.DSH_GANTT_TZ

afterEach(() => {
  if (savedZone === undefined) delete process.env.DSH_GANTT_TZ
  else process.env.DSH_GANTT_TZ = savedZone
})

/** One `tool/call` JSONL line. */
function callLine(time, name, args, extra = {}) {
  return JSON.stringify({
    type: 'tool/call',
    time,
    data: { turn: 1, callId: `c-${time}-${name}`, name, arguments: args, ...extra },
  })
}

describe('session recall parsing', () => {
  it('flags direct and toolbox-wrapped Gantt reads per task day in the configured zone', () => {
    const restore = snapshotEnv('DSH_GANTT_TZ')
    process.env.DSH_GANTT_TZ = 'Asia/Shanghai'
    try {
      // 2026-12-14T16:30Z is already 2026-12-15 00:30 in Asia/Shanghai.
      const late = Date.parse('2026-12-14T16:30:00.000Z')
      const text = [
        '',
        '{"tool/call": broken',
        JSON.stringify({ type: 'user/message', 'tool/call': true, time: T1 }),
        JSON.stringify({ type: 'user/message', time: T1, data: {} }),
        JSON.stringify({ type: 'tool/call', time: T1, data: null }),
        JSON.stringify({ type: 'tool/call', time: 0, data: { name: 'gantt_context', arguments: '{}' } }),
        JSON.stringify({ type: 'tool/call', time: Number.NaN, data: { name: 'gantt_context' } }),
        JSON.stringify({ type: 'tool/call', time: 'soon', data: { name: 'gantt_context' } }),
        JSON.stringify({ type: 'tool/call', time: T1, data: { name: 42, arguments: '{}' } }),
        callLine(T1, 'gantt_context', { id: '3.1.3.1' }),
        callLine(T2, 'gantt_search', '{"q":"memory"}'),
        callLine(T2, 'toolbox', JSON.stringify({ action: 'call', tool: 'gantt_suggest_landing', arguments: { title: 'x' } })),
        // Non-call toolbox actions and malformed envelopes do not count.
        callLine(T2, 'toolbox', JSON.stringify({ action: 'list', query: 'gantt_context' })),
        callLine(T2, 'toolbox', JSON.stringify({ action: 'call', tool: 42 })),
        callLine(T2, 'toolbox', '{"broken"'),
        callLine(T2, 'toolbox', 'null'),
        callLine(T2, 'toolbox', 42),
        callLine(T2, 'toolbox', { action: 'call', tool: 'gantt_context', arguments: null }),
        callLine(T2, 'toolbox', { action: 'call', tool: 'gantt_context', arguments: [1] }),
        callLine(T2, 'toolbox', { action: 'call', tool: 'gantt_context', arguments: '{"id":"1"}' }),
        callLine(T2, 'gantt_track', { summary: 'not a read' }),
        callLine(late, 'gantt_context', '{}'),
      ].join('\n')

      expect(parseSessionRecall(text)).toEqual({
        '2026-12-14': { ganttRead: true, dbFallback: false, historyFallback: false },
        '2026-12-15': { ganttRead: true, dbFallback: false, historyFallback: false },
      })
    } finally {
      restore()
    }
  })

  it('detects read-only SQLite access while ignoring writes, backups, and descriptions', () => {
    const commands = [
      'sqlite3 /data/dsh-home/gantt/tasks.db "SELECT count(*) FROM tasks"',
      'python3 -c "import sqlite3; print(sqlite3.connect(\'file:tasks.db?mode=ro\', uri=True).execute(\'select 1\').fetchall())"',
      'node --input-type=module -e "import { DatabaseSync } from \'node:sqlite\'; new DatabaseSync(\'/x/tasks.db\', { readOnly: true })"',
      'INSERT INTO backup SELECT * FROM tasks.db',
      'sqlite3 tasks.db "INSERT INTO tasks VALUES (1)"',
      'sqlite3 tasks.db "UPDATE tasks SET status = \'done\'"',
      'sqlite3 tasks.db "DELETE FROM tasks"',
      'DROP TABLE tasks',
      'ALTER TABLE tasks ADD COLUMN x TEXT',
      'ls -la /data/dsh-home/gantt/tasks.db',
      'cp tasks.db /tmp/backup.db',
      'echo hello',
    ]
    expect(commands.map(isDbFallback)).toEqual([
      true, true, true, true,
      false, false, false, false, false,
      false, false, false,
    ])

    const text = [
      callLine(T1, 'gantt_context', '{}'),
      // Read-only DB query through bash → fallback.
      callLine(T1, 'bash', { command: 'sqlite3 tasks.db "select * from tasks"' }),
      // A write-only SQL statement is not a read fallback.
      callLine(T1, 'bash', { command: 'sqlite3 tasks.db "INSERT INTO tasks VALUES (1)"' }),
      // Description alone never trips the detector.
      callLine(T1, 'bash', { description: 'sqlite3 tasks.db SELECT', command: 'git status' }),
      // Alternative shell command keys.
      callLine(T2, 'shell', { cmd: 'node -e "require(\'node:sqlite\')"' }),
      callLine(T2, 'sh', { script: 'python3 -c "import sqlite3"' }),
      callLine(T2, 'exec', { code: 'sqlite3 :memory: "select 1"' }),
      // Malformed JSON string arguments still expose raw command text.
      callLine(T2, 'bash', 'sqlite3 tasks.db "SELECT 1"'),
      // Non-string command values and null/array arguments fall back safely.
      callLine(T2, 'bash', { command: 123 }),
      callLine(T2, 'bash', null),
      callLine(T2, 'bash', 'null'),
      callLine(T2, 'bash', '[1]'),
      callLine(T2, 'bash', [1]),
      callLine(T2, 'bash', 'not json'),
      // A session with only DB reads and no Gantt read has dbFallback=true, ganttRead=false.
      callLine(T2, 'bash', { command: 'sqlite3 tasks.db "SELECT 1"' }),
    ].join('\n')
    expect(parseSessionRecall(text)).toEqual({
      '2026-12-14': { ganttRead: true, dbFallback: true, historyFallback: false },
      '2026-12-15': { ganttRead: false, dbFallback: true, historyFallback: false },
    })
  })

  it('detects history-search tools and direct session-log reads', () => {
    const logPath = '/data/dsh-home/sessions/--ws--/session-abc/session.v4.jsonl.zstd'
    const text = [
      callLine(T1, 'gantt_context', '{}'),
      callLine(T1, 'toolbox', { action: 'call', tool: 'hermes-history', arguments: { q: 'memory' } }),
      callLine(T1, 'session_search', { q: 'memory' }),
      callLine(T1, 'sessions_search', '{}'),
      callLine(T1, 'grep', { pattern: 'gantt', path: logPath }),
      callLine(T1, 'read', { file_path: 'sessions/ws/sess/session.v1.jsonl' }),
      callLine(T1, 'bash', { command: `zstdcat ${logPath}` }),
      // Non-history calls that must not match.
      callLine(T1, 'read', { file_path: '/data/home/work/AGENTS.md' }),
      callLine(T1, 'read', { file_path: 123 }),
      callLine(T1, 'grep', { pattern: 'gantt' }),
      callLine(T1, 'edit', { file_path: logPath }),
      callLine(T1, 'bash', { command: 'ls -la /data/dsh-home/sessions/--ws--/session-abc/' }),
    ].join('\n')
    expect(parseSessionRecall(text)).toEqual({
      '2026-12-14': { ganttRead: true, dbFallback: false, historyFallback: true },
    })
  })

  it('handles a windows-style session log path and plain shell names', () => {
    const text = [
      callLine(T1, 'bash', { command: 'type C:\\Users\\me\\.dsh\\sessions\\ws\\s1\\session.v2.jsonl' }),
    ].join('\n')
    expect(parseSessionRecall(text)).toEqual({
      '2026-12-14': { ganttRead: false, dbFallback: false, historyFallback: true },
    })
  })
})

describe('cached recall validation and aggregation', () => {
  it('accepts well-formed rollups and rejects damaged shapes', () => {
    const valid = { '2026-12-14': { ganttRead: true, dbFallback: false, historyFallback: false } }
    expect(isSessionRecall(valid)).toBe(true)
    expect(isSessionRecall({})).toBe(true)
    for (const bad of [
      null,
      undefined,
      [],
      'broken',
      { '2026-12-14': null },
      { '2026-12-14': [] },
      { '2026-12-14': { ganttRead: 'yes', dbFallback: false, historyFallback: false } },
      { '2026-12-14': { ganttRead: true, dbFallback: 1, historyFallback: false } },
      { '2026-12-14': { ganttRead: true, dbFallback: false, historyFallback: null } },
    ]) {
      expect(isSessionRecall(bad)).toBe(false)
    }
  })

  it('aggregates only session-days with a Gantt read and marks any fallback once', () => {
    const totals = aggregateSessionRecall([
      { '2026-12-14': { ganttRead: true, dbFallback: false, historyFallback: false } },
      { '2026-12-14': { ganttRead: true, dbFallback: true, historyFallback: true } },
      { '2026-12-15': { ganttRead: false, dbFallback: true, historyFallback: true } },
      { '2026-12-16': { ganttRead: true, dbFallback: false, historyFallback: true } },
    ])
    expect(totals).toEqual({
      '2026-12-14': { ganttSessions: 2, fallbackSessions: 1 },
      '2026-12-16': { ganttSessions: 1, fallbackSessions: 1 },
    })
  })
})
