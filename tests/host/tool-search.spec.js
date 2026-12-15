import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { SEARCH_TOOL_NAME, createSearchTool, renderSearchMarkdown } from '../../src/host/tool-search.js'

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** Tool exec carrying a durable session id and turn index. */
function exec(sessionId = 'search-session', turn = 2) {
  return { agent: { session: { id: sessionId, snapshotEvents: () => [{ type: 'turn/start', data: { turn } }] } } }
}

/** Usage events in insertion order, meta parsed. */
function usage() {
  return /** @type {any[]} */ (store.db.prepare('SELECT kind, tool, session_id, turn, result, meta FROM usage_events ORDER BY rowid').all())
    .map(row => ({ ...row, meta: JSON.parse(row.meta) }))
}

/** Record a completion event at an exact UTC instant. */
function completeAt(taskId, at, detail = 'shipped', sessionId = 'session-a', turn = 1) {
  const event = store.recordEvent({ taskId, action: 'complete', sessionId, turn, detail })
  store.db.prepare('UPDATE task_events SET created_at = ? WHERE id = ?').run(at, event.id)
  return event
}

/** Seed track → node → task and completion history for search tests. */
function seed() {
  const track = store.create({ title: '元能力', kind: 'track', ref: 'track:3' })
  const node = store.create({ title: 'DSH 插件', parentId: track.id })
  const task = store.create({
    title: '指标时序页',
    description: '补充健康监控与变更台账',
    doneWhen: '页面出数',
    parentId: node.id,
  })
  completeAt(task.id, '2026-12-14T03:54:18.291Z', '已完成并上线：指标时序页 + 变更台账', 'session-ec32aa11-0a43-425a-ae9a-a80482bc5b1c', 4)
  return { track, node, task }
}

describe('gantt_search tool definition', () => {
  it('declares the search tool without extra parameters and renders markdown', async () => {
    const tool = createSearchTool(store)
    expect(tool.name).toBe(SEARCH_TOOL_NAME)
    expect(tool.name).toBe('gantt_search')
    const parameters = /** @type {any} */ (tool.parameters)
    expect(parameters.additionalProperties).toBe(false)
    expect(Object.keys(parameters.properties).sort()).toEqual(['completedSince', 'completedUntil', 'limit', 'q', 'status'])
    expect(parameters.properties.status.enum).toEqual(['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'])
    expect(tool.description).toContain('completedSince')
    const invalid = await tool.execute(undefined, exec()).then(() => null, error => error)
    expect(invalid).toBeInstanceOf(Error)
    expect(invalid.message).toBe('q or completedSince/completedUntil is required')
  })

  it('renders the markdown text through the output renderer', async () => {
    seed()
    const tool = createSearchTool(store)
    const value = /** @type {any} */ (await tool.execute({ q: '指标时序' }, exec()))
    const rendered = tool.output.render({ q: '指标时序' }, value)
    expect(rendered).toEqual([{ type: 'text', text: value.markdown }])
  })
})

