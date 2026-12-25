import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { TOOL_NAMES, registerTools, resolveTarget, resolveTaskId, toolDefinitions } from '../../src/host/tools.js'
import { addDays, todayIso } from '../../src/host/tree.js'
import { CANDIDATE_CONTEXT_CHARS, CANDIDATE_CONTEXT_TOTAL_CHARS } from '../../src/host/tool-views.js'
import { expectGanttError } from '../helpers/gantt.js'

/** Assert an async tool rejection carries a GanttError status. */
async function expectToolError(promise, message, status = 400) {
  const caught = await promise.then(() => null, error => error)
  expect(caught).toBeInstanceOf(Error)
  expect(caught.message).toBe(message)
  expect(caught.status).toBe(status)
}

/** @typedef {import('../../src/host/tools.js').GanttTool} GanttTool */

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** @param {GanttTool[]} tools @param {string} name @returns {GanttTool} */
function tool(tools, name) {
  const found = tools.find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`tool ${name} was not defined`)
  return found
}

/** Seed track → node → task and focus the task for one conversation. */
function focusTask() {
  const track = store.create({ title: 'Content platform', kind: 'track', ref: 'T1' })
  const node = store.create({ title: 'Weekly report', parentId: track.id })
  const task = store.create({ title: 'Collect data', parentId: node.id, doneWhen: 'Data table ready' })
  store.setFocus('session-a', task.id)
  return { track, node, task }
}

