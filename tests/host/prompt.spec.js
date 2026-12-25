import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GanttStore } from '../../src/host/store.js'
import { PROTOCOL_SECTION, installPrompt, renderFocusContext } from '../../src/host/prompt.js'
import { saveKnowledge } from '../../src/host/store/knowledge.js'

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** Seed track → node → task and focus the task for one conversation. */
function focusTask() {
  const track = store.create({ title: 'Content platform', kind: 'track', ref: 'T1' })
  const node = store.create({ title: 'Weekly report', parentId: track.id })
  const task = store.create({ title: 'Collect data', parentId: node.id, doneWhen: 'Data table ready', description: 'Pull the weekly rows.' })
  store.setFocus('session-a', task.id)
  return { track, node, task }
}

describe('focused task prompt context', () => {
  it('renders nothing without a conversation or a focus', () => {
    expect(renderFocusContext(store, undefined)).toBe('')
    expect(renderFocusContext(store, 5)).toBe('')
    expect(renderFocusContext(store, '')).toBe('')
    expect(renderFocusContext(store, 'session-a')).toBe('')
  })

  it('renders the ancestor chain, the focus detail, and an empty trajectory', () => {
    const { task } = focusTask()
    const text = renderFocusContext(store, 'session-a')
    expect(text).toContain('# 甘特图聚焦上下文')
    expect(text).toContain('## 聚焦任务链路（从支线根到聚焦任务）')
    expect(text).toContain('T1 Content platform（支线 · 待办）')
    expect(text).toContain('Weekly report')
    expect(text).toContain(`${task.number} Collect data`)
    expect(text).toContain('## 当前聚焦任务（拆解对象）')
    expect(text).toContain('完成标准：Data table ready')
    expect(text).toContain('描述：Pull the weekly rows.')
    expect(text).toContain('## 任务轨迹（会话与轮次）')
    expect(text).toContain('（暂无会话记录）')
  })

  it('injects progress, links, and a bounded report into the focus context', () => {
    const { task } = focusTask()
    store.update(task.id, {
      progress: 60,
      links: [{ type: 'file', ref: 'docs/notes.md', label: 'notes' }],
    })
    store.reportCompletion({
      taskId: task.id,
      agentId: store.registerAgent({ name: 'pve-oc', type: 'ai-agent' }).id,
      report: 'short report',
      status: 'in_progress',
    })
    const text = renderFocusContext(store, 'session-a')
    expect(text).toContain('- 进度：60%')
    expect(text).toContain('- 链接：\n  - file：docs/notes.md（notes）')
    expect(text).toContain('- 汇报结果：short report')
  })

  it('renders recorded events so a new conversation can read them', async () => {
    const { task } = focusTask()
    await store.update(task.id, { status: 'in_progress', progress: 60 }, { sessionId: 'session-old', turn: 3, summary: 'rows pulled' })
    const text = renderFocusContext(store, 'session-a')
    expect(text).toContain('会话 old')
    expect(text).toContain('第 3 轮')
    expect(text).toContain('rows pulled')
    expect(text).toContain('更新 · 会话 old')
  })

  it('never fails prompt assembly for a malformed conversation id', () => {
    focusTask()
    expect(renderFocusContext(store, 's'.repeat(201))).toBe('')
  })

  it('leaves a small block untouched, without a trim pointer', () => {
    focusTask()
    const text = renderFocusContext(store, 'session-a')
    expect(text).not.toContain('6000 字符预算')
    expect([...text].length).toBeLessThanOrEqual(6000)
  })

  it('keeps a large block inside the 6000-code-point budget and points at gantt_context', () => {
    const { task } = focusTask()
    store.update(task.id, { description: 'd'.repeat(2500) })
    for (let index = 0; index < 80; index += 1) {
      store.create({ title: `Child ${index} ${'x'.repeat(40)}`, parentId: task.id, doneWhen: 'done when verified' })
    }
    saveKnowledge(store, { title: 'Budget lesson', content: 'Keep the pointer.', taskId: task.id })
    const text = renderFocusContext(store, 'session-a')
    expect([...text].length).toBeLessThanOrEqual(6000)
    expect(text).toContain('## 相关任务知识')
    expect(text).toContain('## 任务轨迹')
    expect(text).toContain('个直接子任务，完整列表见 gantt_context')
    expect(text).toContain('> 聚焦块已按 6000 字符预算裁剪；完整上下文用 gantt_context 读取。')
  })

  it('clips one oversized description without losing the other focus fields', () => {
    const { track, node, task } = focusTask()
    store.update(task.id, { description: 'z'.repeat(4000) })
    store.update(track.id, { doneWhen: 'w'.repeat(1500) })
    store.update(node.id, { doneWhen: 'w'.repeat(1500) })
    saveKnowledge(store, { title: 'Overflow lesson', content: 'Never injected when out of room.', taskId: task.id })
    const text = renderFocusContext(store, 'session-a')
    expect([...text].length).toBeLessThanOrEqual(6000)
    expect(text).toContain('- 描述：zzz')
    expect(text).toContain('- 状态：待办')
    expect(text).toContain('- 完成标准：Data table ready')
    expect(text).toContain('完整上下文用 gantt_context 读取')
  })

  it('keeps only the newest trajectory rows that fit the remaining budget', async () => {
    const { task } = focusTask()
    for (let index = 0; index < 5; index += 1) {
      await store.update(task.id, { progress: (index + 1) * 10 }, {
        sessionId: 'session-old',
        turn: index + 1,
        summary: 'e'.repeat(1500),
      })
    }
    const text = renderFocusContext(store, 'session-a')
    expect([...text].length).toBeLessThanOrEqual(6000)
    expect(text).toContain('## 任务轨迹')
    expect((text.match(/- 更新 · 会话 old/g) ?? []).length).toBeLessThan(5)
    expect(text).toContain('完整上下文用 gantt_context 读取')
  })

  it('shrinks a multi-line description until its rendered form fits', () => {
    const { track, node, task } = focusTask()
    store.update(task.id, { description: 'z\n'.repeat(2000) })
    store.update(track.id, { doneWhen: 'w'.repeat(1500) })
    store.update(node.id, { doneWhen: 'w'.repeat(1500) })
    const text = renderFocusContext(store, 'session-a')
    expect([...text].length).toBeLessThanOrEqual(6000)
    expect(text).toContain('完整上下文用 gantt_context 读取')
  })

  it('keeps the block bounded when ancestor standards alone exceed the budget', () => {
    const { track, node, task } = focusTask()
    store.update(task.id, { description: '' })
    store.update(track.id, { doneWhen: 'w'.repeat(3000) })
    store.update(node.id, { doneWhen: 'w'.repeat(3000) })
    const text = renderFocusContext(store, 'session-a')
    expect([...text].length).toBeLessThanOrEqual(6000)
    expect(text).toContain('# 甘特图聚焦上下文')
    expect(text).toContain('## 当前聚焦任务（拆解对象）')
    expect(text).toContain('- 完成标准：Data table ready')
    expect(text).toContain('完整上下文用 gantt_context 读取')
  })

  it('keeps the header and the leading focus fields when the focus standard alone is huge', () => {
    const { task } = focusTask()
    store.update(task.id, { description: '', doneWhen: 'd'.repeat(6000) })
    const text = renderFocusContext(store, 'session-a')
    expect([...text].length).toBeLessThanOrEqual(6000)
    expect(text).toContain('# 甘特图聚焦上下文')
    expect(text).toContain('## 当前聚焦任务（拆解对象）')
    expect(text).toContain('- 标题：Collect data')
    expect(text).toContain('完整上下文用 gantt_context 读取')
  })
})

