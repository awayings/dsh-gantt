// The plan tool: the write half of the day-plan surface. It sets one plan
// block's status/notes and imports the tracker markdown into the plan and the
// imported task snapshot. Reads (brief/day/export) live on gantt_context views.

import path from 'node:path'
import { GanttError } from './errors.js'
import { PLAN_STATUSES } from './store/plan.js'
import { importTaskTracker, resolveTrackerDir } from './tracker.js'

/** @typedef {import('./store.js').GanttStore} GanttStore */
/** @typedef {import('./tools.js').GanttTool} GanttTool */

/** Model-facing tool names. */
export const PLAN_TOOL_NAMES = {
  plan: 'gantt_plan',
}

/**
 * Build the plan tool definition. Kept pure so host tests can call it without
 * a live tools service.
 * @param {GanttStore} store
 * @returns {GanttTool[]}
 */
export function planToolDefinitions(store) {
  return [
    {
      name: PLAN_TOOL_NAMES.plan,
      description: '操作甘特图的日计划：action=status 更新一个计划块的状态与备注；action=import 从 tracker markdown 重新导入计划（会按 tracker 快照同步导入的任务树并重写计划块，可能覆盖手工导入的计划）。计划块 id 来自 gantt_context 的 view=day 结果。只读的每日简报、日计划、上下文导出请用 gantt_context 的 view。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['status', 'import'], description: 'status=更新计划块状态；import=导入 tracker markdown。' },
          id: { type: 'string', description: 'action=status 必填：计划块 id（来自 view=day 的计划块行）。' },
          status: { type: 'string', enum: [...PLAN_STATUSES], description: 'action=status 必填：计划块状态。' },
          notes: { type: 'string', description: 'action=status 可选：备注，最多 500 字符。' },
          dir: { type: 'string', description: 'action=import 可选：tracker markdown 目录的绝对路径；省略时用 DSH_GANTT_TRACKER_DIR 或默认目录。' },
          year: { type: 'integer', description: 'action=import 可选：计划年份，1970–9999。' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
          required: ['ok', 'message'],
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args) {
        const action = typeof args.action === 'string' ? args.action.trim() : ''
        if (action === 'status') {
          if (typeof args.id !== 'string' || args.id.trim() === '') throw new GanttError('id is required for action=status')
          const block = store.setBlockStatus(args.id.trim(), args.status, args.notes)
          const notes = block.notes === '' ? '' : `（备注：${block.notes}）`
          return { ok: true, message: `已将计划块 ${block.id}「${block.title}」状态设为 ${block.status}${notes}。` }
        }
        if (action === 'import') {
          const dir = args.dir === undefined ? resolveTrackerDir() : args.dir
          if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new GanttError('dir must be an absolute path')
          const year = args.year
          if (year !== undefined && (typeof year !== 'number' || !Number.isInteger(year) || year < 1970 || year > 9999)) {
            throw new GanttError('year must be an integer from 1970 to 9999')
          }
          const imported = importTaskTracker(store, { dir, year })
          return {
            ok: true,
            message: `已导入 tracker（${imported.dir}）：${imported.tracks} 条支线、${imported.nodes} 个节点、${imported.days} 天计划、${imported.blocks} 个计划块。导入会按 tracker 快照同步任务树并重写计划块。`,
          }
        }
        throw new GanttError('action must be one of status, import')
      },
    },
  ]
}

/**
 * Register the plan tool on the calling scope's tools service. A host without
 * that service (unit harnesses, headless profiles) keeps working.
 * @param {{ get?: (name: string) => unknown, effect?: (fn: () => () => void, hint?: string) => unknown }} ctx
 * @param {GanttStore} store
 * @returns {void}
 */
export function registerPlanTools(ctx, store) {
  const tools = /** @type {{ register?: (definition: GanttTool) => () => void } | undefined } */ (
    typeof ctx.get === 'function' ? ctx.get('tools') : undefined
  )
  if (tools === undefined || tools === null || typeof tools.register !== 'function') return
  // ToolsService.register reads its own registry (`this.layers`), so keep the
  // service as the receiver instead of detaching the method.
  const register = tools.register.bind(tools)
  /** @type {Array<() => void>} */
  const disposers = planToolDefinitions(store).map(definition => register(definition))
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) dispose()
    }, 'gantt: plan tool')
  }
}