describe('gantt assistant tools', () => {
  it('defines the eight model-facing tools with output schemas', () => {
    const tools = toolDefinitions(store)
    expect(tools.map(entry => entry.name)).toEqual([
      TOOL_NAMES.context, TOOL_NAMES.search, TOOL_NAMES.suggestLanding, TOOL_NAMES.createTask,
      TOOL_NAMES.update, TOOL_NAMES.decompose, TOOL_NAMES.deleteTask, TOOL_NAMES.batch,
    ])
    for (const entry of tools) {
      expect(typeof entry.description).toBe('string')
      expect(entry.output.schema.type).toBe('object')
      expect(typeof entry.output.render).toBe('function')
    }
    const update = /** @type {any} */ (tool(tools, TOOL_NAMES.update))
    expect(update.parameters.required).toBeUndefined()
    expect(update.parameters.properties.id).toBeTruthy()
    expect(update.parameters.properties.description.type).toBe('string')
    for (const field of ['startDate', 'endDate', 'tags', 'links', 'lane', 'dep', 'landing', 'estimate', 'category', 'inspiration']) {
      expect(update.parameters.properties[field]).toBeTruthy()
    }
    expect(update.parameters.properties.tags.type).toBe('array')
    expect(update.parameters.properties.links.items.properties.type.enum).toEqual(['memory', 'file', 'url', 'task', 'note'])
    const context = /** @type {any} */ (tool(tools, TOOL_NAMES.context))
    expect(Object.keys(context.parameters.properties).sort()).toEqual(['date', 'days', 'full', 'id', 'limit', 'root', 'view'])
    expect(context.parameters.properties.for).toBeUndefined()
    expect(context.parameters.properties.view.enum).toEqual(['brief', 'day', 'export', 'health', 'timeline'])
    expect(context.description).toContain('下钻')
    expect(context.description).toContain('gantt_search')
    const decompose = /** @type {any} */ (tool(tools, TOOL_NAMES.decompose))
    expect(decompose.parameters.properties.children.items.properties.description.type).toBe('string')
    expect(decompose.parameters.properties.children.minItems).toBeUndefined()
    expect(decompose.parameters.properties.children.maxItems).toBeUndefined()
    const create = /** @type {any} */ (tool(tools, TOOL_NAMES.createTask))
    expect(create.parameters.properties.inspiration.type).toBe('string')
    expect(create.parameters.required).toEqual(['title'])
    const remove = /** @type {any} */ (tool(tools, TOOL_NAMES.deleteTask))
    expect(remove.parameters.required).toEqual(['id'])
  })

  it('resolves a task by internal id, ref, or point number', () => {
    const { task, track } = focusTask()
    expect(resolveTaskId(store, task.id)).toBe(task.id)
    expect(resolveTaskId(store, 'T1')).toBe(track.id)
    expect(resolveTaskId(store, ` ${task.number} `)).toBe(task.id)
    expectGanttError(() => resolveTaskId(store, ''), 'id is required', 400)
    expectGanttError(() => resolveTaskId(store, 5), 'id is required', 400)
    expectGanttError(() => resolveTaskId(store, 'missing'), 'task missing was not found', 404)
  })

  it('resolves the delegate target from the focused conversation', () => {
    const { task } = focusTask()
    expect(resolveTarget(store, {}, { agent: { session: { id: 'session-a' } } })).toBe(task.id)
    expectGanttError(
      () => resolveTarget(store, { id: 'missing' }, { agent: { session: { id: 'session-a' } } }),
      'task missing was not found',
      404,
    )
    expectGanttError(
      () => resolveTarget(store, {}, { agent: { session: { id: 'session-b' } } }),
      'id is required when this conversation has no focused task',
      400,
    )
    expectGanttError(
      () => resolveTarget(store, {}, {}),
      'id is required when this conversation has no focused task',
      400,
    )
  })

  it('renders the focused chain and detail for the calling conversation', async () => {
    const { task } = focusTask()
    const tools = toolDefinitions(store)
    const context = tool(tools, TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({}, { agent: { session: { id: 'session-a' } } }))
    expect(value.ok).toBe(true)
    expect(value.markdown).toContain('# 甘特图任务上下文')
    expect(value.markdown).toContain('## 聚焦任务链路')
    expect(value.markdown).toContain(task.title)
    expect(value.markdown).toContain('## 当前聚焦任务（拆解对象）')
    expect(context.output.render({}, value)).toEqual([{ type: 'text', text: value.markdown }])
  })

  it('falls back to the one-level overview when the conversation has no focus', async () => {
    const { track, task } = focusTask()
    store.create({ title: 'Loose task' })
    const context = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({}, { agent: { session: { id: 'session-b' } } }))
    expect(value.markdown).toContain('## 当前会话没有聚焦任务')
    expect(value.markdown).toContain('任务树概览（1 条支线 · 1 个顶层任务 · 第一层）')
    expect(value.markdown).toContain(track.title)
    expect(value.markdown).toContain('Loose task')
    // The second level stays out of the default view: drill in with id.
    expect(value.markdown).not.toContain('Weekly report')
    expect(value.markdown).not.toContain(task.title)
  })

  it('drills down one level under the parent named by id', async () => {
    const { track, node, task } = focusTask()
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const exec = { agent: { session: { id: 'session-a' } } }
    const byNumber = /** @type {any} */ (await context.execute({ id: track.number }, exec))
    expect(byNumber.markdown).toContain(`# ${track.number} ${track.title}（支线 · 待办）的下一层`)
    expect(byNumber.markdown).toContain(node.title)
    expect(byNumber.markdown).not.toContain(task.title)
    expect(byNumber.markdown).toContain('再查一层即可')
    const byRef = /** @type {any} */ (await context.execute({ id: 'T1' }, exec))
    expect(byRef.markdown).toBe(byNumber.markdown)
    const deeper = /** @type {any} */ (await context.execute({ id: node.number }, exec))
    expect(deeper.markdown).toContain(`# ${node.number} ${node.title}（任务 · 待办）的下一层`)
    expect(deeper.markdown).toContain(task.title)
  })

  it('rejects a drill-down parent that does not resolve', async () => {
    focusTask()
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const exec = { agent: { session: { id: 'session-a' } } }
    await expectToolError(context.execute({ id: 'missing' }, exec), 'task missing was not found', 404)
  })

  it('keeps the unchanged shortcut off drill-down reads', async () => {
    const { node } = focusTask()
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const exec = { agent: { session: { id: 'session-a' } } }
    await context.execute({}, exec)
    const shortcut = /** @type {any} */ (await context.execute({}, exec))
    expect(shortcut.markdown).toContain('与上次读取一致')
    const drill = /** @type {any} */ (await context.execute({ id: node.number }, exec))
    expect(drill.markdown).toContain('的下一层')
    expect(drill.markdown).not.toContain('与上次读取一致')
    const again = /** @type {any} */ (await context.execute({}, exec))
    expect(again.markdown).toContain('与上次读取一致')
    const blank = /** @type {any} */ (await context.execute({ id: '   ' }, exec))
    expect(blank.markdown).toContain('与上次读取一致')
  })

  it('tolerates a tool run without an agent session', async () => {
    const context = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.context)
    for (const exec of [undefined, {}, { agent: {} }, { agent: { session: {} } }]) {
      const value = /** @type {any} */ (await context.execute({}, exec))
      expect(value.markdown).toContain('## 当前会话没有聚焦任务')
    }
  })

  it('decomposes a task by point number and reports the created children', async () => {
    const { task } = focusTask()
    const decompose = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.decompose)
    const value = /** @type {any} */ (await decompose.execute({
      id: task.number,
      children: [
        { title: 'Pull rows', doneWhen: 'Rows exported' },
        { title: 'Check totals', doneWhen: 'Totals match' },
      ],
    }, {}))
    expect(value.ok).toBe(true)
    expect(value.message).toContain('创建 2 个子任务')
    expect(value.message).toContain('Pull rows')
    expect(decompose.output.render({}, value)).toEqual([{ type: 'text', text: value.message }])
    expect(store.getNode(task.id)?.children).toHaveLength(2)
  })

  it('decomposes with a plan date and reports a parent without a ref', async () => {
    const parent = store.create({ title: 'Parent' })
    const decompose = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.decompose)
    const value = /** @type {any} */ (await decompose.execute({
      id: parent.id,
      planDate: '2024-02-01',
      children: [{ title: 'Child', doneWhen: 'Done' }],
    }, {}))
    expect(value.message).toContain(`已在 ${parent.number} ${parent.title} 下创建 1 个子任务`)
    expect(store.getNode(parent.id)?.children[0].startDate).toBe('2024-02-01')
  })

  it('reports a missing parent through the store error', async () => {
    const decompose = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.decompose)
    await expectToolError(decompose.execute({ id: 'missing', children: [{ title: 'X', doneWhen: 'Y' }] }, {}), 'task missing was not found', 404)
  })

  it('renders a decompose result whose parent node is gone', async () => {
    const fake = /** @type {any} */ ({
      getRow: () => ({ id: 'x' }),
      tree: () => [],
      decompose: () => ({ parent: null, children: [{ ref: '', number: '1.1', title: 'Child', doneWhen: 'Done' }] }),
    })
    const decompose = toolDefinitions(fake).find(entry => entry.name === TOOL_NAMES.decompose)
    const value = /** @type {any} */ (await decompose.execute({ id: 'x', children: [{ title: 'Child', doneWhen: 'Done' }] }, {}))
    expect(value.message).toContain('已在 x  下创建 1 个子任务')
    expect(value.message).toContain('- 1.1 Child（完成标准：Done）')
  })

  it('updates status, progress, title, and completion standard', async () => {
    const { task } = focusTask()
    const update = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.update)
    const value = /** @type {any} */ (await update.execute({
      id: task.id,
      status: 'in_progress',
      progress: 40,
      title: 'Collect the data',
      doneWhen: 'Rows exported',
    }, {}))
    expect(value.message).toContain('Collect the data')
    expect(value.message).toContain('进行中')
    expect(value.message).toContain('40%')
    expect(update.output.render({}, value)).toEqual([{ type: 'text', text: value.message }])
    const stored = store.getNode(task.id)
    expect(stored?.status).toBe('in_progress')
    expect(stored?.progress).toBe(40)
    expect(stored?.doneWhen).toBe('Rows exported')
  })

  it('updates a description on its own and clears it with an empty string', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const value = /** @type {any} */ (await update.execute({ id: task.id, description: '## Steps\n\n- pull rows' }, {}))
    expect(value.message).toContain('已更新')
    expect(store.getNode(task.id)?.description).toBe('## Steps\n\n- pull rows')
    await update.execute({ id: task.id, description: '  padded  ' }, {})
    expect(store.getNode(task.id)?.description).toBe('padded')
    await update.execute({ id: task.id, description: '' }, {})
    expect(store.getNode(task.id)?.description).toBe('')
    await expectToolError(
      update.execute({ id: task.id, description: 'x'.repeat(4001) }, {}),
      'description must be at most 4000 characters',
      400,
    )
  })

  it('decomposes children with a description', async () => {
    const { task } = focusTask()
    const decompose = tool(toolDefinitions(store), TOOL_NAMES.decompose)
    await decompose.execute({
      id: task.number,
      children: [{ title: 'Child', doneWhen: 'Done', description: 'Child detail' }],
    }, {})
    expect(store.getNode(task.id)?.children[0].description).toBe('Child detail')
  })

  it('renders refs and an unknown status for a synthetic decompose/update result', async () => {
    const fake = /** @type {any} */ ({
      getRow: () => ({ id: 'x' }),
      tree: () => [],
      decompose: () => ({ parent: { ref: 'P1', number: '9', title: 'Parent' }, children: [{ ref: 'C1', number: '9.1', title: 'Child', doneWhen: 'Done' }] }),
      update: () => ({ ref: 'R1', number: '8', title: 'Task', status: 'odd', progress: 10 }),
    })
    const tools = toolDefinitions(fake)
    const decomposeValue = /** @type {any} */ (await tool(tools, TOOL_NAMES.decompose).execute({ id: 'x', children: [] }, {}))
    const oddChildren = /** @type {any} */ (await tool(tools, TOOL_NAMES.decompose).execute({ id: 'x', children: 'not-an-array' }, {}))
    expect(oddChildren.ok).toBe(true)
    expect(decomposeValue.message).toContain('已在 P1 Parent 下创建 1 个子任务')
    expect(decomposeValue.message).toContain('- C1 Child')
    const updateValue = /** @type {any} */ (await tool(tools, TOOL_NAMES.update).execute({ id: 'x', title: 'Task' }, {}))
    expect(updateValue.message).toContain('已更新 R1 Task：状态 odd')
  })

  it('updates a task addressed by ref and rejects an empty patch', async () => {
    const { track } = focusTask()
    const update = toolDefinitions(store).find(entry => entry.name === TOOL_NAMES.update)
    const refLeaf = store.create({ title: 'Ref leaf', ref: 'R1' })
    const value = /** @type {any} */ (await update.execute({ id: 'R1', status: 'done' }, {}))
    expect(value.message).toContain(refLeaf.title)
    expect(store.getNode(refLeaf.id)?.status).toBe('done')
    await expectToolError(update.execute({ id: track.id }, {}), 'summary is required', 400)
    await expectToolError(update.execute({ id: track.id, moveTo: '' }, {}), 'nothing to update', 400)
  })

  it('reports an update whose task disappeared', async () => {
    const fake = /** @type {any} */ ({ getRow: () => ({ id: 'x' }), tree: () => [], update: () => null })
    const update = toolDefinitions(fake).find(entry => entry.name === TOOL_NAMES.update)
    await expectToolError(update.execute({ id: 'x', title: 'New' }, {}), 'task x was not found', 404)
  })

  it('registers every tool and disposes them with the plugin', () => {
    /** @type {GanttTool[]} */
    const registered = []
    const dispose = vi.fn()
    const effect = vi.fn(fn => fn())
    const ctx = {
      get: name => (name === 'tools' ? { register: (definition) => { registered.push(definition); return dispose } } : undefined),
      effect,
    }
    registerTools(ctx, store)
    expect(registered).toHaveLength(8)
    const disposer = /** @type {() => void} */ (effect.mock.calls[0][0]())
    disposer()
    expect(dispose).toHaveBeenCalledTimes(8)
  })

  it('keeps the tools service as the receiver of register', () => {
    /** @type {GanttTool[]} */
    const registered = []
    const service = {
      seen: 0,
      /** @param {GanttTool} definition */
      register(definition) {
        this.seen += 1
        registered.push(definition)
        return () => {}
      },
    }
    registerTools({ get: name => (name === 'tools' ? service : undefined) }, store)
    expect(service.seen).toBe(8)
    expect(registered).toHaveLength(8)
  })

  it('registers without an effect seam and no-ops without a usable tools service', () => {
    /** @type {GanttTool[]} */
    const registered = []
    const tools = { register: (definition) => { registered.push(definition); return () => {} } }
    registerTools({ get: name => (name === 'tools' ? tools : undefined) }, store)
    expect(registered).toHaveLength(8)
    registerTools({}, store)
    registerTools({ get: () => undefined }, store)
    registerTools({ get: () => ({}) }, store)
    registerTools({ get: () => null }, store)
  })

  it('records the calling conversation and turn on update and completion', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const exec = { agent: { session: { id: 'session-a', snapshotEvents: () => [{ type: 'user/message', data: {} }, { type: 'turn/start', data: { turn: 4 } }] } } }
    const value = /** @type {any} */ (await update.execute({ id: task.id, status: 'done', summary: '  shipped  ' }, exec))
    expect(value.message).toContain('已自动记录会话与轮次索引。')
    const [event] = store.trajectory({ taskId: task.id })
    expect(event).toMatchObject({ action: 'complete', sessionId: 'session-a', turn: 4, detail: 'shipped' })
  })

  it('records a decompose and its children, and tolerates an unknown turn', async () => {
    const { task } = focusTask()
    const decompose = tool(toolDefinitions(store), TOOL_NAMES.decompose)
    const exec = { agent: { session: { id: 'session-b', snapshotEvents: () => [{ type: 'turn/start' }] } } }
    const value = /** @type {any} */ (await decompose.execute({ id: task.id, children: [{ title: 'Child', doneWhen: 'Done' }] }, exec))
    expect(value.message).toContain('已自动记录会话与轮次索引。')
    const [parentEvent] = store.trajectory({ taskId: task.id })
    expect(parentEvent).toMatchObject({ action: 'decompose', sessionId: 'session-b', turn: null })
    const childId = /** @type {string} */ (store.getNode(task.id)?.children[0].id)
    expect(store.trajectory({ taskId: childId })[0]).toMatchObject({ action: 'create', sessionId: 'session-b', turn: null })
  })

  it('records a null turn without session events and ignores a non-string summary', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    for (const exec of [
      { agent: { session: { id: 'session-c' } } },
      { agent: { session: { id: 'session-c', snapshotEvents: () => [] } } },
    ]) {
      await update.execute({ id: task.id, status: 'in_progress', progress: 10, summary: 5 }, exec)
    }
    const events = store.trajectory({ taskId: task.id })
    expect(events).toHaveLength(2)
    for (const event of events) {
      expect(event).toMatchObject({ action: 'update', sessionId: 'session-c', turn: null })
      expect(event.detail).toContain('状态 in_progress，进度 10%')
    }
  })

  it('renders the recent trajectory in gantt_context', async () => {
    const { task } = focusTask()
    store.recordEvent({ taskId: task.id, action: 'complete', sessionId: 'session-old', turn: 2, detail: 'shipped' })
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({}, { agent: { session: { id: 'session-a' } } }))
    expect(value.markdown).toContain('## 任务轨迹（会话与轮次）')
    expect(value.markdown).toContain('会话 old')
    expect(value.markdown).toContain('第 2 轮')
    expect(value.markdown).toContain('shipped')
  })

  it('renders resolved conversation titles in the trajectory', async () => {
    const { task } = focusTask()
    store.update(task.id, { status: 'done' }, { sessionId: 'session-old', turn: 2, summary: 'shipped' })
    const titles = { resolve: async ids => new Map(ids.map(id => [id, 'Polish the plan'])) }
    const context = tool(toolDefinitions(store, titles), TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({}, { agent: { session: { id: 'session-a' } } }))
    expect(value.markdown).toContain('会话 Polish the plan（old）')
  })

  it('renders an empty trajectory for a focused task without events', async () => {
    const { task } = focusTask()
    store.setFocus('session-empty', task.id)
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({}, { agent: { session: { id: 'session-empty' } } }))
    expect(value.markdown).toContain('（暂无会话记录）')
  })

  it('renders the operator as a registered agent name', async () => {
    const { task } = focusTask()
    store.setFocus('session-operator', task.id)
    const agent = store.registerAgent({ name: 'pve-oc', type: 'ai-agent' })
    store.update(task.id, { operatorId: agent.id })
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({}, { agent: { session: { id: 'session-operator' } } }))
    expect(value.markdown).toContain('- 操作人：pve-oc')
  })

  it('renders progress, links, and the bounded report in gantt_context', async () => {
    const { task } = focusTask()
    store.setFocus('session-detail', task.id)
    store.update(task.id, {
      progress: 40,
      links: [
        { type: 'file', ref: 'docs/notes.md', label: 'notes' },
        { type: 'url', ref: 'https://example.com' },
      ],
    })
    store.reportCompletion({
      taskId: task.id,
      agentId: store.registerAgent({ name: 'pve-oc', type: 'ai-agent' }).id,
      report: `${'d'.repeat(799)}e`,
      status: 'in_progress',
    })
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const value = /** @type {any} */ (await context.execute({ full: true }, { agent: { session: { id: 'session-detail' } } }))
    expect(value.markdown).toContain('- 进度：40%')
    expect(value.markdown).toContain('- 链接：\n  - file：docs/notes.md（notes）\n  - url：https://example.com')
    expect(value.markdown).toContain(`- 汇报结果：${'d'.repeat(799)}e`)
    expect(value.markdown).not.toContain('完整汇报见任务上下文')

    store.reportCompletion({
      taskId: task.id,
      agentId: store.registerAgent({ name: 'pve-oc', type: 'ai-agent' }).id,
      report: 'r'.repeat(801),
      status: 'in_progress',
    })
    const truncated = /** @type {any} */ (await context.execute({ full: true }, { agent: { session: { id: 'session-detail' } } }))
    expect(truncated.markdown).toContain(`- 汇报结果：${'r'.repeat(800)}…（完整汇报见任务上下文）`)
  })

  it('short-circuits an unchanged re-read and honors full', async () => {
    const { task } = focusTask()
    store.setFocus('session-unchanged', task.id)
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const exec = { agent: { session: { id: 'session-unchanged' } } }
    const first = /** @type {any} */ (await context.execute({}, exec))
    expect(first.markdown).toContain('## 当前聚焦任务（拆解对象）')
    const second = /** @type {any} */ (await context.execute({}, exec))
    expect(second.markdown).toContain('与上次读取一致')
    expect(second.markdown).not.toContain('## 当前聚焦任务（拆解对象）')
    const forced = /** @type {any} */ (await context.execute({ full: true }, exec))
    expect(forced.markdown).toContain('## 当前聚焦任务（拆解对象）')
  })

  it('re-reads in full once the tree changed', async () => {
    const { task } = focusTask()
    store.setFocus('session-changed', task.id)
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    const exec = { agent: { session: { id: 'session-changed' } } }
    await context.execute({}, exec)
    store.update(task.id, { progress: 40 }, { sessionId: 'someone', turn: 1, summary: 'bumped to forty' })
    const value = /** @type {any} */ (await context.execute({}, exec))
    expect(value.markdown).toContain('## 当前聚焦任务（拆解对象）')
    expect(value.markdown).toContain('进行中')
    expect(value.markdown).toContain('bumped to forty')
    const again = /** @type {any} */ (await context.execute({}, exec))
    expect(again.markdown).toContain('与上次读取一致')
  })

  it('keeps the dedup bounded across many conversations', async () => {
    store.create({ title: 'Loose task' })
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    for (let index = 0; index < 520; index += 1) {
      await context.execute({}, { agent: { session: { id: `session-flood-${index}` } } })
    }
    const exec = { agent: { session: { id: 'session-after-flood' } } }
    await context.execute({}, exec)
    const value = /** @type {any} */ (await context.execute({}, exec))
    expect(value.markdown).toContain('与上次读取一致')
  })
})

