// The atomic multi-write tool: its operation schema and executor.

import { GanttError } from './errors.js'
import { CHILD_PROPERTIES, DATE_PROPERTIES, METADATA_PROPERTIES } from './tool-properties.js'

/** @typedef {import('./store.js').GanttStore} GanttStore */
/** @typedef {(store: GanttStore, args: any, exec: any) => { ok: boolean, message: string }} BatchHandler */
/** @typedef {Record<'update' | 'create' | 'decompose' | 'track' | 'capture', BatchHandler>} BatchHandlers */

/** Most task-tree writes one batch may contain. */
const MAX_BATCH_OPERATIONS = 20

/** One operation accepted by gantt_batch. The `op` selects the same handler as
 * the single-task tool; required fields are validated there. */
export const BATCH_OPERATION_PROPERTIES = {
  op: { type: 'string', enum: ['update', 'create', 'decompose', 'track', 'capture'], description: '操作类型；其余字段与对应的 gantt_* 工具一致。' },
  id: { type: 'string', description: '任务引用：update/decompose 必填；track 可省略（用聚焦任务）；create 作同级参照；capture 作容器。' },
  parent: { type: 'string', description: 'op=create 时的父容器（与 id 二选一）。' },
  title: { type: 'string', description: 'op=create/capture 必填；op=update 可改标题。' },
  doneWhen: { type: 'string', description: '可选，完成标准。' },
  description: { type: 'string', description: '可选，说明/备注。' },
  status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，状态；blocked 需同时给 blockedReason。' },
  progress: { type: 'integer', description: '可选，0–100。' },
  blockedReason: { type: 'string', description: '可选；status=blocked 时必填。' },
  ...DATE_PROPERTIES,
  ...METADATA_PROPERTIES,
  inspiration: { type: 'string', description: '可选；op=capture 时必填（灵感原话），其它 op 作为灵感来源元数据。' },
  moveTo: { type: 'string', description: '仅 op=update：移到指定容器下作为末位子任务。' },
  planDate: { type: 'string', description: '仅 op=decompose：子任务默认起止日期。' },
  summary: { type: 'string', description: '可选，本操作的轨迹说明或完成证据。' },
  children: {
    type: 'array',
    description: '仅 op=decompose：要创建的子任务（1–100 个）。',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: CHILD_PROPERTIES,
      required: ['title', 'doneWhen'],
    },
  },
}

/**
 * @param {string} op
 * @param {BatchHandlers} handlers
 * @returns {BatchHandler | undefined}
 */
function batchRunner(op, handlers) {
  switch (op) {
    case 'update': return handlers.update
    case 'create': return handlers.create
    case 'decompose': return handlers.decompose
    case 'track': return handlers.track
    case 'capture': return handlers.capture
    default: return undefined
  }
}

/**
 * Run several task-tree writes from one tool call. The outer transaction is
 * atomic: a failed operation rolls back every write and telemetry row from
 * earlier operations. The single-write handlers keep their own nested
 * transactions via savepoints.
 * @param {GanttStore} store
 * @param {any} args
 * @param {any} exec
 * @param {BatchHandlers} handlers
 * @returns {{ ok: boolean, message: string }}
 */
export function runBatch(store, args, exec, handlers) {
  const operations = /** @type {unknown[]} */ (Array.isArray(args.operations) ? args.operations : [])
  if (operations.length === 0) throw new GanttError('operations must be a non-empty array')
  if (operations.length > MAX_BATCH_OPERATIONS) throw new GanttError(`a batch may contain at most ${MAX_BATCH_OPERATIONS} operations`)
  /** @type {string[]} */
  const messages = []
  store.transaction(() => {
    operations.forEach((raw, index) => {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new GanttError(`operations[${index}] must be an object`)
      const operation = /** @type {Record<string, any>} */ (raw)
      const op = typeof operation.op === 'string' ? operation.op.trim() : ''
      const runner = batchRunner(op, handlers)
      if (runner === undefined) throw new GanttError(`operations[${index}].op must be one of update, create, decompose, track, capture`)
      try {
        const value = runner(store, operation, exec)
        messages.push(`${index + 1}. [${op}] ${value.message}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const status = error instanceof GanttError ? error.status : 400
        throw new GanttError(`operations[${index}] (${op}) failed; the whole batch was rolled back: ${message}`, status)
      }
    })
  })
  return { ok: true, message: [`已批量执行 ${messages.length} 条任务树写入：`, ...messages].join('\n') }
}