describe('task protocol section', () => {
  it('makes one Gantt write call close a focused round', () => {
    expect(PROTOCOL_SECTION).toContain('## 甘特图任务协议')
    expect(PROTOCOL_SECTION).toContain('必须以一次甘特写工具调用落账')
    expect(PROTOCOL_SECTION).toContain('不能只回文字结束')
    for (const tool of ['gantt_update_task', 'gantt_decompose', 'gantt_create_task', 'gantt_delete_task', 'gantt_batch']) {
      expect(PROTOCOL_SECTION).toContain(tool)
    }
    expect(PROTOCOL_SECTION).toContain('只传 `summary`')
    expect(PROTOCOL_SECTION).not.toContain('gantt_track')
    expect(PROTOCOL_SECTION).not.toContain('gantt_capture')
  })

  it('routes a no-focus opening through one suggest call, never a probe', () => {
    expect(PROTOCOL_SECTION).toContain('聚焦免探测')
    expect(PROTOCOL_SECTION).toContain('甘特图聚焦上下文')
    expect(PROTOCOL_SECTION).toContain('无聚焦新工作')
    expect(PROTOCOL_SECTION).toContain('`gantt_suggest_landing`')
    expect(PROTOCOL_SECTION).toContain('附第一层概览')
    expect(PROTOCOL_SECTION).toContain('重调一次')
    // The opening still rides one suggest call; gantt_context appears only
    // as the full-detail fallback after the candidate context.
    expect(PROTOCOL_SECTION).toContain('多候选自带紧凑上下文')
    expect(PROTOCOL_SECTION).toContain('无需再调 `gantt_context`')
    expect(PROTOCOL_SECTION).toContain('完整详情才传 id 查')
  })

  it('keeps the closing status mapping', () => {
    expect(PROTOCOL_SECTION).toContain('设 `done`')
    expect(PROTOCOL_SECTION).toContain('`gantt_decompose` 拆剩余')
    expect(PROTOCOL_SECTION).toContain('父级进度/状态自动汇总')
    expect(PROTOCOL_SECTION).toContain('`blocked`')
    expect(PROTOCOL_SECTION).toContain('blockedReason')
    expect(PROTOCOL_SECTION).toContain('`waiting`')
  })

  it('stays small and leaves context/tool details to their own surfaces', () => {
    // The section carries the flow policies (no-focus opening with candidate
    // context plus round closing); the budget still forbids tool semantics
    // and window copy.
    expect([...PROTOCOL_SECTION].length).toBeLessThan(640)
    expect(PROTOCOL_SECTION).not.toContain('右侧甘特 tab')
    expect(PROTOCOL_SECTION).not.toContain('内容专用主会话')
    expect(PROTOCOL_SECTION).not.toContain('自动带上本会话 id')
  })
})