describe('round-closing tools', () => {
  const execWithTurn = (turn = 4) => /** @type {any} */ ({
    agent: { session: { id: 'session-a', snapshotEvents: () => [{ type: 'turn/start', data: { turn } }] } },
  })

  it('records a track event through a summary-only update against an explicit task', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const value = /** @type {any} */ (await update.execute({ id: task.number, summary: '  wrote the docs  ' }, execWithTurn(4)))
    expect(value).toEqual({ ok: true, message: '已记录本轮与 1.1.1 Collect data 的关联（第 4 轮）。' })
    expect(update.output.render({}, value)).toEqual([{ type: 'text', text: value.message }])
    expect(store.getNode(task.id)?.status).toBe('todo')
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({
      action: 'track',
      sessionId: 'session-a',
      turn: 4,
      detail: 'wrote the docs',
    })
  })

  it('defaults to the focused task and reports an unknown turn', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const exec = { agent: { session: { id: 'session-a', snapshotEvents: () => [{ type: 'turn/start' }] } } }
    const value = /** @type {any} */ (await update.execute({ summary: 'reviewed the plan' }, exec))
    expect(value.message).toContain('（轮次未知）')
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({ action: 'track', turn: null, detail: 'reviewed the plan' })
  })

  it('requires a non-blank summary', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    await expectToolError(update.execute({}, {}), 'summary is required', 400)
    await expectToolError(update.execute({ id: task.id }, {}), 'summary is required', 400)
    await expectToolError(update.execute({ id: task.id, summary: '   ' }, {}), 'summary is required', 400)
    await expectToolError(update.execute({ id: task.id, summary: 5 }, {}), 'summary is required', 400)
  })

  it('refuses an unresolvable no-focus round and lists the tracks as candidates', async () => {
    focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const error = await update.execute({ summary: 'nothing to attach' }, {}).then(() => null, caught => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('全树没有覆盖此工作的节点')
    expect(error.message).toContain('① T1 Content platform')
    expect(error.message).toContain('下一轮用 gantt_update_task 只传 summary 与候选 id')
    expect(error.message).toContain('gantt_create_task')
  })

  it('auto-records a no-focus round against the best-matching task', async () => {
    const { task, node } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const value = /** @type {any} */ (await update.execute(
      { summary: `完成 ${task.title}` },
      { agent: { session: { id: 'session-b', snapshotEvents: () => [{ type: 'turn/start', data: { turn: 2 } }] } } },
    ))
    expect(value.ok).toBe(true)
    expect(value.message).toContain('按内容最贴合')
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({ action: 'track', sessionId: 'session-b', turn: 2 })
    expect(store.trajectory({ taskId: node.id })).toEqual([])
  })

  it('reports an unknown task reference', async () => {
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    await expectToolError(update.execute({ id: 'missing', summary: 'x' }, {}), 'task missing was not found', 404)
  })

  it('requires an id for every task field and keeps id+summary as a normal update', async () => {
    const { task, track } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    await expectToolError(update.execute({ status: 'done' }, {}), 'id is required', 400)
    await expectToolError(update.execute({ moveTo: track.id }, {}), 'id is required', 400)
    const value = /** @type {any} */ (await update.execute(
      { id: task.id, status: 'done', summary: 'verified rows' },
      execWithTurn(5),
    ))
    expect(value.message).toContain('已完成')
    expect(store.getNode(task.id)?.status).toBe('done')
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({
      action: 'complete', sessionId: 'session-a', turn: 5, detail: 'verified rows',
    })
  })

  it('creates a sibling after the focused task with provenance', async () => {
    const { node, task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute({ title: 'Follow up', doneWhen: 'Proof ready' }, execWithTurn(6)))
    expect(value.message).toBe('已在 1.1.1 Collect data 同级末尾创建任务 1.1.2 Follow up。\n已自动记录会话与轮次索引。')
    expect(create.output.render({}, value)).toEqual([{ type: 'text', text: value.message }])
    expect(store.getNode(node.id)?.children.map(child => child.title)).toEqual(['Collect data', 'Follow up'])
    const child = store.getNode(node.id)?.children[1]
    expect(child?.doneWhen).toBe('Proof ready')
    expect(store.trajectory({ taskId: child?.id })[0]).toMatchObject({ action: 'create', sessionId: 'session-a', turn: 6, detail: '在 1.1.1 同级末尾创建' })
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({ action: 'track', sessionId: 'session-a', turn: 6, detail: 'sibling task 1.1.1 Follow up' })
  })

  it('creates a sibling after an explicit reference without a conversation', async () => {
    const root = store.create({ title: 'Track root', kind: 'track', ref: 'T2' })
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute({
      id: 'T2',
      title: 'New root',
      startDate: '2024-02-01',
      endDate: '2024-02-02',
      status: 'in_progress',
    }, {}))
    expect(value).toEqual({ ok: true, message: '已在 T2 Track root 同级末尾创建任务 2 New root。' })
    expect(store.getNode(root.id)?.number).toBe('1')
    expect(store.tree().map(node => node.title)).toEqual(['Track root', 'New root'])
    expect(store.trajectory({ taskId: root.id })).toEqual([])
  })

  it('reports a missing title and an unknown reference', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    await expectToolError(create.execute({ id: task.id }, {}), 'title is required', 400)
    await expectToolError(create.execute({ id: 'missing', title: 'X' }, {}), 'task missing was not found', 404)
  })

  it('creates under an explicit parent container', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute({ parent: task.id, title: 'Deep dive', doneWhen: 'Notes ready' }, {}))
    expect(value.ok).toBe(true)
    expect(value.message).toContain('已在 1.1.1 Collect data 下创建任务 1.1.1.1 Deep dive')
    expect(store.getNode(task.id)?.children[0]).toMatchObject({ title: 'Deep dive', parentId: task.id, doneWhen: 'Notes ready' })
  })

  it('auto-lands a no-focus create on the best branch and records the reason', async () => {
    focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const exec = { agent: { session: { id: 'session-b', snapshotEvents: () => [{ type: 'turn/start', data: { turn: 9 } }] } } }
    const value = /** @type {any} */ (await create.execute({ title: 'Weekly report data pass', doneWhen: '格式定稿' }, exec))
    expect(value.ok).toBe(true)
    expect(value.message).toContain('已按落地判定在 1.1 Weekly report 下创建任务')
    const child = store.tree()[0].children[0].children.find(node => node.title === 'Weekly report data pass')
    expect(child).toBeTruthy()
    expect(store.trajectory({ taskId: child?.id })[0]).toMatchObject({
      action: 'create',
      sessionId: 'session-b',
      turn: 9,
      detail: expect.stringContaining('落地判定'),
    })
    expect(store.trajectory({ taskId: store.tree()[0].children[0].id })[0]).toMatchObject({
      action: 'track',
      sessionId: 'session-b',
      turn: 9,
      detail: expect.stringContaining('auto-landing'),
    })
  })

  it('refuses a duplicate no-focus create and points at the covering task', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const error = await create.execute({ title: task.title }, {}).then(() => null, caught => caught)
    expect(error.message).toContain('树内已有 1.1.1 Collect data 覆盖此工作')
    expect(error.status).toBe(409)
  })

  it('refuses an ambiguous no-focus create with the candidate re-call shapes', async () => {
    focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const error = await create.execute({ title: 'report data collect' }, {}).then(() => null, caught => caught)
    expect(error.message).toContain('未写入')
    expect(error.message).toContain('gantt_create_task 传 parent=')
    expect(error.message).toContain('gantt_create_task 传 id=')
    expect(error.status).toBe(400)
  })
})

