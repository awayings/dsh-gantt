import { describe, expect, it } from 'vitest'
import { memoryStore, expectGanttError } from '../helpers/gantt.js'

describe('blockedReason validation', () => {
  it('requires a reason whenever a write makes a task blocked', () => {
    const store = memoryStore()
    try {
      const message = 'a blocked task needs a blockedReason: what is it stuck on?'
      expectGanttError(() => store.create({ title: 'Stuck', status: 'blocked' }), message)
      expectGanttError(() => store.create({ title: 'Stuck', status: 'blocked', blockedReason: '   ' }), message)
      expectGanttError(() => store.create({ title: 'Stuck', status: 'blocked', blockedReason: 7 }), 'blockedReason must be a string')

      const reference = store.create({ title: 'Reference' })
      expectGanttError(() => store.createSibling(reference.id, { title: 'Sibling', status: 'blocked' }), message)

      const parent = store.create({ title: 'Parent' })
      expectGanttError(() => store.decompose(parent.id, [{ title: 'Child', status: 'blocked' }]), message)
      expect(store.getNode(parent.id).children).toHaveLength(0)
      expectGanttError(() => store.split(parent.id, [{ title: 'Child', status: 'blocked' }]), message)
      expect(store.getNode(parent.id).children).toHaveLength(0)

      const task = store.create({ title: 'Task' })
      expectGanttError(() => store.update(task.id, { status: 'blocked' }), message)
      expectGanttError(() => store.setStatus(task.id, 'blocked'), message)
      expect(store.getRow(task.id).status).toBe('todo')
    } finally {
      store.close()
    }
  })

  it('accepts a reason on every write path and trims it', () => {
    const store = memoryStore()
    try {
      const task = store.create({ title: 'Stuck', status: 'blocked', blockedReason: '  upstream API  ' })
      expect(task.blockedReason).toBe('upstream API')
      const reference = store.create({ title: 'Reference' })
      const sibling = store.createSibling(reference.id, { title: 'Sibling', status: 'blocked', blockedReason: 'deploy freeze' })
      expect(sibling.blockedReason).toBe('deploy freeze')
      const parent = store.create({ title: 'Parent' })
      const decomposed = store.decompose(parent.id, [{ title: 'Child', status: 'blocked', blockedReason: 'review' }])
      expect(decomposed.children[0].blockedReason).toBe('review')
      const splitParent = store.create({ title: 'Split parent' })
      const split = store.split(splitParent.id, [{ title: 'Split child', status: 'blocked', blockedReason: 'lawyer' }])
      expect(split.children[0].blockedReason).toBe('lawyer')
      const updated = store.update(task.id, { title: 'Stuck still' })
      expect(updated.blockedReason).toBe('upstream API')
    } finally {
      store.close()
    }
  })

  it('caps the reason at 500 characters', () => {
    const store = memoryStore()
    try {
      const reason = 'x'.repeat(500)
      expect(store.create({ title: 'Edge', status: 'blocked', blockedReason: reason }).blockedReason).toHaveLength(500)
      expectGanttError(
        () => store.create({ title: 'Too long', status: 'blocked', blockedReason: 'x'.repeat(501) }),
        'blockedReason must be at most 500 characters',
      )
    } finally {
      store.close()
    }
  })

  it('clears the reason when the task leaves blocked and drops it on non-blocked writes', () => {
    const store = memoryStore()
    try {
      const task = store.create({ title: 'Stuck', status: 'blocked', blockedReason: 'upstream API' })
      expect(store.update(task.id, { title: 'Still stuck' }).blockedReason).toBe('upstream API')
      const moved = store.update(task.id, { status: 'in_progress' })
      expect(moved.status).toBe('in_progress')
      expect(moved.blockedReason).toBe('')
      expect(store.create({ title: 'Plain', blockedReason: 'ignored' }).blockedReason).toBe('')
    } finally {
      store.close()
    }
  })

  it('keeps a legacy blocked row editable with an empty reason', () => {
    const store = memoryStore()
    try {
      const task = store.create({ title: 'Legacy', status: 'blocked', blockedReason: 'old' })
      // Simulate a row written before schema v13: status blocked, no reason.
      store.db.prepare("UPDATE tasks SET blocked_reason = '' WHERE id = ?").run(task.id)
      expect(store.getRow(task.id).blockedReason).toBe('')
      expect(store.update(task.id, { title: 'Legacy edited' }).blockedReason).toBe('')
      expect(store.update(task.id, { progress: 40 }).status).toBe('blocked')
      // Supplying a reason on a later blocked write fills it in.
      expect(store.update(task.id, { status: 'blocked', blockedReason: 'now known' }).blockedReason).toBe('now known')
    } finally {
      store.close()
    }
  })

  it('requires and clears the reason on the completion report path', () => {
    const store = memoryStore()
    try {
      const agent = store.registerAgent({ name: 'worker', type: 'ai-agent' })
      const task = store.create({ title: 'Reported' })
      expectGanttError(
        () => store.reportCompletion({ taskId: task.id, agentId: agent.id, report: 'blocked', status: 'blocked' }),
        'a blocked task needs a blockedReason: what is it stuck on?',
      )
      const blocked = store.reportCompletion({ taskId: task.id, agentId: agent.id, report: 'blocked', status: 'blocked', blockedReason: 'needs a decision' })
      expect(blocked.task.blockedReason).toBe('needs a decision')
      // A report that keeps the task blocked may omit the reason (grandfathered).
      expect(store.reportCompletion({ taskId: task.id, agentId: agent.id, report: 'still blocked', status: 'blocked' }).task.blockedReason).toBe('needs a decision')
      const done = store.reportCompletion({ taskId: task.id, agentId: agent.id, report: 'shipped' })
      expect(done.task.status).toBe('done')
      expect(done.task.blockedReason).toBe('')
    } finally {
      store.close()
    }
  })
})
