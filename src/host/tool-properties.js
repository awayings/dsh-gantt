// Shared JSON-schema property fragments for the task-tree assistant tools.

import { LINK_TYPES } from './tree.js'

/** Date parameters shared by the task create/update/decompose schemas. */
export const DATE_PROPERTIES = {
  startDate: { type: 'string', description: '可选，YYYY-MM-DD。' },
  endDate: { type: 'string', description: '可选，YYYY-MM-DD。' },
}

/** Full task metadata parameters shared by the task tool schemas. */
export const METADATA_PROPERTIES = {
  lane: { type: 'string', description: '可选，泳道。' },
  dep: { type: 'string', description: '可选，依赖（node:... 或任务编号）。' },
  landing: { type: 'string', description: '可选，落点。' },
  estimate: { type: 'string', description: '可选，预计耗时，如 30min。' },
  category: { type: 'string', description: '可选，A/B 类或自定义类别。' },
  inspiration: { type: 'string', description: '可选，灵感原话或来源；记录未定型灵感时填写。' },
  links: {
    type: 'array',
    description: '可选，链接数组，最多 20 条；空数组清空。',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        type: { type: 'string', enum: [...LINK_TYPES], description: '链接类型。' },
        ref: { type: 'string', description: '链接目标。' },
        label: { type: 'string', description: '可选，显示名。' },
      },
      required: ['type', 'ref'],
    },
  },
  tags: { type: 'array', items: { type: 'string' }, description: '可选，标签数组，最多 20 个；空数组清空。' },
}

/** One child object accepted by gantt_decompose and gantt_batch. */
export const CHILD_PROPERTIES = {
  title: { type: 'string', description: '子任务标题（1–200 字符）。' },
  doneWhen: { type: 'string', description: '可验证的完成标准：做完了吗、怎么证明。' },
  description: { type: 'string', description: '可选，子任务描述（纯文本或 markdown，最多 4000 字符）。' },
  progress: { type: 'integer', description: '可选，0–100 的进度。' },
  ...DATE_PROPERTIES,
  ...METADATA_PROPERTIES,
  status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，默认 todo；blocked 需同次给 blockedReason。' },
  blockedReason: { type: 'string', description: '可选；status=blocked 时必填，说明卡在哪（最多 500 字符）。' },
}