describe('unshaped ideas through gantt_create_task', () => {
  const execWithTurn = (turn = 4) => /** @type {any} */ ({
    agent: { session: { id: 'session-a', snapshotEvents: () => [{ type: 'turn/start', data: { turn } }] } },
  })

  it('persists an unshaped idea under an explicit parent with provenance and placeholder dates', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute(
      { parent: task.id, title: '灵感', inspiration: '  用户 11/23：现金流与利润不匹配  ', category: '财务雷点', summary: '记录灵感' },
      execWithTurn(3),
    ))
    expect(value.message).toBe('已在 1.1.1 Collect data 下创建任务 1.1.1.1 灵感。\n已自动记录会话与轮次索引。')
    expect(create.output.render({}, value)).toEqual([{ type: 'text', text: value.message }])
    const child = store.getNode(task.id)?.children[0]
    const today = todayIso()
    expect(child).toMatchObject({
      title: '灵感',
      parentId: task.id,
      status: 'todo',
      doneWhen: '',
      inspiration: '用户 11/23：现金流与利润不匹配',
      category: '财务雷点',
      startDate: today,
      endDate: addDays(today, 3),
    })
    expect(store.trajectory({ taskId: child?.id })[0]).toMatchObject({
      action: 'create', sessionId: 'session-a', turn: 3, detail: '记录灵感',
    })
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({
      action: 'track', sessionId: 'session-a', turn: 3, detail: 'auto-landing 1.1.1.1 灵感',
    })
  })

  it('creates an unshaped idea under a branch addressed by ref without a conversation', async () => {
    const { track } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute(
      { parent: 'T1', title: 'Idea', description: 'Detail', inspiration: 'Origin words' },
      {},
    ))
    expect(value).toEqual({ ok: true, message: '已在 T1 Content platform 下创建任务 1.2 Idea。' })
    const child = store.getNode(track.id)?.children[1]
    expect(child).toMatchObject({ title: 'Idea', parentId: track.id, description: 'Detail', inspiration: 'Origin words', doneWhen: '' })
    expect(store.trajectory({ taskId: track.id })).toEqual([])
    expect(store.trajectory({ taskId: child?.id })).toEqual([])
  })

  it('reports a missing title and an unknown parent', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    await expectToolError(create.execute({ parent: task.id, inspiration: 'W' }, {}), 'title is required', 400)
    await expectToolError(create.execute({ parent: 'missing', title: 'X', inspiration: 'W' }, {}), 'task missing was not found', 404)
  })

  it('auto-lands a no-focus unshaped create on the matching node', async () => {
    const { task, node } = focusTask()
    store.create({ title: 'Collect data again', parentId: node.id })
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const value = /** @type {any} */ (await create.execute(
      { title: 'Collect data table appendix', inspiration: '用户 11/23：数据表还要加一列' },
      {},
    ))
    expect(value.ok).toBe(true)
    expect(value.message).toContain('已按落地判定在')
    const child = store.getNode(task.id)?.children[0]
    expect(child).toMatchObject({ title: 'Collect data table appendix', parentId: task.id, inspiration: '用户 11/23：数据表还要加一列' })
  })
})

