// The gantt plugin's host entry: one SQLite store, its task-day 08:00 daily
// recompute, the thirty-three authenticated `/api/gantt/*` JSON endpoints, the
// assistant tools a DSH conversation uses to read, track, and decompose tasks,
// and the background context that puts the focused task chain into each
// conversation.

import { GanttStore, resolveDatabasePath } from './store.js'
import { createModelUsageScanner } from './model-usage.js'
import { installPrompt } from './prompt.js'
import { registerRoutes } from './routes/index.js'
import { createSessionTitles } from './session-titles.js'
import { registerTools } from './tools.js'
import { registerKnowledgeTools } from './knowledge.js'
import { registerPlanTools } from './plan-tools.js'
import { registerDispatchTools } from './dispatch.js'
import { startNotifyDrainer } from './notify.js'

/** @typedef {import('./routes/http.js').GanttContext} GanttContext */
/** @typedef {import('./routes/http.js').GanttEndpoint} GanttEndpoint */
/** @typedef {import('./routes/http.js').GanttRoute} GanttRoute */
/** @typedef {import('./store.js').PlanStatus} PlanStatus */
/** @typedef {import('./store.js').SplitChild} SplitChild */
/** @typedef {import('./store.js').TaskInput} TaskInput */
/** @typedef {import('./store.js').TaskPatch} TaskPatch */
/** @typedef {import('./store.js').TaskStatus} TaskStatus */

export const name = 'gantt'
export const inject = ['connection']

/**
 * Register the store, the scheduler effect, the route table, and the assistant
 * tools (which no-op when the host runs without a tools service).
 * @param {GanttContext} ctx
 * @returns {void}
 */
export function apply(ctx) {
  const databasePath = resolveDatabasePath()
  const store = new GanttStore(databasePath)
  ctx.effect(() => () => store.close(), 'gantt: close SQLite database')
  ctx.effect(() => store.startScheduler(), 'gantt: recompute the daily brief at 08:00')
  // The boot records what just went live — the package version and the
  // checkout commits it carries — plus today's tree-quality snapshot for the
  // metric timeline. Both are best-effort telemetry: unreadable package or git
  // metadata records nothing and never blocks the boot.
  store.recordBuildProvenance()
  store.recordTreeSnapshot()
  // Fold tracked-model prompt-cache usage from the durable session logs in the
  // background; in-memory databases (unit harnesses) never touch host logs.
  const modelUsage = createModelUsageScanner(databasePath === ':memory:' ? { sessionsRoot: null } : {})
  ctx.effect(() => modelUsage.start(), 'gantt: scan session model usage')
  const titles = createSessionTitles(name => (typeof ctx.get === 'function' ? ctx.get(name) : undefined))
  registerRoutes(ctx, store, titles, modelUsage)
  // The prompt and tools services may mount after this plugin, so wait for them
  // explicitly. Unit harnesses and headless profiles have no inject seam; they
  // register against whatever the context already exposes.
  if (typeof ctx.inject === 'function') {
    /** @param {GanttContext} promptCtx */
    const onPrompt = promptCtx => installPrompt(promptCtx, store)
    ctx.inject(['systemPrompt'], onPrompt)
    /** @param {GanttContext} toolsCtx */
    const onTools = (toolsCtx) => {
      registerTools(toolsCtx, store, titles, modelUsage)
      registerKnowledgeTools(toolsCtx, store)
      registerPlanTools(toolsCtx, store)
      registerDispatchTools(toolsCtx, store)
    }
    ctx.inject(['tools'], onTools)
    // The dispatch-notice drain rides the live-agent registry: it steers one
    // lightweight message into the conversation that delegated a task when the
    // remote worker writes a status back through the MCP surface. A host
    // without the agents service (headless, unit harnesses) simply drains
    // nothing; the notices stay armed in SQLite.
    /** @param {GanttContext} agentsCtx */
    const onAgents = (agentsCtx) => {
      // A Cordis context always carries the getter; the cast only silences the
      // typedef's optional marker for the call below.
      const get = /** @type {(name: string) => unknown} */ (agentsCtx.get)
      const agents = /** @type {import('./notify.js').AgentsFace | undefined} */ (get('agents'))
      if (typeof agents?.get !== 'function') return
      ctx.effect(() => startNotifyDrainer(store, agents), 'gantt: steer dispatch notices into their conversations')
    }
    ctx.inject(['agents'], onAgents)
  } else {
    registerTools(ctx, store, titles, modelUsage)
    registerKnowledgeTools(ctx, store)
    registerPlanTools(ctx, store)
    registerDispatchTools(ctx, store)
  }
}
