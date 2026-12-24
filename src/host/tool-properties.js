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
  dep: { type: 'string', description: '可选，依赖（通常为 node:... 或任务编号）。' },
  landing: { type: 'string', description: '可选，落点。' },
  estimate: { type: 'string', description: '可选，预计耗时，如 30min。' },
  category: { type: 'string', description: '可选，A/B 类或自定义分类。' },
  inspiration: { type: 'string', description: '可选，灵感来源。' },
  links: {
    type: 'array',
    description: '可选，链接数组，最多 20 条；传空数组清空。',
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
  tags: { type: 'array', items: { type: 'string' }, description: '可选，标签数组，最多 20 个；传空数组清空。' },
}

/** One child object accepted by gantt_decompose and gantt_batch. */
export const CHILD_PROPERTIES = {
  title: { type: 'string', description: '子任务标题。' },
  doneWhen: { type: 'string', description: '可验证的完成标准：做完了吗？怎么证明？' },
  description: { type: 'string', description: '可选，子任务描述（纯文本或 markdown，最多 4000 字符）。' },
  progress: { type: 'integer', description: '可选，0–100 的进度。' },
  ...DATE_PROPERTIES,
  ...METADATA_PROPERTIES,
  status: { type: 'string', enum: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'], description: '可选，默认 todo；status 为 blocked 时必须同时给出 blockedReason。' },
  blockedReason: { type: 'string', description: '可选；status 为 blocked 时必填，说明卡在什么上（最多 500 字符）。' },
}