describe('waiting and blocked reasons through the assistant tools', () => {
  it('requires blockedReason when gantt_update_task blocks a task', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    await expectToolError(
      update.execute({ id: task.id, status: 'blocked' }, {}),
      'a blocked task needs a blockedReason: what is it stuck on?',
    )
    const value = /** @type {any} */ (await update.execute({ id: task.id, status: 'blocked', blockedReason: ' waiting on review ' }, {}))
    expect(value.message).toContain('阻塞')
    expect(store.getNode(task.id)?.blockedReason).toBe('waiting on review')
  })

  it('moves a task to waiting, which reads 等验证 and full progress', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const value = /** @type {any} */ (await update.execute({ id: task.id, status: 'waiting' }, {}))
    expect(value.message).toContain('等验证')
    expect(store.getNode(task.id)?.status).toBe('waiting')
    expect(store.getNode(task.id)?.progress).toBe(100)
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const created = /** @type {any} */ (await create.execute({ id: task.id, title: 'Await', status: 'waiting' }, {}))
    expect(created.ok).toBe(true)
    expect(store.listRows().find(row => row.title === 'Await').status).toBe('waiting')
  })

  it('accepts a blockedReason on a decomposed child', async () => {
    const { task } = focusTask()
    const decompose = tool(toolDefinitions(store), TOOL_NAMES.decompose)
    const value = /** @type {any} */ (await decompose.execute({
      id: task.id,
      children: [{ title: 'Stuck', doneWhen: 'unblocked', status: 'blocked', blockedReason: 'lawyer' }],
    }, {}))
    expect(value.ok).toBe(true)
    expect(store.listRows().find(row => row.title === 'Stuck').blockedReason).toBe('lawyer')
  })

  it('declares waiting and blockedReason in the write schemas', () => {
    const byName = new Map(toolDefinitions(store).map(entry => [entry.name, entry]))
    for (const name of [TOOL_NAMES.update, TOOL_NAMES.createTask]) {
      const schema = /** @type {any} */ (byName.get(name).parameters)
      expect(schema.properties.status.enum).toEqual(['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'])
      expect(schema.properties.blockedReason.type).toBe('string')
    }
    const decompose = /** @type {any} */ (byName.get(TOOL_NAMES.decompose).parameters)
    expect(decompose.properties.children.items.properties.status.enum).toContain('waiting')
    expect(decompose.properties.children.items.properties.blockedReason).toBeTruthy()
  })
})