describe('gantt_search execution and telemetry', () => {
  it('searches keywords and records the query shape without leaking the full long string', async () => {
    const { task } = seed()
    const filler = 'z'.repeat(130)
    store.update(task.id, { description: `补充健康监控${'指标'}${filler}` })
    const longQuery = `指标${filler}`
    const tool = createSearchTool(store)
    const value = /** @type {any} */ (await tool.execute({ q: longQuery }, exec('search-session', 3)))
    expect(value.markdown).toContain('# 甘特任务检索（今天')
    expect(value.markdown).toContain('- 条件：关键词「')
    expect(value.markdown).toContain('**1.1.1**')
    expect(value.markdown).toContain(task.title)
    expect(value.markdown).toContain('- 链路：1 元能力 › 1.1 DSH 插件')
    expect(value.markdown).toContain('- 匹配字段：描述')
    expect(value.markdown).toContain('- 完成标准：页面出数')
    expect(value.markdown).toContain('命中 1 项，返回 1 项')

    const [row] = usage()
    expect(row).toMatchObject({
      kind: 'context',
      tool: 'gantt_search',
      session_id: 'search-session',
      turn: 3,
      result: 'search',
      meta: {
        mode: 'search',
        total: 1,
        hits: 1,
        hasQuery: true,
        hasWindow: false,
        queryLength: [...longQuery].length,
      },
    })
    expect([...row.meta.queryPreview]).toHaveLength(120)
    expect(row.meta.chars).toBe(value.markdown.length)
  })

  it('queries a completion window and records completed reads', async () => {
    const { task } = seed()
    const tool = createSearchTool(store)
    const value = /** @type {any} */ (await tool.execute({
      completedSince: '2026-12-14',
      completedUntil: '2026-12-14',
    }, exec('search-window', 4)))
    expect(value.markdown).toContain('完成时间窗 2026-12-14 ～ 2026-12-14（Asia/Shanghai）')
    expect(value.markdown).toContain('完成时间：2026-12-14 11:54')
    expect(value.markdown).toContain('会话 ec32aa11 · 第 4 轮')
    expect(value.markdown).toContain('完成证据：已完成并上线：指标时序页 + 变更台账')
    expect(value.markdown).toContain(`**${task.number}**`)

    const [row] = usage()
    expect(row).toMatchObject({
      kind: 'context',
      tool: 'gantt_search',
      session_id: 'search-window',
      turn: 4,
      result: 'completed',
      meta: { mode: 'search', total: 1, hits: 1, hasQuery: false, hasWindow: true },
    })
    expect(row.meta.queryPreview).toBeUndefined()
  })

  it('intersects keyword and completion window, and filters by status', async () => {
    const { node, task } = seed()
    const other = store.create({ title: '指标时序文档', parentId: node.id })
    completeAt(other.id, '2026-12-14T04:00:00.000Z', 'docs live')
    const tool = createSearchTool(store)
    const value = /** @type {any} */ (await tool.execute({
      q: '指标时序页',
      completedSince: '2026-12-14',
      completedUntil: '2026-12-15',
      status: 'todo',
      limit: 1,
    }, exec()))
    expect(value.markdown).toContain('命中 1 项，返回 1 项')
    expect(value.markdown).toContain(task.title)
    expect(value.markdown).not.toContain(other.title)
    expect(value.markdown).toContain('状态 待办')
  })

  it('shows the capped hint, empty state, and manual completion rows', async () => {
    const { task, node } = seed()
    const manual = store.create({ title: '手动任务', parentId: node.id })
    completeAt(manual.id, '2026-12-14T05:00:00.000Z', '', '', null)
    const tool = createSearchTool(store)
    const capped = /** @type {any} */ (await tool.execute({
      completedSince: '2026-12-14',
      completedUntil: '2026-12-14',
      limit: 1,
    }, exec()))
    expect(capped.markdown).toContain('（已达 limit 上限，可缩小关键词或时间窗）')
    expect(capped.markdown).toContain('完成证据：')

    const empty = /** @type {any} */ (await tool.execute({ q: '不存在的关键词' }, exec()))
    expect(empty.markdown).toContain('（没有符合条件的甘特任务；可放宽关键词、时间窗或状态过滤）')
    expect(usage().filter(row => row.result === 'search')).toHaveLength(1)

    const manualValue = /** @type {any} */ (await tool.execute({
      completedSince: '2026-12-14',
      completedUntil: '2026-12-14',
      status: 'todo',
    }, exec()))
    const lines = manualValue.markdown.split('\n')
    expect(lines.some(line => line.includes('手动接口 · 轮次未知'))).toBe(true)
    expect(task.id).toBeTruthy()
  })

  it('skips telemetry without a conversation and records an error event', async () => {
    seed()
    const tool = createSearchTool(store)
    await tool.execute({ q: '指标' }, {})
    expect(usage()).toEqual([])

    const missing = await tool.execute({}, exec('search-err', 7)).then(() => null, error => error)
    expect(missing.message).toBe('q or completedSince/completedUntil is required')
    expect(missing.status).toBe(400)
    const invalidDate = await tool.execute({ completedSince: 'bad' }, exec('search-err', 8)).then(() => null, error => error)
    expect(invalidDate.message).toBe('completedSince must be a YYYY-MM-DD date')

    const rows = usage()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      kind: 'context',
      tool: 'gantt_search',
      result: 'error',
      meta: {
        mode: 'search',
        chars: 0,
        total: 0,
        hits: 0,
        hasQuery: false,
        hasWindow: false,
        error: 'q or completedSince/completedUntil is required',
      },
    })
    expect(rows[1].meta).toMatchObject({
      hasWindow: true,
      error: 'completedSince must be a YYYY-MM-DD date',
    })
  })

  it('records non-Error throws with String(error) and rethrows', async () => {
    const usageRows = []
    const broken = {
      searchTasks: () => { throw 'boom' },
      recordUsage: (entry) => { usageRows.push(entry) },
    }
    const tool = createSearchTool(/** @type {any} */ (broken))
    const error = await tool.execute({ q: 'x' }, exec('search-throw', 1)).then(() => null, caught => caught)
    expect(error).toBe('boom')
    expect(usageRows).toHaveLength(1)
    expect(usageRows[0]).toMatchObject({
      kind: 'context',
      tool: 'gantt_search',
      result: 'error',
      meta: { error: 'boom', hasQuery: true },
    })
  })
})

