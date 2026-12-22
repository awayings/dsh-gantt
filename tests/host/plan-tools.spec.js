import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { PLAN_TOOL_NAMES, planToolDefinitions, registerPlanTools } from '../../src/host/plan-tools.js'
import { makeTempDir, removeTempDir } from '../helpers/gantt.js'
import { writeTrackerFixture } from '../tracker/fixtures.js'

/** @typedef {import('../../src/host/tools.js').GanttTool} GanttTool */

let store
let dir

beforeEach(() => {
  store = new GanttStore(':memory:')
  dir = makeTempDir('dsh-gantt-plan-tool-')
})

afterEach(() => {
  store?.close()
  store = undefined
  if (dir) removeTempDir(dir)
  dir = undefined
})

/** @param {string} name @returns {GanttTool} */
function tool(name) {
  const found = planToolDefinitions(store).find(candidate => candidate.name === name)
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

describe('gantt_plan', () => {
  it('defines one model-facing plan tool with output schema', () => {
    const tools = planToolDefinitions(store)
    expect(tools.map(entry => entry.name)).toEqual([PLAN_TOOL_NAMES.plan])
    const entry = /** @type {any} */ (tools[0])
    expect(entry.parameters.properties.action.enum).toEqual(['status', 'import'])
    expect(entry.parameters.properties.status.enum).toEqual(['todo', 'in_progress', 'done', 'skipped'])
    expect(entry.parameters.required).toEqual(['action'])
    expect(entry.output.schema.type).toBe('object')
  })

  it('sets a plan block status and notes', async () => {
    store.upsertPlanBlocks('2026-12-22', [{ title: 'Deep work', startTime: '09:00', endTime: '11:00', slot: 'morning' }])
    const block = store.dayPlan('2026-12-22').blocks[0]
    const plan = tool(PLAN_TOOL_NAMES.plan)
    const value = /** @type {any} */ (await plan.execute({ action: 'status', id: block.id, status: 'done', notes: 'shipped' }, {}))
    expect(value.message).toContain(`已将计划块 ${block.id}「Deep work」状态设为 done（备注：shipped）。`)
    expect(store.dayPlan('2026-12-22').blocks[0]).toMatchObject({ status: 'done', notes: 'shipped' })
    expect(plan.output.render({}, value)).toEqual([{ type: 'text', text: value.message }])
  })

  it('imports the tracker markdown into the plan', async () => {
    writeTrackerFixture(dir)
    const plan = tool(PLAN_TOOL_NAMES.plan)
    const value = /** @type {any} */ (await plan.execute({ action: 'import', dir, year: 2026 }, {}))
    expect(value.message).toContain(`已导入 tracker（${dir}）：3 条支线、7 个节点、4 天计划、10 个计划块。`)
    expect(store.dayPlan('2026-11-15').blocks).toHaveLength(2)
  })

  it('rejects bad actions, missing block ids, and invalid import arguments', async () => {
    const plan = tool(PLAN_TOOL_NAMES.plan)
    await expectToolError(plan.execute({}, {}), 'action must be one of status, import')
    await expectToolError(plan.execute({ action: 'status', status: 'done' }, {}), 'id is required for action=status')
    await expectToolError(plan.execute({ action: 'status', id: 'missing', status: 'done' }, {}), 'plan block missing was not found', 404)
    await expectToolError(plan.execute({ action: 'status', id: 'x', status: 'odd' }, {}), 'status must be one of todo, in_progress, done, skipped')
    await expectToolError(plan.execute({ action: 'import', dir: 'relative' }, {}), 'dir must be an absolute path')
    await expectToolError(plan.execute({ action: 'import', dir, year: 1900 }, {}), 'year must be an integer from 1970 to 9999')
    await expectToolError(plan.execute({ action: 'import', dir: `${dir}/missing` }, {}), `tracker directory ${dir}/missing was not found`)
  })
})

describe('registerPlanTools', () => {
  it('registers through the service receiver and disposes with the scope', () => {
    const service = {
      layers: /** @type {GanttTool[]} */ ([]),
      register(definition) {
        this.layers.push(definition)
        return () => {
          this.layers = this.layers.filter(candidate => candidate !== definition)
        }
      },
    }
    const disposers = []
    const ctx = {
      get: name => (name === 'tools' ? service : undefined),
      effect: (fn) => {
        disposers.push(fn())
      },
    }
    registerPlanTools(/** @type {any} */ (ctx), store)
    expect(service.layers.map(definition => definition.name)).toEqual([PLAN_TOOL_NAMES.plan])
    disposers[0]()
    expect(service.layers).toEqual([])
  })

  it('no-ops without a usable tools service', () => {
    expect(() => registerPlanTools({}, store)).not.toThrow()
    expect(() => registerPlanTools({ get: () => undefined }, store)).not.toThrow()
  })
})
