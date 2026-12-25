import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { saveKnowledge } from '../../src/host/store/knowledge.js'
import { TOOL_NAMES, toolDefinitions } from '../../src/host/tools.js'

/** @typedef {import('../../src/host/tools.js').GanttTool} GanttTool */

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** @param {string} name @returns {GanttTool} */
function tool(name) {
  const found = toolDefinitions(store).find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`tool ${name} was not defined`)
  return found
}

/** Assert an async tool rejection carries a GanttError status. */
async function expectToolError(promise, message, status = 400) {
  const caught = await promise.then(() => null, error => error)
  expect(caught).toBeInstanceOf(Error)
  expect(caught.message).toBe(message)
  expect(caught.status).toBe(status)
}

/** Seed track → node → task. */
function seedTree() {
  const track = store.create({ title: 'Content platform', kind: 'track', ref: 'T1' })
  const node = store.create({ title: 'Weekly report', parentId: track.id })
  const task = store.create({ title: 'Collect data', parentId: node.id, doneWhen: 'Data table ready' })
  return { track, node, task }
}

/** One exec context carrying a session and turn. */
const execWithTurn = (/** @type {number} */ turn) => /** @type {any} */ ({
  agent: { session: { id: 'session-a', snapshotEvents: () => [{ type: 'turn/start', data: { turn } }] } },
})

describe('task metadata tools', () => {
  it('updates dates and full metadata through gantt_update_task', async () => {
    const { task } = seedTree()
    const update = tool(TOOL_NAMES.update)
    const value = /** @type {any} */ (await update.execute({
      id: task.id,
      startDate: '2026-12-20',
      endDate: '2026-12-25',
      tags: ['alpha', 'beta'],
      links: [{ type: 'url', ref: 'https://example.com', label: 'Example' }],
      lane: 'work',
      dep: 'node:1.1',
      landing: '1.1',
      estimate: '2h',
      category: 'A',
      inspiration: 'quote',
    }, {}))
    expect(value.ok).toBe(true)
    expect(store.getNode(task.id)).toMatchObject({
      startDate: '2026-12-20',
      endDate: '2026-12-25',
      tags: ['alpha', 'beta'],
      links: [{ type: 'url', ref: 'https://example.com', label: 'Example' }],
      lane: 'work',
      dep: 'node:1.1',
      landing: '1.1',
      estimate: '2h',
      category: 'A',
      inspiration: 'quote',
    })
    await update.execute({ id: task.id, tags: [], links: [] }, {})
    expect(store.getNode(task.id)).toMatchObject({ tags: [], links: [] })
  })

  it('creates a task with dates and full metadata', async () => {
    const { track } = seedTree()
    const create = tool(TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute({
      parent: track.id,
      title: 'Full task',
      startDate: '2026-12-20',
      endDate: '2026-12-24',
      progress: 20,
      tags: ['new'],
      links: [{ type: 'note', ref: 'note-1' }],
      lane: 'lane-a',
      dep: 'node:1.2',
      landing: '1.2',
      estimate: '90min',
      category: 'B',
      inspiration: 'source',
    }, {}))
    expect(value.message).toContain('Full task')
    const row = store.listRows().find(candidate => candidate.title === 'Full task')
    expect(row).toMatchObject({
      startDate: '2026-12-20',
      endDate: '2026-12-24',
      progress: 20,
      tags: ['new'],
      links: [{ type: 'note', ref: 'note-1' }],
      lane: 'lane-a',
      dep: 'node:1.2',
      landing: '1.2',
      estimate: '90min',
      category: 'B',
      inspiration: 'source',
    })
  })

  it('decomposes children with dates and full metadata', async () => {
    const { task } = seedTree()
    const decompose = tool(TOOL_NAMES.decompose)
    await decompose.execute({
      id: task.id,
      children: [{
        title: 'Child',
        doneWhen: 'Done',
        startDate: '2026-12-20',
        endDate: '2026-12-22',
        progress: 25,
        tags: ['child'],
        links: [{ type: 'file', ref: '/tmp/a.md', label: 'A' }],
        lane: 'lane-c',
        dep: 'node:1.3',
        landing: '1.3',
        estimate: '1h',
        category: 'C',
        inspiration: 'child idea',
      }],
    }, {})
    const child = /** @type {any} */ (store.getNode(task.id)?.children[0])
    expect(child).toMatchObject({
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      progress: 25,
      tags: ['child'],
      links: [{ type: 'file', ref: '/tmp/a.md', label: 'A' }],
      lane: 'lane-c',
      dep: 'node:1.3',
      landing: '1.3',
      estimate: '1h',
      category: 'C',
      inspiration: 'child idea',
    })
  })

  it('persists an unshaped idea as a child with metadata and no completion standard', async () => {
    const { task } = seedTree()
    const create = tool(TOOL_NAMES.createTask)
    await create.execute({
      parent: task.id,
      title: 'Idea',
      inspiration: '  spark  ',
      tags: ['idea'],
      links: [{ type: 'memory', ref: 'm-1' }],
      lane: 'lane-i',
      dep: 'node:1.4',
      landing: '1.4',
      estimate: '30min',
    }, {})
    const child = /** @type {any} */ (store.getNode(task.id)?.children[0])
    expect(child).toMatchObject({
      title: 'Idea',
      parentId: task.id,
      status: 'todo',
      doneWhen: '',
      inspiration: 'spark',
      tags: ['idea'],
      links: [{ type: 'memory', ref: 'm-1' }],
      lane: 'lane-i',
      dep: 'node:1.4',
      landing: '1.4',
      estimate: '30min',
    })
  })
})

describe('gantt_delete_task', () => {
  it('deletes the subtree, unlinks knowledge, and records the parent track', async () => {
    const { track, node, task } = seedTree()
    store.create({ title: 'Subtask', parentId: task.id })
    const entry = saveKnowledge(store, { title: 'Lesson', content: 'Keep', taskId: task.id }, undefined)
    const remove = tool(TOOL_NAMES.deleteTask)
    const value = /** @type {any} */ (await remove.execute({ id: node.id }, execWithTurn(4)))
    expect(value.message).toContain('已删除任务 1.1 Weekly report（含 2 个子任务，共 3 个任务）')
    expect(store.getNode(node.id)).toBeNull()
    expect(store.getNode(task.id)).toBeNull()
    expect(store.db.prepare('SELECT task_id AS taskId FROM knowledge_entries WHERE id = ?').get(entry.id))
      .toEqual({ taskId: null })
    const events = store.trajectory({ taskId: track.id })
    expect(events[0]).toMatchObject({ action: 'track', sessionId: 'session-a', turn: 4 })
    expect(events[0].detail).toContain('deleted 1.1 Weekly report')
  })

  it('requires an explicit id and reports an unknown task', async () => {
    seedTree()
    const remove = tool(TOOL_NAMES.deleteTask)
    await expectToolError(remove.execute({}, {}), 'id is required')
    await expectToolError(remove.execute({ id: 'missing' }, {}), 'task missing was not found', 404)
  })

  it('deletes a root task without a parent track event', async () => {
    const root = store.create({ title: 'Root' })
    const remove = tool(TOOL_NAMES.deleteTask)
    const value = /** @type {any} */ (await remove.execute({ id: root.id }, execWithTurn(1)))
    expect(value.message).toContain('共 1 个任务')
    expect(store.count()).toBe(0)
  })
})