describe('prompt registration', () => {
  /** @returns {{ ctx: any, sections: any[], contexts: any[], effects: any[] }} */
  function fakeContext() {
    const sections = []
    const contexts = []
    const effects = []
    const ctx = {
      effect(fn, hint) {
        effects.push([fn, hint])
        return fn()
      },
      systemPrompt: {
        section: (section) => {
          sections.push(section)
          return () => {}
        },
        context: (context) => {
          contexts.push(context)
          return () => {}
        },
      },
    }
    return { ctx, sections, contexts, effects }
  }

  it('registers the static protocol section and the dynamic focus context', () => {
    const { ctx, sections, contexts, effects } = fakeContext()
    installPrompt(ctx, store)
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({ name: 'gantt:protocol', order: 700, interpolate: false })
    expect(sections[0].text).toBe(PROTOCOL_SECTION)
    expect(contexts).toHaveLength(1)
    expect(contexts[0]).toMatchObject({ name: 'gantt:focus', order: 530, interpolate: false })
    expect(effects.map(([, hint]) => hint)).toEqual(['gantt: task protocol section', 'gantt: focused task context'])
  })

  it('resolves the context text from the assembling conversation', () => {
    const { ctx, contexts } = fakeContext()
    const { task } = focusTask()
    installPrompt(ctx, store)
    const text = contexts[0].text
    expect(text({ agent: { session: { id: 'session-a' } } })).toContain(task.title)
    expect(text({})).toBe('')
    expect(text(undefined)).toBe('')
  })

  it('disposes both registrations with the plugin context', () => {
    const sectionDispose = vi.fn()
    const contextDispose = vi.fn()
    const ctx = {
      effect(fn) {
        return fn()
      },
      systemPrompt: {
        section: () => sectionDispose,
        context: () => contextDispose,
      },
      connection: { fetch: { register: () => {} } },
    }
    installPrompt(ctx, store)
    const disposers = [sectionDispose, contextDispose]
    expect(disposers.every(dispose => typeof dispose === 'function')).toBe(true)
  })
})

