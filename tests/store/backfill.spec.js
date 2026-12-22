import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import {
  backfillTimeline,
  countDrilldownChildren,
  endOfDayMs,
  extractGanttCalls,
  parseTrackerLog,
  readTrackerTreeHistory,
  reconstructDayRows,
  usageFromCall,
} from '../../src/host/store/backfill.js'
import { parseTree } from '../../src/host/tracker/tree.js'
import { makeRow, makeTempDir, removeTempDir } from '../helpers/gantt.js'

/** @type {string[]} */
const tempDirs = []
/** @type {GanttStore | undefined} */
let store

afterEach(() => {
  store?.close()
  store = undefined
  while (tempDirs.length > 0) removeTempDir(/** @type {string} */ (tempDirs.pop()))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** @param {string} prefix */
function tempDir(prefix) {
  const dir = makeTempDir(prefix)
  tempDirs.push(dir)
  return dir
}

/**
 * @param {string} callId
 * @param {unknown} name
 * @param {unknown} args
 * @param {number} time
 * @param {number} [seq]
 */
function callLine(callId, name, args, time, seq = 1) {
  return JSON.stringify({
    type: 'tool/call',
    seq,
    time,
    data: { turn: 2, step: 1, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
  })
}

/**
 * @param {string} callId
 * @param {string} text
 * @param {boolean} [isError]
 * @param {number} [seq]
 */
function resultLine(callId, text, isError = false, seq = 2) {
  return JSON.stringify({
    type: 'tool/result',
    seq,
    time: 1,
    data: {
      toolCallId: callId,
      message: { role: 'tool', isError, content: [{ type: 'text', text }, { type: 'image', path: 'x' }, { type: 'text', text: 42 }] },
    },
  })
}

const TREE_V1 = [
  '## 三、六条支线',
  '',
  '| id | 名称 | 赛道 | 优先级 | 状态 | 卡点 |',
  '| --- | --- | --- | --- | --- | --- |',
  '| 1 | 投资系统 | 核心 | P0 | 进行 |  |',
  '## 四、节点表',
  '',
  '| id | 支线 | 标题 | 状态 | 开始 | 结束 | 依赖 | 完成标准 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| 1.1 | 1 | 子节点甲 | 进行 | 2026-11-01 | 2026-11-30 |  | 写完报告 |',
  '| 1.1.1 | 1 | 叶子乙 | 未开始 | 2026-11-01 | 2026-11-30 |  |  |',
].join('\n')

const TREE_V2 = TREE_V1.replace('| 1.1.1 | 1 | 叶子乙 | 未开始 | 2026-11-01 | 2026-11-30 |  |  |', '| 1.1.1 | 1 | 叶子乙 | 未开始 | 2026-11-01 | 2026-11-30 |  | 补齐标准 |')
  + '\n| 1.2 | 1 | 节点丙 | 未开始 | 2026-11-01 | 2026-11-30 |  | 新标准 |\n| 1.3 | 1 | 节点丁 | 未开始 | 2026-11-01 | 2026-11-30 |  | 坏时间标准 |\n'

describe('extractGanttCalls', () => {
  it('pairs direct and toolbox-wrapped calls with results in time order', () => {
    const text = [
      '{"tool/ broken' +
        'not json',
      JSON.stringify({ type: 'tool/call', data: { callId: 'broken', name: 'gantt_context', arguments: '{' } }),
      JSON.stringify({ type: 'tool/call', time: 100, data: { callId: 'bad-time', name: 'gantt_context', arguments: '{}' } }),
      JSON.stringify({ type: 'tool/call', time: 0, data: { callId: 'zero', name: 'gantt_context', arguments: '{}' } }),
      JSON.stringify({ type: 'tool/call', time: 100, data: { name: 'gantt_context', arguments: '{}' } }),
      callLine('b', 'toolbox', JSON.stringify({ action: 'call', tool: 'gantt_context', arguments: '{"id":"3"}' }), 200, 1),
      callLine('a', 'gantt_context', {}, 200, 1),
      callLine('c', 'toolbox', { action: 'call', tool: 'gantt_update_task', arguments: { id: '1', moveTo: '2' } }, 300),
      callLine('skip-tool', 'bash', { command: 'ls' }, 50),
      callLine('skip-action', 'toolbox', { action: 'list' }, 50),
      callLine('skip-no-tool', 'toolbox', { action: 'call' }, 50),
      callLine('skip-bad-outer', 'toolbox', '{bad', 50),
      callLine('skip-noname', 42, {}, 50),
      callLine('skip-null', 'gantt_context', 'null', 50),
      callLine('skip-array', 'gantt_context', '[1]', 50),
      callLine('skip-num', 'gantt_context', 42, 50),
      JSON.stringify({ type: 'tool/call', time: 50, data: { callId: 'skip-raw-null', name: 'gantt_context', arguments: null } }),
      JSON.stringify({ type: 'tool/call', time: 50, data: { callId: 'skip-raw-array', name: 'gantt_context', arguments: [1] } }),
      JSON.stringify({ type: 'tool/call', time: 50, data: { callId: 'skip-raw-number', name: 'gantt_context', arguments: 42 } }),
      callLine('unanswered', 'gantt_context', {}, 400),
      resultLine('orphan-result', 'ignored'),
      resultLine('a', '# 甘特图任务上下文\n- x'),
      resultLine('b', '# 3 标题（任务 · 进行中）的下一层\n\n- 3.1 子项'),
      JSON.stringify({ type: 'tool/result', data: { message: { toolCallId: 'c', isError: true, content: 'bad' } } }),
    ].join('\n')
    const calls = extractGanttCalls(text, 'session-1')
    expect(calls.map(call => call.callId)).toEqual(['a', 'b', 'c'])
    expect(calls[0]).toMatchObject({ sessionId: 'session-1', name: 'gantt_context', args: {}, turn: 2, ok: true, text: '# 甘特图任务上下文\n- x' })
    expect(calls[1]).toMatchObject({ name: 'gantt_context', args: { id: '3' }, ok: true })
    expect(calls[2]).toMatchObject({ name: 'gantt_update_task', args: { id: '1', moveTo: '2' }, ok: false, text: '' })
  })

  it('breaks time ties by callId and defaults missing turn/seq/arguments', () => {
    const text = [
      JSON.stringify({ type: 'tool/call', time: 500, data: { callId: 'z', name: 'gantt_track' } }),
      JSON.stringify({ type: 'tool/call', time: 500, data: { callId: 'y', name: 'gantt_track', arguments: {} } }),
      resultLine('z', 'ok'),
      resultLine('y', 'ok'),
    ].join('\n')
    const calls = extractGanttCalls(text, 'session-2')
    expect(calls.map(call => call.callId)).toEqual(['y', 'z'])
    expect(calls[0]).toMatchObject({ turn: null, seq: 0, args: {} })
  })

  it('accepts object arguments and ignores unrelated tool events', () => {
    const text = [
      JSON.stringify({ type: 'tool/call', time: 10, data: { callId: 'obj', name: 'toolbox', arguments: { action: 'call', tool: 'gantt_context', arguments: { id: '1' } } } }),
      JSON.stringify({ type: 'tool/delta', data: {} }),
      JSON.stringify({ type: 'tool/result', data: { message: { content: [] } } }),
      resultLine('obj', 'x'),
    ].join('\n')
    const calls = extractGanttCalls(text, 'session-obj')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ name: 'gantt_context', args: { id: '1' } })
  })
})

describe('usageFromCall', () => {
  /** @param {Partial<import('../../src/host/store/backfill.js').SessionToolCall>} [patch] */
  function makeCall(patch = {}) {
    return {
      callId: 'c1',
      sessionId: 's1',
      name: 'gantt_context',
      args: {},
      turn: 1,
      time: 1,
      at: '2026-11-16T00:00:00.000Z',
      seq: 1,
      ok: true,
      text: '',
      ...patch,
    }
  }

  it('counts only top-level overview lines as drilldown children', () => {
    expect(countDrilldownChildren('# 3 标题\n\n- 3.1 甲\n  - nested\n- 3.2 乙\n')).toBe(2)
  })

  it('maps drilldown success and error, preserving focus state', () => {
    const ok = usageFromCall(makeCall({ args: { id: '3' }, text: '# 3 的下一层\n\n- 3.1 甲\n- 3.2 乙\n' }), true)
    expect(ok).toEqual({
      entry: { kind: 'context', tool: 'gantt_context', result: 'drilldown', meta: { mode: 'drilldown', childCount: 2, chars: 26, backfilled: true } },
      focused: true,
    })
    const failed = usageFromCall(makeCall({ args: { id: '9.9' }, ok: false, text: 'not found' }), false)
    expect(failed).toEqual({
      entry: { kind: 'context', tool: 'gantt_context', result: 'error', meta: { mode: 'drilldown', requested: '9.9', backfilled: true } },
      focused: false,
    })
  })

  it('maps suggest, cached, overview, focus, and unknown context reads', () => {
    const suggest = usageFromCall(makeCall({ args: { id: ' ', for: '新工作' } }), true)
    expect(suggest.entry).toMatchObject({ result: 'suggest', meta: { mode: 'suggest', focus: true } })
    expect(suggest.focused).toBe(true)

    const cachedFocus = usageFromCall(makeCall({ text: '# 甘特图上下文（与上次读取一致）\n未变化' }), true)
    expect(cachedFocus.entry).toMatchObject({ result: 'focus', meta: { mode: 'focus', cached: true } })
    const cachedOverview = usageFromCall(makeCall({ text: '# 甘特图上下文（与上次读取一致）\n未变化' }), false)
    expect(cachedOverview.entry).toMatchObject({ result: 'overview', meta: { mode: 'overview', cached: true } })

    const overview = usageFromCall(makeCall({ text: '# 甘特图任务上下文\n## 当前会话没有聚焦任务\n...' }), true)
    expect(overview).toMatchObject({ entry: { result: 'overview', meta: { cached: false } }, focused: false })
    const focus = usageFromCall(makeCall({ text: '# 甘特图任务上下文\n聚焦链路' }), false)
    expect(focus).toMatchObject({ entry: { result: 'focus', meta: { cached: false } }, focused: true })

    const unknown = usageFromCall(makeCall({ text: 'unexpected output' }), true)
    expect(unknown).toEqual({ entry: null, focused: true })
  })

  it('maps context view reads and ignores failed views', () => {
    const view = usageFromCall(makeCall({ args: { view: 'brief' }, text: '# 每日简报' }), true)
    expect(view).toEqual({
      entry: { kind: 'context', tool: 'gantt_context', result: 'brief', meta: { mode: 'brief', chars: 6, backfilled: true } },
      focused: true,
    })
    expect(usageFromCall(makeCall({ args: { view: 'brief' }, ok: false, text: 'bad' }), true))
      .toEqual({ entry: null, focused: true })
  })

  it('maps moveTo corrections and ignores other or failed writes', () => {
    const moved = usageFromCall(makeCall({ name: 'gantt_update_task', args: { id: '3.1', moveTo: '2' } }), false)
    expect(moved).toEqual({
      entry: { kind: 'correction', tool: 'gantt_update_task', taskId: '3.1', result: 'moved', meta: { taskId: '3.1', backfilled: true } },
      focused: false,
    })
    const noId = usageFromCall(makeCall({ name: 'gantt_update_task', args: { moveTo: '2' } }), false)
    expect(noId.entry).toMatchObject({ taskId: '' })
    expect(usageFromCall(makeCall({ name: 'gantt_update_task', args: { moveTo: '2' }, ok: false }), false).entry).toBeNull()
    expect(usageFromCall(makeCall({ name: 'gantt_update_task', args: { moveTo: ' ' } }), false).entry).toBeNull()
    expect(usageFromCall(makeCall({ name: 'gantt_create_task', args: { title: 'x' } }), false).entry).toBeNull()
  })
})

describe('tracker history and day reconstruction', () => {
  it('resolves task-day end instants in explicit zones', () => {
    expect(new Date(endOfDayMs('2026-12-15', 'Asia/Shanghai')).toISOString()).toBe('2026-12-15T15:59:59.999Z')
    expect(new Date(endOfDayMs('2026-12-15', 'UTC')).toISOString()).toBe('2026-12-15T23:59:59.999Z')
  })

  it('reads committed TREE.md versions and tolerates non-git or deleted files', () => {
    expect(readTrackerTreeHistory('/nonexistent-tracker-dir')).toEqual([])
    const plain = tempDir('dsh-gantt-plain-')
    expect(readTrackerTreeHistory(plain)).toEqual([])

    const repo = tempDir('dsh-gantt-tracker-')
    const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    const commit = (message, date) => execFileSync('git', ['-C', repo, 'commit', '-q', '-m', message], {
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    })
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    fs.writeFileSync(path.join(repo, 'README.md'), 'init\n')
    git('add', '.')
    commit('init', '2026-11-10T10:00:00+08:00')
    fs.writeFileSync(path.join(repo, 'TREE.md'), TREE_V1)
    git('add', 'TREE.md')
    commit('add tree v1', '2026-11-15T10:00:00+08:00')
    fs.writeFileSync(path.join(repo, 'TREE.md'), TREE_V2)
    git('add', 'TREE.md')
    commit('update tree v2', '2026-11-20T10:00:00+08:00')
    git('rm', '-q', 'TREE.md')
    commit('remove tree', '2026-11-21T10:00:00+08:00')

    const history = readTrackerTreeHistory(repo)
    expect(history).toHaveLength(2)
    expect(history[0].nodes).toHaveLength(2)
    expect(history[1].nodes).toHaveLength(4)
    expect(history[0].ms).toBeLessThanOrEqual(history[1].ms)
  })
})

describe('parseTrackerLog', () => {
  it('parses git log lines defensively', () => {
    const hash = 'a'.repeat(40)
    const stdout = [
      `${hash}\x1f2026-12-15T02:03:04+08:00`,
      '',
      `${'b'.repeat(40)}2026-12-15T02:03:04+08:00`,
      `${'c'.repeat(40)}\x1fnot-a-date`,
      `${'d'.repeat(39)}\x1f2026-12-15T02:03:04+08:00`,
    ].join('\n')
    expect(parseTrackerLog(stdout)).toEqual([
      { hash, at: '2026-12-15T02:03:04+08:00', ms: Date.parse('2026-12-15T02:03:04+08:00') },
    ])
    expect(parseTrackerLog('')).toEqual([])
  })
})

describe('reconstructDayRows', () => {
  const v1 = { tracks: parseTree(TREE_V1).tracks, nodes: parseTree(TREE_V1).nodes }
  const v2 = { tracks: parseTree(TREE_V2).tracks, nodes: parseTree(TREE_V2).nodes }
  const history = [
    { at: '2026-11-15T10:00:00+08:00', ms: Date.parse('2026-11-15T10:00:00+08:00'), ...v1 },
    { at: '2026-11-20T10:00:00+08:00', ms: Date.parse('2026-11-20T10:00:00+08:00'), ...v2 },
  ]
  const rows = [
    makeRow({ id: 't-track', kind: 'track', ref: 'track:1', source: 'tracker', title: '投资系统', createdAt: '2026-11-15T08:00:00.000Z' }),
    makeRow({ id: 't-node-1', kind: 'node', ref: 'node:1.1', source: 'tracker', parentId: 't-track', title: '子节点甲', doneWhen: '写完报告', createdAt: '2026-11-15T08:00:00.000Z' }),
    makeRow({ id: 't-leaf', kind: 'node', ref: 'node:1.1.1', source: 'tracker', parentId: 't-node-1', title: '叶子乙', doneWhen: '', createdAt: '2026-11-15T08:00:00.000Z' }),
    makeRow({ id: 't-late', kind: 'node', ref: 'node:1.2', source: 'tracker', parentId: 't-track', title: '节点丙', doneWhen: '新标准', createdAt: '2026-11-20T12:00:00.000Z' }),
    makeRow({ id: 't-ghost', kind: 'node', ref: 'node:9.9', source: 'tracker', title: '不在快照里', createdAt: '2026-11-15T08:00:00.000Z' }),
    makeRow({ id: 't-badtime', kind: 'node', ref: 'node:1.3', source: 'tracker', title: '坏时间', createdAt: 'not-a-date' }),
    makeRow({ id: 't-noref', kind: 'node', ref: '', source: 'tracker', title: '无 ref', createdAt: '2026-11-15T08:00:00.000Z' }),
    makeRow({ id: 'm-1', parentId: 't-node-1', title: '手动一', doneWhen: '标准一', createdAt: '2026-11-16T02:00:00.000Z' }),
    makeRow({ id: 'm-2', parentId: 'm-1', title: '手动二', doneWhen: '', createdAt: '2026-11-16T03:00:00.000Z' }),
    makeRow({ id: 'm-late', parentId: null, title: '手动手动', createdAt: '2026-11-21T00:00:00.000Z' }),
    makeRow({ id: 'm-badtime', parentId: null, title: '手动坏时间', createdAt: 'nope' }),
    makeRow({ id: 'm-orphan', parentId: 'missing', title: '孤儿', createdAt: '2026-11-16T04:00:00.000Z' }),
    makeRow({ id: 'm-root', parentId: null, title: '根', createdAt: '2026-11-16T05:00:00.000Z' }),
    makeRow({ id: 'm-early', parentId: 't-node-1', title: '早于快照', createdAt: '2026-11-10T00:00:00.000Z' }),
  ]

  it('uses the latest TREE.md version and only imported refs on that day', () => {
    const day = reconstructDayRows({ day: '2026-11-16', history, rows, timeZone: 'UTC' })
    expect(day.map(row => row.id).sort()).toEqual([
      'm-1', 'm-2', 'm-early', 'm-orphan', 'm-root', 'tracker:node:1.1', 'tracker:node:1.1.1', 'tracker:track:1',
    ])
    expect(day.find(row => row.id === 'tracker:node:1.1')).toMatchObject({ parentId: 'tracker:track:1', title: '子节点甲', doneWhen: '写完报告' })
    expect(day.find(row => row.id === 'm-1').parentId).toBe('tracker:node:1.1')
    expect(day.find(row => row.id === 'm-2').parentId).toBe('m-1')
    expect(day.find(row => row.id === 'm-orphan').parentId).toBeNull()
    expect(day.find(row => row.id === 'm-root').parentId).toBeNull()
  })

  it('moves to the newer TREE.md version after its commit', () => {
    const day = reconstructDayRows({ day: '2026-11-21', history, rows, timeZone: 'UTC' })
    expect(day.find(row => row.id === 'tracker:node:1.2')).toMatchObject({ parentId: 'tracker:track:1', doneWhen: '新标准' })
    expect(day.find(row => row.id === 'tracker:node:1.1.1').doneWhen).toBe('补齐标准')
    expect(day.some(row => row.id === 'm-late')).toBe(true)
  })

  it('degrades to manual rows alone before the first TREE.md commit', () => {
    const day = reconstructDayRows({ day: '2026-11-10', history, rows, timeZone: 'UTC' })
    expect(day.every(row => row.source !== 'tracker')).toBe(true)
    expect(day.map(row => row.id)).toEqual(['m-early'])
    expect(day[0].parentId).toBeNull()
  })
})

describe('backfillTimeline', () => {
  /**
   * @param {string} root
   * @param {string} workspace
   * @param {string} session
   * @param {string[]} lines
   * @param {number} [generation]
   */
  function writeLog(root, workspace, session, lines, generation = 4) {
    const dir = path.join(root, workspace, session)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `session.v${generation}.jsonl.zstd`)
    fs.writeFileSync(file, zstdCompressSync(Buffer.from(lines.join('\n') + '\n')))
    return file
  }

  const NOV16 = Date.parse('2026-11-16T01:00:00.000Z')

  it('backfills context usage before live telemetry and never overwrites snapshots', async () => {
    const sessionsRoot = tempDir('dsh-gantt-sessions-')
    writeLog(sessionsRoot, '.hidden', 'session-hidden', [callLine('h', 'gantt_context', {}, NOV16), resultLine('h', 'x')])
    writeLog(sessionsRoot, 'ws', 'session-a', [
      callLine('old', 'gantt_context', {}, NOV16 - 1000),
      resultLine('old', '# 甘特图任务上下文\n## 当前会话没有聚焦任务'),
    ], 1)
    writeLog(sessionsRoot, 'ws', 'session-a', [
      callLine('c1', 'gantt_context', {}, NOV16),
      callLine('c2', 'gantt_context', { id: '1' }, NOV16 + 1000),
      callLine('c3', 'toolbox', JSON.stringify({ action: 'call', tool: 'gantt_context', arguments: '{"for":"新工作"}' }), NOV16 + 2000),
      callLine('c4', 'gantt_update_task', { id: 'm-1', moveTo: 'm-root' }, NOV16 + 3000),
      callLine('c5', 'gantt_update_task', { id: 'm-1', status: 'done' }, NOV16 + 4000),
      callLine('c6', 'gantt_context', {}, NOV16 + 5000),
      resultLine('c6', '# 甘特图上下文（与上次读取一致）\n未变化'),
      resultLine('c1', '# 甘特图任务上下文\n## 当前会话没有聚焦任务\n...'),
      resultLine('c2', '# 1 投资系统 的下一层\n\n- 1.1 甲\n- 1.2 乙'),
      resultLine('c3', '# 甘特图任务上下文\n## 当前会话没有聚焦任务\n## 落点建议'),
      resultLine('c4', '已更新 1.1 → 1.2'),
      resultLine('c5', '已更新 1.1'),
    ])
    // A session directory without a log and a corrupt log are both skipped.
    fs.mkdirSync(path.join(sessionsRoot, 'ws', 'session-empty'), { recursive: true })
    fs.writeFileSync(path.join(sessionsRoot, 'ws', 'session-a', 'notes.txt'), 'not a session log')
    const corrupt = path.join(sessionsRoot, 'ws', 'session-bad')
    fs.mkdirSync(corrupt, { recursive: true })
    fs.writeFileSync(path.join(corrupt, 'session.v4.jsonl.zstd'), Buffer.from('not zstd'))
    // A call after the first live telemetry row is left to the live ledger.
    writeLog(sessionsRoot, 'ws', 'session-late', [
      callLine('late', 'gantt_context', {}, Date.parse('2026-11-17T01:00:00.000Z')),
      resultLine('late', '# 甘特图任务上下文\n## 当前会话没有聚焦任务'),
    ])

    store = new GanttStore(':memory:')
    const root = store.create({ title: 'Manual root', doneWhen: 'standard' })
    const child = store.create({ parentId: root.id, title: 'Manual child', doneWhen: 'standard' })
    store.db.prepare('UPDATE tasks SET created_at = ? WHERE id IN (?, ?)').run('2026-11-15T00:00:00.000Z', root.id, child.id)
    store.recordUsage({ kind: 'context', tool: 'gantt_context', sessionId: 'live', result: 'overview', at: '2026-11-17T00:00:00.000Z' })
    store.db.prepare('INSERT INTO metric_snapshots (day, at, tree) VALUES (?, ?, ?)').run('2026-11-16', 'x', JSON.stringify({ total: 999 }))

    const first = await backfillTimeline(store, {
      sessionsRoot,
      trackerDir: '/nonexistent-tracker-dir',
      now: new Date('2026-11-18T12:00:00.000Z'),
      timeZone: 'UTC',
    })
    expect(first).toEqual({
      usageInserted: 5,
      snapshotsInserted: 2,
      firstDay: '2026-11-15',
      lastDay: '2026-11-17',
      liveSince: '2026-11-17T00:00:00.000Z',
    })
    const usage = /** @type {any[]} */ (store.db.prepare('SELECT * FROM usage_events ORDER BY created_at').all())
    expect(usage).toHaveLength(6)
    const backfilled = usage.filter(row => row.id.startsWith('backfill:'))
    expect(backfilled.map(row => row.kind)).toEqual(['context', 'context', 'context', 'correction', 'context'])
    expect(JSON.parse(backfilled[0].meta)).toMatchObject({ mode: 'overview', backfilled: true })
    expect(JSON.parse(backfilled[1].meta)).toMatchObject({ mode: 'drilldown', childCount: 2, backfilled: true })
    expect(JSON.parse(backfilled[2].meta)).toMatchObject({ mode: 'suggest', focus: false, backfilled: true })
    expect(JSON.parse(backfilled[3].meta)).toMatchObject({ taskId: 'm-1', backfilled: true })
    expect(JSON.parse(backfilled[4].meta)).toMatchObject({ mode: 'overview', cached: true, backfilled: true })
    const snapshots = /** @type {any[]} */ (store.db.prepare('SELECT day, tree FROM metric_snapshots ORDER BY day').all())
    expect(snapshots.map(row => row.day)).toEqual(['2026-11-15', '2026-11-16', '2026-11-17'])
    expect(JSON.parse(snapshots[0].tree)).toMatchObject({
      total: 2,
      leaves: 1,
      leavesWithDoneWhen: 1,
      doneWhenCoverage: 1,
      backfilled: true,
    })
    expect(JSON.parse(snapshots[1].tree)).toEqual({ total: 999 })
    expect(JSON.parse(snapshots[2].tree)).toMatchObject({ total: 2, backfilled: true })

    const second = await backfillTimeline(store, {
      sessionsRoot,
      trackerDir: '/nonexistent-tracker-dir',
      now: new Date('2026-11-18T12:00:00.000Z'),
      timeZone: 'UTC',
    })
    expect(second).toMatchObject({ usageInserted: 0, snapshotsInserted: 0, liveSince: '2026-11-17T00:00:00.000Z' })
  })

  it('handles disabled sessions, empty stores, and invalid first-task timestamps', async () => {
    store = new GanttStore(':memory:')
    const disabled = await backfillTimeline(store, { sessionsRoot: null, trackerDir: '/nonexistent-tracker-dir', now: new Date('2026-11-18T12:00:00.000Z') })
    expect(disabled).toEqual({ usageInserted: 0, snapshotsInserted: 0, firstDay: null, lastDay: null, liveSince: null })

    const emptySessions = tempDir('dsh-gantt-empty-sessions-')
    const noTasks = await backfillTimeline(store, {
      sessionsRoot: '/nonexistent-sessions-dir',
      trackerDir: '/nonexistent-tracker-dir',
      now: new Date('2026-11-18T12:00:00.000Z'),
    })
    expect(noTasks).toMatchObject({ usageInserted: 0, snapshotsInserted: 0, firstDay: null, lastDay: null })

    const lockedRoot = tempDir('dsh-gantt-locked-sessions-')
    const locked = path.join(lockedRoot, 'ws', 'session-locked')
    fs.mkdirSync(locked, { recursive: true })
    fs.chmodSync(locked, 0o000)
    const lockedResult = await backfillTimeline(store, {
      sessionsRoot: lockedRoot,
      trackerDir: '/nonexistent-tracker-dir',
      now: new Date('2026-11-18T12:00:00.000Z'),
    })
    fs.chmodSync(locked, 0o755)
    expect(lockedResult).toMatchObject({ usageInserted: 0, snapshotsInserted: 0 })

    const root = store.create({ title: 'Invalid stamp' })
    store.db.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run('not-a-date', root.id)
    const invalid = await backfillTimeline(store, {
      sessionsRoot: emptySessions,
      trackerDir: '/nonexistent-tracker-dir',
      now: new Date('2026-11-18T12:00:00.000Z'),
    })
    expect(invalid).toMatchObject({ snapshotsInserted: 0, firstDay: null, lastDay: null })
  })

  it('resolves the session root from DSH_HOME and today when options are omitted', async () => {
    const home = tempDir('dsh-gantt-home-')
    writeLog(path.join(home, 'sessions'), 'ws', 'session-default', [
      callLine('d1', 'gantt_context', {}, NOV16),
      resultLine('d1', '# 甘特图任务上下文\n## 当前会话没有聚焦任务'),
    ])
    vi.stubEnv('DSH_HOME', home)
    store = new GanttStore(':memory:')
    const result = await backfillTimeline(store, { trackerDir: '/nonexistent-tracker-dir' })
    expect(result).toMatchObject({ usageInserted: 1, snapshotsInserted: 0, firstDay: null, lastDay: null })
    const rows = store.db.prepare('SELECT * FROM usage_events').all()
    expect(rows).toHaveLength(1)
    expect(rows[0].session_id).toBe('session-default')
  })
})