describe('landing support through the assistant tools', () => {
  it('moves a task to another container with moveTo', async () => {
    const { task } = focusTask()
    store.create({ title: 'Another area', kind: 'track', ref: 'T9' })
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const exec = { agent: { session: { id: 'session-c', snapshotEvents: () => [{ type: 'turn/start', data: { turn: 3 } }] } } }
    const value = /** @type {any} */ (await update.execute({ id: task.id, moveTo: 'T9' }, exec))
    expect(value.ok).toBe(true)
    expect(value.message).toContain('已更新 1.1.1 → 2.1 Collect data')
    expect(value.message).toContain('已移动到 T9 下')
    const moved = store.tree().find(node => node.title === 'Another area')
    expect(moved?.children[0]).toMatchObject({ id: task.id, title: 'Collect data' })
    expect(store.trajectory({ taskId: task.id })[0]).toMatchObject({ action: 'update', sessionId: 'session-c', turn: 3 })
  })

  it('rejects a moveTo that would create a cycle', async () => {
    const { task } = focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    await expectToolError(
      update.execute({ id: task.id, moveTo: task.id }, {}),
      'a task cannot be its own parent',
    )
  })

  it('suggests a landing without writing', async () => {
    const { task } = focusTask()
    const suggest = tool(toolDefinitions(store), TOOL_NAMES.suggestLanding)
    const value = /** @type {any} */ (await suggest.execute({ title: `完成 ${task.title}` }, {}))
    expect(value.ok).toBe(true)
    expect(value.markdown).toContain('# 落点建议（完成 Collect data）')
    expect(value.markdown).toContain('近重复')
    expect(value.markdown).not.toContain('候选任务上下文')
    expect(suggest.output.render({}, value)).toEqual([{ type: 'text', text: value.markdown }])
    expect(store.count()).toBe(3)
    await expectToolError(suggest.execute({}, {}), 'title is required', 400)
  })

  it('suggests ambiguous candidates in the advice block', async () => {
    focusTask()
    const suggest = tool(toolDefinitions(store), TOOL_NAMES.suggestLanding)
    const value = /** @type {any} */ (await suggest.execute({ title: 'collect report' }, {}))
    expect(value.ok).toBe(true)
    expect(value.markdown).toContain('无法唯一判定')
    expect(value.markdown).toContain('- ① ')
    expect(value.markdown).toContain('## 候选任务上下文')
    expect(value.markdown).toContain('### ① 1.1 Weekly report')
    expect(value.markdown).toContain('- 祖先链路：T1 Content platform')
    expect(value.markdown).toContain('- 直接子任务：1 个（1.1.1 Collect data）')
  })

  it('includes compact candidate fields and recent trajectory without writing', async () => {
    const { node, task } = focusTask()
    store.update(node.id, { description: 'Weekly report summary.', doneWhen: 'Weekly file ready' })
    store.update(task.id, { status: 'in_progress', progress: 40 })
    store.recordTrack({ taskId: node.id, sessionId: 'session-a', turn: 2, detail: 'reviewed weekly rows' })
    const before = store.listRows().length
    const suggest = tool(toolDefinitions(store), TOOL_NAMES.suggestLanding)
    const value = /** @type {any} */ (await suggest.execute({ title: 'collect report' }, {}))
    expect(value.markdown).toContain('## 候选任务上下文')
    expect(value.markdown).toContain('### ② 1.1 Weekly report')
    expect(value.markdown).toContain('- 祖先链路：T1 Content platform')
    expect(value.markdown).toContain('- 状态：进行中 · 进度 40% · 起止 ')
    expect(value.markdown).toContain('- 完成标准：Weekly file ready')
    expect(value.markdown).toContain('- 描述：Weekly report summary.')
    expect(value.markdown).toContain('- 直接子任务：1 个（1.1.1 Collect data）')
    expect(value.markdown).toContain('- 最近轨迹：')
    expect(value.markdown).toContain('reviewed weekly rows')
    expect(store.listRows()).toHaveLength(before)
    expect(store.trajectory({ taskId: node.id })).toHaveLength(1)
  })

  it('bounds candidate contexts and names the full-detail lookup when truncated', async () => {
    for (const index of [1, 2, 3]) {
      store.create({ title: `Track ${index}`, kind: 'track', ref: `T${index}`, doneWhen: 'x'.repeat(1600) })
    }
    const suggest = tool(toolDefinitions(store), TOOL_NAMES.suggestLanding)
    const value = /** @type {any} */ (await suggest.execute({ title: '完全无关的量子诗歌' }, {}))
    const start = value.markdown.indexOf('## 候选任务上下文')
    expect(start).toBeGreaterThan(-1)
    const section = value.markdown.slice(start)
    expect([...section].length).toBeLessThanOrEqual(CANDIDATE_CONTEXT_TOTAL_CHARS)
    const blocks = section.split(/\n(?=### )/)
    expect(blocks).toHaveLength(4)
    for (const block of blocks.slice(1)) {
      expect([...block].length).toBeLessThanOrEqual(CANDIDATE_CONTEXT_CHARS)
      expect(block).toContain('已截断')
      expect(block).toMatch(/用 gantt_context 传 id=T\d 查看完整详情/)
    }
    expect([CANDIDATE_CONTEXT_CHARS, CANDIDATE_CONTEXT_TOTAL_CHARS]).toEqual([800, 2400])
  })

  it('appends the first-level overview to the advice when the caller has no focus', async () => {
    focusTask()
    const suggest = tool(toolDefinitions(store), TOOL_NAMES.suggestLanding)
    const noFocus = { agent: { session: { id: 'session-b' } } }
    const advice = /** @type {any} */ (await suggest.execute({ title: 'collect report' }, noFocus))
    expect(advice.markdown).toContain('# 落点建议（collect report）')
    expect(advice.markdown).toContain('无法唯一判定')
    expect(advice.markdown).toContain('## 候选任务上下文')
    expect(advice.markdown).toContain('任务树概览（1 条支线 · 第一层）')
    expect(advice.markdown).toContain('Content platform')
    const focused = /** @type {any} */ (await suggest.execute(
      { title: 'collect report' },
      { agent: { session: { id: 'session-a' } } },
    ))
    expect(focused.markdown).toContain('# 落点建议（collect report）')
    expect(focused.markdown).toContain('## 候选任务上下文')
    expect(focused.markdown).not.toContain('任务树概览')
    const manual = /** @type {any} */ (await suggest.execute({ title: 'collect report' }, {}))
    expect(manual.markdown).not.toContain('任务树概览')
  })

  it('marks a suggested-but-unconfirmed landing and weak tracks in the advice', async () => {
    const { task, node } = focusTask()
    store.update(task.id, { status: 'done' })
    const suggest = tool(toolDefinitions(store), TOOL_NAMES.suggestLanding)
    // A lone best hit without a same-branch rival: the advice says child but
    // flags it as a suggestion, not an auto-write.
    const lone = /** @type {any} */ (await suggest.execute({ title: 'Collect data table appendix' }, {}))
    expect(lone.markdown).toContain('（建议，需确认）')
    expect(lone.markdown).toContain('- 备选 ')
    // With a same-branch rival agreeing, the finished best node lands as a
    // confirmed sibling under its parent.
    store.create({ title: 'Collect data again', parentId: node.id })
    const advised = /** @type {any} */ (await suggest.execute({ title: `完成 ${task.title}` }, {}))
    expect(advised.markdown).toContain('近重复')
    expect(advised.markdown).not.toContain('候选任务上下文')
    const finished = /** @type {any} */ (await suggest.execute({ title: `评审 ${task.title} 的回滚与复盘` }, {}))
    expect(finished.markdown).toContain('下与 1.1.1 并列')
    expect(finished.markdown).not.toContain('建议，需确认')
    expect(finished.markdown).not.toContain('候选任务上下文')
    // Nothing covers the work: the advice names the weak state.
    const orphan = /** @type {any} */ (await suggest.execute({ title: '完全无关的量子诗歌' }, {}))
    expect(orphan.markdown).toContain('无强归属')
  })

  it('refuses orphan no-focus creates with the track candidates', async () => {
    focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const created = await create.execute({ title: '完全无关的量子诗歌' }, {}).then(() => null, caught => caught)
    expect(created.message).toContain('可挂支线候选')
    expect(created.message).toContain('T1 Content platform')
    expect(created.message).toContain('或请用户在工作台定位后告知点号')
    const idea = await create.execute({ title: '完全无关的量子诗歌', inspiration: 'W' }, {}).then(() => null, caught => caught)
    expect(idea.message).toContain('可挂支线候选')
    expect(idea.message).toContain('gantt_create_task')
  })

  it('creates under an explicit parent with provenance and auto-lands without a conversation', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const withSession = /** @type {any} */ (await create.execute(
      { parent: task.id, title: 'Deep dive', doneWhen: 'Notes ready' },
      { agent: { session: { id: 'session-b', snapshotEvents: () => [{ type: 'turn/start', data: { turn: 4 } }] } } },
    ))
    expect(withSession.message).toContain('已自动记录会话与轮次索引')
    const withoutSession = /** @type {any} */ (await create.execute({ title: 'Weekly report data pass' }, {}))
    expect(withoutSession.ok).toBe(true)
    expect(withoutSession.message).not.toContain('已自动记录会话与轮次索引')
  })

  it('refuses a no-focus round that lands ambiguously', async () => {
    focusTask()
    const update = tool(toolDefinitions(store), TOOL_NAMES.update)
    const error = await update.execute({ summary: 'collect report 评审' }, {}).then(() => null, caught => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('本轮落点无法唯一判定，未写入')
    expect(error.message).toContain('gantt_create_task 传 parent=')
    expect(error.message).toContain('gantt_update_task 只传 summary 与候选 id')
  })

  it('refuses no-focus writes on an empty tree with the re-call hint', async () => {
    const tools = toolDefinitions(store)
    const update = /** @type {any} */ (tool(tools, TOOL_NAMES.update))
    const create = /** @type {any} */ (tool(tools, TOOL_NAMES.createTask))
    await expectToolError(
      update.execute({ summary: 'nothing' }, {}),
      '任务树为空，无法判定落点；请先建支线，或带 id 重调 gantt_update_task（只传 summary 与 id），新工作用 gantt_create_task 落账。',
      400,
    )
    await expectToolError(create.execute({ title: 'X' }, {}), '任务树为空，无法判定落点；请先建支线，或带 parent/id 重调。', 400)
    await expectToolError(create.execute({ title: 'X', inspiration: 'W' }, {}), '任务树为空，无法判定落点；请先建支线，或带 parent/id 重调。', 400)
    const suggest = /** @type {any} */ (tool(tools, TOOL_NAMES.suggestLanding))
    const advice = await suggest.execute({ title: 'X' }, {})
    expect(/** @type {any} */ (advice).markdown).toContain('任务树为空，无法判定落点')
  })

  it('refuses a duplicate no-focus unshaped create and an unagreed one', async () => {
    const { task } = focusTask()
    const create = tool(toolDefinitions(store), TOOL_NAMES.createTask)
    const duplicate = await create.execute({ title: task.title, inspiration: 'W' }, {}).then(() => null, caught => caught)
    expect(duplicate.message).toContain('覆盖此工作')
    expect(duplicate.status).toBe(409)
    const unsettled = await create.execute({ title: 'collect report', inspiration: 'W' }, {}).then(() => null, caught => caught)
    expect(unsettled).toBeInstanceOf(Error)
    expect(unsettled.message).toContain('未写入')
  })
})
