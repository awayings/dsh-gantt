import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { TOOL_NAMES, toolDefinitions } from '../../src/host/tools.js'

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** Exec carrying a conversation id and a durable turn index. */
function exec(sessionId, turn = 3) {
  return { agent: { session: { id: sessionId, snapshotEvents: () => [{ type: 'turn/start', data: { turn } }] } } }
}

/** Seed track → node → task and focus the task for one conversation. */
function focusTask() {
  const track = store.create({ title: 'Content platform', kind: 'track', ref: 'T1' })
  const node = store.create({ title: 'Weekly report', parentId: track.id })
  const task = store.create({ title: 'Collect data', parentId: node.id, doneWhen: 'Data table ready' })
  store.setFocus('session-a', task.id)
  return { track, node, task }
}

/** All usage events in insertion order, meta parsed. */
function usage() {
  return /** @type {any[]} */ (store.db.prepare('SELECT kind, tool, session_id, turn, task_id, result, meta FROM usage_events ORDER BY rowid').all())
    .map(row => ({ ...row, meta: JSON.parse(row.meta) }))
}

/** One tool definition by name. */
function tool(name) {
  const found = toolDefinitions(store).find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`missing tool ${name}`)
  return found
}

describe('assistant tool telemetry', () => {
  it('records focused, unchanged, full, overview, drill-down, error, and advice context reads', async () => {
    const { task } = focusTask()
    store.setFocus('tele-context', task.id)
    const context = tool(TOOL_NAMES.context)
    await context.execute({}, exec('tele-context', 3))
    await context.execute({}, exec('tele-context', 4))
    await context.execute({ full: true }, exec('tele-context', 5))
    await context.execute({ id: task.number }, exec('tele-context', 6))
    await expectReject(context.execute({ id: 'missing' }, exec('tele-context', 7)))
    await context.execute({}, exec('tele-overview', 8))
    await context.execute({ for: `整理 ${task.title} 的格式` }, exec('tele-overview', 9))
    await context.execute({}, {})

    const rows = usage()
    const focused = rows.filter(row => row.session_id === 'tele-context')
    expect(focused.map(row => [row.kind, row.result, row.turn])).toEqual([
      ['context', 'focus', 3],
      ['context', 'focus', 4],
      ['context', 'focus', 5],
      ['context', 'drilldown', 6],
      ['context', 'error', 7],
    ])
    expect(focused[0].meta).toMatchObject({ mode: 'focus', cached: false })
    expect(focused[1].meta).toMatchObject({ mode: 'focus', cached: true })
    expect(focused[2].meta).toMatchObject({ mode: 'focus', cached: false })
    expect(focused[3].meta).toMatchObject({ mode: 'drilldown', childCount: 0 })
    expect(focused[4].meta).toMatchObject({ mode: 'drilldown', requested: 'missing' })
    expect(typeof focused[4].meta.error).toBe('string')

    const overview = rows.filter(row => row.session_id === 'tele-overview')
    expect(overview.map(row => [row.kind, row.result, row.tool])).toEqual([
      ['context', 'overview', 'gantt_context'],
      ['classify', 'child', 'gantt_context'],
      ['context', 'suggest', 'gantt_context'],
    ])
    expect(overview[0].meta).toMatchObject({ mode: 'overview', cached: false })
    expect(overview[1].meta).toMatchObject({ purpose: 'context_for', queryTitle: `整理 ${task.title} 的格式` })
    expect(overview[2].meta).toMatchObject({ mode: 'suggest' })
    expect(usage().some(row => row.session_id === '')).toBe(false)
  })

  it('records a failed drill-down whose error is not an Error instance', async () => {
    const context = toolDefinitions(/** @type {any} */ ({
      getRow: () => { throw 'boom' },
      recordUsage: () => {},
    })).find(entry => entry.name === TOOL_NAMES.context)
    const error = await context.execute({ id: 'x' }, exec('tele-throw', 1)).then(() => null, caught => caught)
    expect(error).toBe('boom')
  })

  it('records context reads when the parent node disappears during telemetry', async () => {
    const recorded = []
    const context = toolDefinitions(/** @type {any} */ ({
      getRow: id => ({ id }),
      treeOverview: () => ({ markdown: '# next', chars: 6 }),
      getNode: () => null,
      recordUsage: (entry) => { recorded.push(entry) },
    })).find(entry => entry.name === TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({ id: 'gone' }, exec('tele-vanished', 1)))
    expect(value.markdown).toBe('# next')
    expect(recorded[0].meta).toMatchObject({ mode: 'drilldown', childCount: 0 })
  })

  it('records explicit writes as resolutions and moveTo as a correction', async () => {
    const { track, node, task } = focusTask()
    const trackTool = tool(TOOL_NAMES.track)
    const create = tool(TOOL_NAMES.createTask)
    const capture = tool(TOOL_NAMES.capture)
    const update = tool(TOOL_NAMES.update)
    await trackTool.execute({ id: task.id, summary: 'tracked explicitly' }, exec('tele-writes', 2))
    await create.execute({ parent: task.id, title: 'Deep dive', doneWhen: 'Notes ready' }, exec('tele-writes', 3))
    await create.execute({ id: task.id, title: 'Sibling', doneWhen: 'Done' }, exec('tele-writes', 4))
    createRootSibling: {
      const root = store.create({ title: 'Another root', kind: 'track', ref: 'T2' })
      await create.execute({ id: root.id, title: 'Root sibling' }, exec('tele-writes', 5))
    }
    await capture.execute({ id: track.id, title: 'Idea', inspiration: 'words' }, exec('tele-writes', 6))
    store.create({ title: 'Another area', kind: 'track', ref: 'T9' })
    await update.execute({ id: task.id, moveTo: 'T9' }, exec('tele-writes', 7))

    const rows = usage().filter(row => row.session_id === 'tele-writes')
    expect(rows.map(row => [row.kind, row.tool, row.result])).toEqual([
      ['resolve', 'gantt_track', 'resolved'],
      ['resolve', 'gantt_create_task', 'resolved'],
      ['resolve', 'gantt_create_task', 'resolved'],
      ['resolve', 'gantt_create_task', 'resolved'],
      ['resolve', 'gantt_capture', 'resolved'],
      ['correction', 'gantt_update_task', 'moved'],
    ])
    expect(rows[0].meta).toEqual({ purpose: 'track', attachId: task.id, targetId: task.id })
    expect(rows[1].meta).toEqual({ purpose: 'create', attachId: task.id, targetId: '' })
    expect(rows[2].meta).toEqual({ purpose: 'create', attachId: node.id, targetId: task.id })
    expect(rows[3].meta).toEqual({ purpose: 'create', attachId: '', targetId: `${rows[3].meta.targetId}` })
    expect(rows[4].meta).toEqual({ purpose: 'capture', attachId: track.id, targetId: track.id })
    expect(rows[5].meta).toMatchObject({ taskId: task.id, fromParentId: node.id })
    expect(rows[5].meta.toParentId).toEqual(expect.any(String))
  })

  it('records classifier decisions for track, suggest, and create', async () => {
    const { task } = focusTask()
    const create = tool(TOOL_NAMES.createTask)
    const trackTool = tool(TOOL_NAMES.track)
    const suggest = tool(TOOL_NAMES.suggestLanding)

    await trackTool.execute({ summary: `完成 ${task.title}` }, exec('tele-landing', 10))
    await suggest.execute({ title: `完成 ${task.title}` }, exec('tele-landing', 11))
    await expectReject(create.execute({ title: 'report data collect' }, exec('tele-landing', 12)))
    await expectReject(create.execute({ title: task.title }, exec('tele-landing', 13)))
    await create.execute({ title: 'Weekly report data pass', doneWhen: '格式定稿' }, exec('tele-landing', 14))

    const rows = usage().filter(row => row.kind === 'classify').map(row => row.meta)
    expect(rows.map(meta => [meta.purpose, meta.decision, meta.decisive])).toEqual([
      ['write', 'reuse', true],
      ['suggest', 'reuse', true],
      ['write', 'child', false],
      ['write', 'reuse', true],
      ['write', 'child', true],
    ])
    expect(rows[0].candidates).toEqual([])
    expect(rows[1].candidates).toEqual([])
    expect(rows[2].candidates.length).toBeGreaterThanOrEqual(2)
    expect(rows[4].createdTaskId).toEqual(expect.any(String))
    expect(rows[4].createdTitle).toBe('Weekly report data pass')
  })

  it('records classifier decisions for capture', async () => {
    const { task, node } = focusTask()
    const capture = tool(TOOL_NAMES.capture)
    await expectReject(capture.execute({ title: 'collect report', inspiration: 'W' }, exec('tele-capture', 20)))
    await expectReject(capture.execute({ title: task.title, inspiration: 'W' }, exec('tele-capture', 21)))
    store.create({ title: 'Collect data again', parentId: node.id })
    await capture.execute({ title: 'Collect data table appendix', inspiration: '用户 11/23：数据表还要加一列' }, exec('tele-capture', 22))

    const rows = usage().filter(row => row.kind === 'classify').map(row => row.meta)
    expect(rows.map(meta => [meta.purpose, meta.decision, meta.decisive])).toEqual([
      ['write', 'ambiguous', false],
      ['write', 'reuse', true],
      ['write', 'child', true],
    ])
    expect(rows[0].candidates.length).toBeGreaterThanOrEqual(2)
    expect(rows[2].createdTaskId).toEqual(expect.any(String))
    expect(rows[2].createdTitle).toBe('Collect data table appendix')
  })


  it('records a correction when a root task moves under a track', async () => {
    const root = store.create({ title: 'Root task' })
    const target = store.create({ title: 'Target track', kind: 'track' })
    const update = tool(TOOL_NAMES.update)
    await update.execute({ id: root.id, moveTo: target.id }, exec('tele-root-move', 1))
    const row = usage().find(entry => entry.session_id === 'tele-root-move')
    expect(row.kind).toBe('correction')
    expect(row.meta).toMatchObject({ taskId: root.id, fromParentId: '', toParentId: target.id })
  })
  it('records empty-tree refusals for track, create, and capture', async () => {
    const trackTool = tool(TOOL_NAMES.track)
    const create = tool(TOOL_NAMES.createTask)
    const capture = tool(TOOL_NAMES.capture)
    await expectReject(trackTool.execute({ summary: 'nothing' }, exec('tele-empty', 1)))
    await expectReject(create.execute({ title: 'X' }, exec('tele-empty', 2)))
    await expectReject(capture.execute({ title: 'X', inspiration: 'W' }, exec('tele-empty', 3)))
    const rows = usage().filter(row => row.kind === 'classify')
    expect(rows.map(row => row.meta.decision)).toEqual(['empty', 'empty', 'empty'])
    expect(rows.map(row => row.result)).toEqual(['empty', 'empty', 'empty'])
  })

  it('records ambiguous track refusals with candidates', async () => {
    focusTask()
    const trackTool = tool(TOOL_NAMES.track)
    await expectReject(trackTool.execute({ summary: 'collect report 评审' }, exec('tele-track-refuse', 1)))
    const row = usage().find(entry => entry.session_id === 'tele-track-refuse')
    expect(row.meta).toMatchObject({ purpose: 'write', decision: 'ambiguous', decisive: false })
    expect(row.meta.candidates.length).toBeGreaterThanOrEqual(2)
  })
})

/** Assert a tool call rejects and return the error. */
async function expectReject(promise) {
  const error = await promise.then(() => null, caught => caught)
  expect(error).toBeInstanceOf(Error)
  return error
}
