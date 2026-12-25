import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { TOOL_NAMES, toolDefinitions } from '../../src/host/tools.js'
import { runBatch } from '../../src/host/tool-batch.js'

/** @typedef {import('../../src/host/tools.js').GanttTool} GanttTool */

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** @param {string} name */
function tool(name) {
  const found = toolDefinitions(store).find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`tool ${name} was not defined`)
  return /** @type {any} */ (found)
}

/** A session with a turn so writes record provenance. */
function agentExec() {
  return {
    agent: {
      session: {
        id: 'session-batch',
        snapshotEvents: () => [{ type: 'turn/start', data: { turn: 3 } }],
      },
    },
  }
}

/** @param {Promise<unknown>} promise */
async function failure(promise) {
  try {
    await promise
  } catch (error) {
    return /** @type {any} */ (error)
  }
  throw new Error('expected the tool call to fail')
}

describe('gantt_batch', () => {
  it('exposes the three task-tree write operations', () => {
    const batch = /** @type {any} */ (tool(TOOL_NAMES.batch))
    const items = batch.parameters.properties.operations.items
    expect(items.properties.op.enum).toEqual(['update', 'create', 'decompose'])
    expect(items.required).toEqual(['op'])
    expect(batch.output.schema.required).toEqual(['ok', 'message'])
  })

  it('runs all supported writes in order and returns one message', async () => {
    const parent = store.create({ title: 'Parent' })
    const existing = store.create({ title: 'Existing', parentId: parent.id })
    const batch = /** @type {any} */ (tool(TOOL_NAMES.batch))
    const value = await batch.execute({
      operations: [
        { op: 'update', id: existing.id, status: 'done', progress: 100, summary: 'child done' },
        { op: 'create', parent: parent.id, title: 'Batch create', doneWhen: 'created', summary: 'create note' },
        { op: 'create', parent: parent.id, title: 'Batch idea', inspiration: 'boss words', summary: 'idea note' },
        { op: 'decompose', id: parent.id, children: [{ title: 'Batch split', doneWhen: 'split done' }], summary: 'split note' },
        { op: 'update', id: parent.id, summary: 'track note' },
      ],
    }, agentExec())

    expect(value.ok).toBe(true)
    expect(value.message).toContain('已批量执行 5 条任务树写入')
    for (const op of ['update', 'create', 'decompose']) {
      expect(value.message).toContain(`[${op}]`)
    }
    const children = store.getNode(parent.id)?.children ?? []
    expect(children.map(node => node.title)).toEqual(expect.arrayContaining([
      'Existing', 'Batch create', 'Batch idea', 'Batch split',
    ]))
    expect(store.getNode(existing.id)).toMatchObject({ status: 'done', progress: 100 })

    const created = children.find(node => node.title === 'Batch create')
    const idea = children.find(node => node.title === 'Batch idea')
    expect(store.trajectory({ taskId: /** @type {any} */ (created).id })[0]).toMatchObject({
      action: 'create', sessionId: 'session-batch', turn: 3, detail: 'create note',
    })
    expect(store.trajectory({ taskId: /** @type {any} */ (idea).id })[0]).toMatchObject({
      action: 'create', detail: 'idea note',
    })
    expect(idea).toMatchObject({ inspiration: 'boss words', doneWhen: '' })
    const parentEvents = store.trajectory({ taskId: parent.id })
    expect(parentEvents.some(event => event.action === 'decompose' && event.detail === 'split note')).toBe(true)
    expect(parentEvents.some(event => event.action === 'track' && event.detail === 'track note')).toBe(true)
  })

  it('records a create summary in the same write', async () => {
    const parent = store.create({ title: 'Parent' })
    const create = /** @type {any} */ (tool(TOOL_NAMES.createTask))
    const value = await create.execute({ parent: parent.id, title: 'With note', summary: 'why it exists' }, agentExec())
    expect(value.message).toContain('With note')
    const created = store.getNode(parent.id)?.children.find(node => node.title === 'With note')
    expect(created).toBeTruthy()
    expect(store.trajectory({ taskId: /** @type {any} */ (created).id })[0]).toMatchObject({
      action: 'create', detail: 'why it exists',
    })
  })

  it('rolls back earlier operations and telemetry when a later one fails', async () => {
    const parent = store.create({ title: 'Parent' })
    const child = store.create({ title: 'Original', parentId: parent.id })
    const batch = /** @type {any} */ (tool(TOOL_NAMES.batch))
    const error = await failure(batch.execute({
      operations: [
        { op: 'update', id: child.id, title: 'Changed', summary: 'should roll back' },
        { op: 'update', id: 'missing-task', status: 'done' },
      ],
    }, agentExec()))
    expect(error.message).toContain('operations[1] (update) failed')
    expect(error.message).toContain('whole batch was rolled back')
    expect(error.status).toBe(404)
    expect(store.getNode(child.id)?.title).toBe('Original')
    expect(store.trajectory({ taskId: child.id })).toHaveLength(0)
  })

  it('rejects empty, malformed, and oversized operation lists before writing', async () => {
    const batch = /** @type {any} */ (tool(TOOL_NAMES.batch))
    const empty = await failure(batch.execute({ operations: [] }, agentExec()))
    expect(empty.message).toBe('operations must be a non-empty array')
    const notArray = await failure(batch.execute({ operations: {} }, agentExec()))
    expect(notArray.message).toBe('operations must be a non-empty array')
    const nonObject = await failure(batch.execute({ operations: [null] }, agentExec()))
    expect(nonObject.message).toContain('operations[0] must be an object')
    const numberOperation = await failure(batch.execute({ operations: [42] }, agentExec()))
    expect(numberOperation.message).toContain('operations[0] must be an object')
    const arrayOperation = await failure(batch.execute({ operations: [[]] }, agentExec()))
    expect(arrayOperation.message).toContain('operations[0] must be an object')
    const nonStringOp = await failure(batch.execute({ operations: [{ op: 5 }] }, agentExec()))
    expect(nonStringOp.message).toContain('operations[0].op must be one of')
    const invalid = await failure(batch.execute({ operations: [{ op: 'delete', id: 'x' }] }, agentExec()))
    expect(invalid.message).toContain('operations[0].op must be one of update, create, decompose')
    const retiredTrack = await failure(batch.execute({ operations: [{ op: 'track', summary: 'x' }] }, agentExec()))
    expect(retiredTrack.message).toContain('operations[0].op must be one of update, create, decompose')
    const retiredCapture = await failure(batch.execute({ operations: [{ op: 'capture', title: 'x', inspiration: 'y' }] }, agentExec()))
    expect(retiredCapture.message).toContain('operations[0].op must be one of update, create, decompose')
    const oversized = await failure(batch.execute({
      operations: Array.from({ length: 21 }, () => ({ op: 'update', summary: 'x' })),
    }, agentExec()))
    expect(oversized.message).toBe('a batch may contain at most 20 operations')
  })

  it('wraps unexpected handler failures as a 400', async () => {
    const fakeStore = /** @type {any} */ ({ transaction: fn => fn() })
    const handlers = {
      create: () => ({ ok: true, message: '' }),
      decompose: () => ({ ok: true, message: '' }),
    }
    const stringFailure = await failure((async () => runBatch(fakeStore, { operations: [{ op: 'update' }] }, {}, {
      ...handlers,
      update: () => { throw 'boom' },
    }))())
    expect(stringFailure.status).toBe(400)
    expect(stringFailure.message).toContain('whole batch was rolled back: boom')
    const errorFailure = await failure((async () => runBatch(fakeStore, { operations: [{ op: 'update' }] }, {}, {
      ...handlers,
      update: () => { throw new Error('plain') },
    }))())
    expect(errorFailure.status).toBe(400)
    expect(errorFailure.message).toContain('whole batch was rolled back: plain')
  })
})
