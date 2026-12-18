// One-shot handoff between the conversation-sidebar task tree and the Gantt
// page: navigation, the pending request snapshot, and clearing it on consume.
import { describe, expect, it } from 'vitest'
import {
  canOpenTaskDetail,
  clearTaskDetail,
  openTaskDetail,
  subscribeTaskDetail,
  taskDetailSnapshot,
} from '../../src/client/task-detail.js'

function layoutCtx(panels) {
  return {
    get: name => (name === 'layout'
      ? { selectPanel: panelId => panels.push(panelId) }
      : undefined),
  }
}

describe('task detail handoff', () => {
  it('selects the Gantt page and publishes one request for the page to consume', () => {
    const panels = []
    let changes = 0
    const unsubscribe = subscribeTaskDetail(() => {
      changes += 1
    })

    expect(canOpenTaskDetail(layoutCtx(panels))).toBe(true)
    expect(openTaskDetail(layoutCtx(panels), 'n1')).toBe(true)
    const request = taskDetailSnapshot()
    if (request === null) throw new Error('the request was not published')
    expect(panels).toEqual(['gantt'])
    expect(request.taskId).toBe('n1')
    expect(changes).toBe(1)

    clearTaskDetail(request.revision - 1)
    expect(taskDetailSnapshot()).toBe(request)
    clearTaskDetail(request.revision)
    expect(taskDetailSnapshot()).toBeNull()
    expect(changes).toBe(2)
    unsubscribe()
  })

  it('refuses missing layouts, empty ids, and navigation failures without leaving a request', () => {
    expect(canOpenTaskDetail(null)).toBe(false)
    expect(openTaskDetail(null, 'n1')).toBe(false)
    expect(openTaskDetail(layoutCtx([]), '')).toBe(false)
    const broken = {
      get: name => (name === 'layout'
        ? { selectPanel: () => { throw new Error('the Gantt page is not registered') } }
        : undefined),
    }
    expect(openTaskDetail(broken, 'n1')).toBe(false)
    expect(taskDetailSnapshot()).toBeNull()
  })
})
