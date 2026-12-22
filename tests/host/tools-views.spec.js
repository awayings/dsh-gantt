import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { TOOL_NAMES, toolDefinitions } from '../../src/host/tools.js'
import { todayIso } from '../../src/host/tree.js'

/** @typedef {import('../../src/host/tools.js').GanttTool} GanttTool */

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** @param {import('../../src/host/tools.js').GanttTool[]} tools @param {string} name @returns {GanttTool} */
function tool(tools, name) {
  const found = tools.find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`tool ${name} was not defined`)
  return found
}

/** A titles service that resolves every session id to a stable title. */
const titles = /** @type {any} */ ({
  async resolve(ids) {
    return new Map(ids.map(id => [id, `Title ${id}`]))
  },
})

/** Exec context for one conversation. */
const exec = { agent: { session: { id: 'session-a' } } }

/** Seed a track/task plus a planned day with one block. */
function seedPlan(date) {
  const track = store.create({ title: 'Content platform', kind: 'track', ref: 'T1' })
  const task = store.create({ title: 'Collect data', parentId: track.id, doneWhen: 'Data ready' })
  store.db.prepare(
    'INSERT INTO day_plans (plan_date, weekday, day_kind, market_open, label, core_goal, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(date, 'Tue', 'workday', 0, 'Plan day', 'Ship', 'schedule', new Date().toISOString())
  store.upsertPlanBlocks(date, [{
    title: 'Deep work',
    startTime: '09:00',
    endTime: '11:00',
    slot: 'morning',
    category: 'A',
    landing: '1.1',
    estimate: '2h',
    inspiration: 'idea',
    detail: 'detail',
  }])
  return { track, task }
}

describe('gantt_context read views', () => {
  it('renders brief, day, export, health, and timeline views', async () => {
    const date = todayIso()
    const { task } = seedPlan(date)
    const now = new Date()
    store.recordUsage({
      kind: 'classify',
      tool: 'gantt_create_task',
      sessionId: 's1',
      turn: 1,
      result: 'child',
      meta: { purpose: 'write', decision: 'child', decisive: true, candidates: [], createdTaskId: task.id },
    })
    store.recordUsage({
      kind: 'context',
      tool: 'gantt_context',
      sessionId: 's1',
      turn: 1,
      result: 'focus',
      meta: { mode: 'focus', chars: 120 },
    })
    store.recordUsage({
      kind: 'correction',
      tool: 'gantt_update_task',
      sessionId: 's1',
      turn: 2,
      taskId: task.id,
      result: 'moved',
      meta: { taskId: task.id },
    })
    store.recordBuildProvenance({
      now,
      version: '9.9.9',
      commits: [{ hash: 'abc123', subject: 'feat: test view (1.1)', at: now.toISOString() }],
    })
    store.recordTreeSnapshot({ now })
    const modelUsage = /** @type {any} */ ({
      async daily() { return {} },
      async recall() { return {} },
    })
    const context = tool(toolDefinitions(store, titles, modelUsage), TOOL_NAMES.context)

    const brief = /** @type {any} */ (await context.execute({ view: 'brief', date }, exec))
    expect(brief.markdown).toContain(`# 每日简报（${date}）`)
    expect(brief.markdown).toContain('## 窗口')
    expect(brief.markdown).toContain('Collect data')
    expect(brief.markdown).toContain('## 支线')

    const day = /** @type {any} */ (await context.execute({ view: 'day', date }, exec))
    expect(day.markdown).toContain(`# 日计划（${date}）`)
    expect(day.markdown).toContain('Deep work')
    expect(day.markdown).toContain('## 计划块')
    expect(day.markdown).toContain('## 任务窗口')
    expect(day.markdown).toContain('## 完整性')
    expect(day.markdown).toContain('## 今日窗口')

    const exported = /** @type {any} */ (await context.execute({ view: 'export', date, root: 'T1', limit: 4000 }, exec))
    expect(exported.markdown).toContain('# 个人任务树')
    expect(exported.markdown).toContain('Deep work')
    expect(exported.markdown).toContain('## 今日窗口')

    const health = /** @type {any} */ (await context.execute({ view: 'health', days: 30 }, exec))
    expect(health.markdown).toContain('# 甘特图使用健康（近 30 天）')
    expect(health.markdown).toContain('## 任务树')
    expect(health.markdown).toContain('## 落点判定')
    expect(health.markdown).toContain('## 上下文加载')
    expect(health.markdown).toContain('## 工具调用')
    expect(health.markdown).toContain('## 告警')
    expect(health.markdown).toContain('landing_corrected')
    expect(health.markdown).toContain('## 会话')
    expect(health.markdown).toContain('Title s1')

    const timeline = /** @type {any} */ (await context.execute({ view: 'timeline', days: 90 }, exec))
    expect(timeline.markdown).toContain('# 健康指标时序（近 90 天）')
    expect(timeline.markdown).toContain('## 最近 7 天')
    expect(timeline.markdown).toContain('## 最新值')
    expect(timeline.markdown).toContain('## 变更标记')
    expect(timeline.markdown).toContain('9.9.9')
    expect(timeline.markdown).toContain('abc123')
    expect(context.output.render({}, health)).toEqual([{ type: 'text', text: health.markdown }])
  })

  it('renders the views on an empty store', async () => {
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    // Health is read before any other view logs its own context usage.
    const health = /** @type {any} */ (await context.execute({ view: 'health' }, exec))
    expect(health.markdown).toContain('（暂无工具调用）')
    expect(health.markdown).toContain('（无告警）')
    expect(health.markdown).toContain('（暂无会话）')
    const timeline = /** @type {any} */ (await context.execute({ view: 'timeline' }, exec))
    expect(timeline.markdown).toContain('（暂无变更标记）')
    const brief = /** @type {any} */ (await context.execute({ view: 'brief' }, exec))
    expect(brief.markdown).toContain('（该日没有计划窗口。）')
    expect(brief.markdown).toContain('## 备注')
    const day = /** @type {any} */ (await context.execute({ view: 'day' }, exec))
    expect(day.markdown).toContain('没有 day_plans 记录（未计划日）')
    expect(day.markdown).toContain('（无计划块）')
    expect(day.markdown).toContain('（窗口内没有任务）')
    expect(day.markdown).toContain('unplanned-day')
    const exported = /** @type {any} */ (await context.execute({ view: 'export' }, exec))
    expect(exported.markdown).toContain('# 个人任务树')
  })

  it('rejects unknown views, bad day windows, bad dates, and bad export limits', async () => {
    seedPlan(todayIso())
    const context = tool(toolDefinitions(store), TOOL_NAMES.context)
    await expect(context.execute({ view: 'nope' }, exec)).rejects.toThrow('view must be one of brief, day, export, health, timeline')
    await expect(context.execute({ view: 'health', days: 0 }, exec)).rejects.toThrow('days must be an integer between 1 and 365')
    await expect(context.execute({ view: 'timeline', days: 366 }, exec)).rejects.toThrow('days must be an integer between 1 and 365')
    await expect(context.execute({ view: 'brief', date: '2026-13-01' }, exec)).rejects.toThrow('date is not a valid calendar date')
    await expect(context.execute({ view: 'export', root: 'missing' }, exec)).rejects.toThrow('task missing was not found')
    await expect(context.execute({ view: 'export', limit: 1 }, exec)).rejects.toThrow('limit must be an integer from 1000 to 60000')
  })
})
