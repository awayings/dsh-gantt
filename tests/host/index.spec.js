import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { apply } from '../../src/host/index.js'
import { DISPATCH_TOOL_NAMES } from '../../src/host/dispatch.js'
import { KNOWLEDGE_TOOL_NAMES } from '../../src/host/knowledge.js'
import { PLAN_TOOL_NAMES } from '../../src/host/plan-tools.js'
import { TOOL_NAMES } from '../../src/host/tools.js'
import { ROUTES, createContext, invoke } from '../helpers/host.js'

const saved = process.env.DSH_GANTT_DB

afterEach(() => {
  if (saved === undefined) delete process.env.DSH_GANTT_DB
  else process.env.DSH_GANTT_DB = saved
})

/** Boot the plugin with an in-memory store and the supplied services. */
function boot(services) {
  process.env.DSH_GANTT_DB = ':memory:'
  const { ctx, routes, disposers } = createContext(services)
  apply(ctx)
  return { routes, disposers }
}

/** Fake tools service recording the definitions registered on it. */
function fakeTools() {
  const definitions = []
  return {
    definitions,
    register(definition) {
      definitions.push(definition)
      return () => {}
    },
  }
}

describe('plugin entry', () => {
  it('records the running build and the daily snapshot at boot', async () => {
    const { routes, disposers } = boot({})
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    const result = await invoke(routes, ROUTES.timeline)
    // The boot stamped the manifest version and refreshed today's snapshot.
    expect(result.payload.changes.some(
      change => change.kind === 'version' && change.ref === manifest.version,
    )).toBe(true)
    expect(result.payload.series.metrics.treeTotal.at(-1)).toBe(0)
    expect(result.payload.series.metrics.doneWhenCoverage.at(-1)).toBe(null)
    for (const dispose of disposers) dispose()
  })

  it('registers the task, knowledge, and delegation tools for every conversation', () => {
    const tools = fakeTools()
    const { disposers } = boot({ tools })
    expect(tools.definitions.map(definition => definition.name)).toEqual([
      TOOL_NAMES.context,
      TOOL_NAMES.search,
      TOOL_NAMES.decompose,
      TOOL_NAMES.update,
      TOOL_NAMES.batch,
      TOOL_NAMES.track,
      TOOL_NAMES.createTask,
      TOOL_NAMES.capture,
      TOOL_NAMES.suggestLanding,
      TOOL_NAMES.deleteTask,
      KNOWLEDGE_TOOL_NAMES.save,
      KNOWLEDGE_TOOL_NAMES.suggest,
      KNOWLEDGE_TOOL_NAMES.query,
      KNOWLEDGE_TOOL_NAMES.delete,
      PLAN_TOOL_NAMES.plan,
      DISPATCH_TOOL_NAMES.agents,
      DISPATCH_TOOL_NAMES.delegate,
    ])
    for (const dispose of disposers) dispose()
  })

  it('resolves trajectory titles through the host service getter', async () => {
    const tools = fakeTools()
    const query = {
      async readTitleSnapshots(ids) {
        return ids.map(id => ({ sessionId: id, status: 'fulfilled', value: { title: { title: `Title ${id}` } } }))
      },
    }
    const { routes, disposers } = boot({ tools, sessionQuery: query })

    const update = tools.definitions.find(definition => definition.name === 'gantt_update_task')
    const created = await invoke(routes, ROUTES.tasks, { title: 'Trajectory task' })
    await update.execute(
      { id: created.payload.task.id, status: 'done' },
      { agent: { session: { id: 'session-a' } } },
    )
    const trajectory = await invoke(routes, `${ROUTES.trajectory}?taskId=${created.payload.task.id}`)
    expect(trajectory.payload.events[0]).toMatchObject({ sessionId: 'session-a', sessionTitle: 'Title session-a' })
    for (const dispose of disposers) dispose()
  })

  it('keeps working when the context has no service getter', async () => {
    process.env.DSH_GANTT_DB = ':memory:'
    const routes = new Map()
    const effects = []
    const definitions = []
    const tools = {
      register(definition) {
        definitions.push(definition)
        return () => {}
      },
    }
    const base = {
      effect(fn) {
        const dispose = fn()
        effects.push(dispose)
        return dispose
      },
      connection: { fetch: { register(definition) { routes.set(definition.path, definition) } } },
    }
    const ctx = {
      ...base,
      inject(names, callback) {
        const systemPrompt = { section: () => () => {}, context: () => () => {} }
        const get = name => (name === 'tools' ? tools : name === 'systemPrompt' ? systemPrompt : undefined)
        const result = callback({ ...base, tools, systemPrompt, get })
        return typeof result === 'function' ? result : () => {}
      },
    }
    apply(ctx)

    const update = definitions.find(definition => definition.name === 'gantt_update_task')
    const created = await invoke(routes, ROUTES.tasks, { title: 'No getter' })
    await update.execute(
      { id: created.payload.task.id, status: 'done' },
      { agent: { session: { id: 'session-a' } } },
    )
    const trajectory = await invoke(routes, `${ROUTES.trajectory}?taskId=${created.payload.task.id}`)
    expect(trajectory.payload.events[0]).toMatchObject({ sessionId: 'session-a', sessionTitle: '' })
    // The scheduler started by apply owns a timer; dispose it through the effect.
    for (const dispose of effects) dispose()
  })
})