describe('renderSearchMarkdown edge branches', () => {
  it('falls back for missing window bounds, time zone, status labels, and mixed rows', () => {
    const out = renderSearchMarkdown(/** @type {any} */ ({
      q: '',
      total: 2,
      tasks: [
        {
          completedAt: '2026-12-14T03:54:18.291Z',
          completions: 3,
          sessionId: '',
          turn: null,
          detail: 'x',
          number: '1',
          ref: 'R1',
          title: 'Row',
          status: 'mystery',
          chain: [],
        },
        {},
      ],
    }), /** @type {any} */ ({ hasQuery: false, hasWindow: true, status: 'mystery' }))
    expect(out).toContain('完成时间窗 … ～ …（Asia/Shanghai）')
    expect(out).toContain('状态 mystery')
    expect(out).toContain('**1**（R1） Row（mystery）')
    expect(out).toContain('窗口内完成 3 次 · 手动接口 · 轮次未知')
    expect(out).toContain('- 链路：（无上级链路）')
    expect(out.match(/Row（mystery）/g)).toHaveLength(1)
  })

  it('truncates long evidence and completion standards and labels unknown fields', () => {
    const long = '证'.repeat(300)
    const out = renderSearchMarkdown(/** @type {any} */ ({
      q: 'x',
      total: 1,
      tasks: [{
        number: '1.1.1',
        ref: '',
        title: 'Long row',
        status: 'done',
        matchedFields: ['title', 'weirdField'],
        doneWhen: long,
        chain: [{ number: '1', title: 'Root' }],
      }],
    }), { hasQuery: true, hasWindow: false, status: null })
    expect(out).toContain(`完成标准：${'证'.repeat(240)}…`)
    expect(out).not.toContain(long)
    expect(out).toContain('匹配字段：标题、weirdField')

    const noStandard = renderSearchMarkdown(/** @type {any} */ ({
      q: 'x',
      total: 1,
      tasks: [{ number: '2', ref: '', title: 'No standard', status: 'todo', matchedFields: ['title'], doneWhen: '', chain: [] }],
    }), { hasQuery: true, hasWindow: false, status: null })
    expect(noStandard).not.toContain('完成标准：')
    expect(noStandard).toContain('匹配字段：标题')

    const windowOut = renderSearchMarkdown(/** @type {any} */ ({
      q: '',
      total: 1,
      since: null,
      until: null,
      timeZone: 'UTC',
      tasks: [{
        number: '1',
        ref: '',
        title: 'Evidence',
        status: 'done',
        completedAt: '2026-12-14T03:54:18.291Z',
        completions: 1,
        sessionId: 'session-a',
        turn: 1,
        detail: long,
        chain: [{ number: '1', title: 'Root' }],
      }],
    }), { hasQuery: false, hasWindow: true, status: null })
    expect(windowOut).toContain(`完成证据：${'证'.repeat(240)}…`)
    expect(windowOut).toContain('完成时间：2026-12-14 03:54')
  })
})