describe('focused task knowledge injection', () => {
  /** The rendered knowledge bullets, in order. */
  function knowledgeBullets(text) {
    const start = text.indexOf('## 相关任务知识')
    if (start === -1) return []
    return text.slice(start).split('\n').filter(line => line.startsWith('- ['))
  }

  it('adds no section when the store holds nothing for the focus', () => {
    focusTask()
    expect(renderFocusContext(store, 'session-a')).not.toContain('## 相关任务知识')
  })

  it('injects the entry linked to the focused task, with its task label and date', () => {
    const { task } = focusTask()
    saveKnowledge(store, { kind: 'lesson', title: 'Pull the rows first', content: 'The weekly table is the only source.', taskId: task.id })
    const text = renderFocusContext(store, 'session-a')
    expect(text).toContain('## 相关任务知识（随聚焦自动注入）')
    expect(text).toContain('与本轮无关时忽略')
    const bullets = knowledgeBullets(text)
    expect(bullets).toHaveLength(1)
    expect(bullets[0]).toContain('Pull the rows first')
    expect(bullets[0]).toContain(`任务 ${task.number}`)
    expect(bullets[0]).toMatch(/· \d{4}-\d{2}-\d{2}）$/)
    expect(text).toContain('The weekly table is the only source.')
  })

  it('orders the focused task before its ancestor, whatever the write order', () => {
    const { track, task } = focusTask()
    saveKnowledge(store, { title: 'Track lesson', content: 'Applies to the whole track.', taskId: track.id })
    saveKnowledge(store, { title: 'Focus lesson', content: 'Applies to this task.', taskId: task.id })
    const bullets = knowledgeBullets(renderFocusContext(store, 'session-a'))
    expect(bullets).toHaveLength(2)
    expect(bullets[0]).toContain('Focus lesson')
    expect(bullets[1]).toContain('Track lesson')
    expect(bullets[1]).toContain('任务 T1')
  })

  it('injects an unlinked entry sharing a tag with the chain and labels it', () => {
    const { task } = focusTask()
    store.update(task.id, { tags: ['deploy'] })
    saveKnowledge(store, { kind: 'note', title: 'Deploy window', content: 'Ship after 20:00.', tags: ['deploy'] })
    saveKnowledge(store, { kind: 'note', title: 'Unrelated note', content: 'Never shown.', tags: ['tax'] })
    saveKnowledge(store, { kind: 'note', title: 'Untagged note', content: 'Never shown either.' })
    const text = renderFocusContext(store, 'session-a')
    const bullets = knowledgeBullets(text)
    expect(bullets).toHaveLength(1)
    expect(bullets[0]).toContain('Deploy window')
    expect(bullets[0]).toContain('标签匹配')
    expect(text).not.toContain('Unrelated note')
    expect(text).not.toContain('Untagged note')
  })

  it('skips the tag scan when the chain carries no tags', () => {
    focusTask()
    saveKnowledge(store, { title: 'Tagged note', content: 'Hidden without a task tag.', tags: ['deploy'] })
    expect(renderFocusContext(store, 'session-a')).not.toContain('Tagged note')
  })

  it('caps the entries at five and keeps a long body inside the excerpt length', () => {
    const { task } = focusTask()
    for (let index = 0; index < 6; index += 1) {
      saveKnowledge(store, { title: `Lesson ${index}`, content: `Body ${index}`, taskId: task.id })
    }
    const bullets = knowledgeBullets(renderFocusContext(store, 'session-a'))
    expect(bullets).toHaveLength(5)
    expect(renderFocusContext(store, 'session-a')).not.toContain('Lesson 0')

    const long = 'x'.repeat(241)
    saveKnowledge(store, { title: 'Long lesson', content: long, taskId: task.id })
    const text = renderFocusContext(store, 'session-a')
    expect(text).toContain(`${'x'.repeat(240)}…`)
    expect(text).not.toContain(long)
  })

  it('stops adding entries once the block budget is spent', () => {
    const { task } = focusTask()
    for (let index = 0; index < 5; index += 1) {
      saveKnowledge(store, { title: `Bulk ${index}`, content: `${index}${'y'.repeat(239)}`, taskId: task.id })
    }
    const bullets = knowledgeBullets(renderFocusContext(store, 'session-a'))
    expect(bullets.length).toBeGreaterThan(0)
    expect(bullets.length).toBeLessThan(5)
  })

  it('keeps prompt assembly alive when the knowledge read fails', () => {
    const { task } = focusTask()
    const db = store.db
    saveKnowledge(store, { title: 'Hidden', content: 'Unreadable.', taskId: task.id })
    Object.defineProperty(store, 'db', {
      configurable: true,
      get: () => ({
        prepare: (sql) => {
          if (sql.includes('knowledge_entries')) throw new Error('knowledge read failed')
          return db.prepare(sql)
        },
      }),
    })
    const text = renderFocusContext(store, 'session-a')
    expect(text).toContain('## 当前聚焦任务（拆解对象）')
    expect(text).not.toContain('## 相关任务知识')
  })
})
