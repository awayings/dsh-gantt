import { describe, expect, it } from 'vitest'
import { buildTree, deriveSummaryStatus, summarize } from '../../src/host/store.js'
import { statusFromProgress, defaultProgress } from '../../src/host/store/tasks.js'
import { STATUSES } from '../../src/shared/vocabulary.js'
import { computeDailyBrief } from '../../src/host/daily.js'
import { renderTreeOverview } from '../../src/host/tree/overview.js'
import { renderFocusDetail } from '../../src/host/tree/chain.js'
import { makeRows, memoryStore } from '../helpers/gantt.js'

describe('waiting vocabulary', () => {
  it('is part of the shared status list, between in_progress and blocked', () => {
    expect(STATUSES).toEqual(['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'])
  })

  it('defaults to 100 progress and survives a progress-only write', () => {
    expect(defaultProgress('waiting')).toBe(100)
    expect(defaultProgress('waiting', 40)).toBe(100)
    expect(statusFromProgress(100, 'waiting')).toBe('waiting')
    expect(statusFromProgress(80, 'waiting')).toBe('in_progress')
    expect(statusFromProgress(0, 'waiting')).toBe('in_progress')
    // Every other mapping is unchanged.
    expect(statusFromProgress(100, 'in_progress')).toBe('done')
    expect(statusFromProgress(0, 'todo')).toBe('todo')
    expect(statusFromProgress(40, 'blocked')).toBe('blocked')
  })

  it('stores a waiting task with full progress and keeps it through a progress-only write', () => {
    const store = memoryStore()
    try {
      const task = store.create({ title: 'Await verification', status: 'waiting' })
      expect(task.status).toBe('waiting')
      expect(task.progress).toBe(100)
      expect(store.update(task.id, { progress: 100 }).status).toBe('waiting')
      expect(store.update(task.id, { progress: 60 }).status).toBe('in_progress')
      const again = store.update(task.id, { status: 'waiting' })
      expect(again.progress).toBe(100)
    } finally {
      store.close()
    }
  })

  it('counts waiting in stats but never as overdue', () => {
    const tree = buildTree(makeRows(
      { id: 'root', title: 'Root', status: 'in_progress', endDate: '2999-01-01' },
      { id: 'waiter', parentId: 'root', title: 'Waiter', sortOrder: 0, status: 'waiting', progress: 100, endDate: '2000-01-01' },
      { id: 'late', parentId: 'root', title: 'Late', sortOrder: 1, status: 'todo', endDate: '2000-01-01' },
      { id: 'future', parentId: 'root', title: 'Future', sortOrder: 2, status: 'todo', endDate: '2999-01-01' },
      { id: 'dropped', parentId: 'root', title: 'Dropped', sortOrder: 3, status: 'cancelled', endDate: '2000-01-01' },
    ))
    const stats = summarize(tree)
    expect(stats.waiting).toBe(1)
    expect(stats.overdue).toBe(1)
    // The completion ratio stays done/active, so a waiter neither inflates nor
    // deflates it.
    expect(stats.progress).toBe(0)
  })
})

describe('waiting rollups', () => {
  it('reads waiting only when every unfinished active child waits', () => {
    expect(deriveSummaryStatus([{ status: 'done' }, { status: 'waiting' }], 100)).toBe('waiting')
    expect(deriveSummaryStatus([{ status: 'waiting' }, { status: 'waiting' }], 100)).toBe('waiting')
    expect(deriveSummaryStatus([{ status: 'waiting' }, { status: 'todo' }], 50)).toBe('in_progress')
    expect(deriveSummaryStatus([{ status: 'blocked' }, { status: 'waiting' }], 50)).toBe('blocked')
    expect(deriveSummaryStatus([{ status: 'in_progress' }, { status: 'waiting' }], 75)).toBe('in_progress')
    expect(deriveSummaryStatus([{ status: 'waiting' }, { status: 'cancelled' }], 100)).toBe('waiting')
  })

  it('inserts waiting into the tracker-state branch', () => {
    expect(deriveSummaryStatus([{ status: 'waiting' }], 100, '未开始')).toBe('waiting')
    expect(deriveSummaryStatus([{ status: 'waiting' }], 100, '进行')).toBe('in_progress')
    expect(deriveSummaryStatus([{ status: 'waiting' }, { status: 'todo' }], 50, '未开始')).toBe('todo')
  })

  it('rolls a parent up to waiting through the store', () => {
    const store = memoryStore()
    try {
      const parent = store.create({ title: 'Parent' })
      store.create({ title: 'Done', parentId: parent.id, status: 'done' })
      store.create({ title: 'Waiter', parentId: parent.id, status: 'waiting' })
      const node = store.getNode(parent.id)
      expect(node.status).toBe('waiting')
      expect(node.progress).toBe(100)
    } finally {
      store.close()
    }
  })
})

describe('blockedBy derivation', () => {
  it('points a blocked leaf at itself and a rolled-up branch at the blocking leaf', () => {
    const tree = buildTree(makeRows(
      { id: 'root', title: 'Root', endDate: '2999-01-01' },
      { id: 'branch', parentId: 'root', title: 'Branch', sortOrder: 0, endDate: '2999-01-01' },
      { id: 'leaf', parentId: 'branch', title: 'Leaf', sortOrder: 0, status: 'blocked', blockedReason: 'waiting on ops', endDate: '2999-01-01' },
      { id: 'free', parentId: 'root', title: 'Free', sortOrder: 1, endDate: '2999-01-01' },
    ))
    const root = tree[0]
    const branch = root.children[0]
    const leaf = branch.children[0]
    expect(leaf.blockedBy).toEqual({ id: 'leaf', number: '1.1.1', title: 'Leaf', reason: 'waiting on ops' })
    expect(branch.blockedBy).toEqual(leaf.blockedBy)
    expect(root.blockedBy).toEqual(leaf.blockedBy)
    expect(root.children[1].blockedBy).toBeNull()
  })

  it('carries no blockedBy when a tracker state keeps the parent in progress', () => {
    const tree = buildTree(makeRows(
      { id: 'track', title: 'Track', kind: 'track', state: '进行', endDate: '2999-01-01' },
      { id: 'stuck', parentId: 'track', title: 'Stuck', sortOrder: 0, status: 'blocked', blockedReason: 'x', endDate: '2999-01-01' },
    ))
    expect(tree[0].status).toBe('in_progress')
    expect(tree[0].blockedBy).toBeNull()
  })
})

describe('waiting is not actionable', () => {
  it('stays out of the ready list and the brief pending tally', () => {
    const store = memoryStore()
    try {
      const track = store.create({ title: 'Track', kind: 'track' })
      const waiter = store.create({ title: 'Waiter', parentId: track.id, status: 'waiting' })
      const todo = store.create({ title: 'Todo', parentId: track.id })
      const ready = store.readyTasks({ tag: 'todo' }).tasks.map(task => task.id)
      expect(ready).toEqual([todo.id])
      expect(ready).not.toContain(waiter.id)
      const brief = store.snapshot().brief
      expect(brief.pending).toBe(1)
      expect(brief.frontier.map(entry => entry.id)).toEqual([todo.id])
    } finally {
      store.close()
    }
  })

  it('never becomes a daily-brief pick', () => {
    const store = memoryStore()
    try {
      store.create({ title: 'Track', kind: 'track' })
      const track = store.tree()[0]
      store.create({ title: 'Waiter', parentId: track.id, status: 'waiting' })
      const report = computeDailyBrief({
        date: '2026-12-11',
        generatedAt: 'now',
        dayKind: 'workday',
        tree: store.tree(),
        blocks: [],
      })
      expect(report.items).toEqual([])
    } finally {
      store.close()
    }
  })
})

describe('waiting in rendered surfaces', () => {
  it('excludes waiting from the overview overdue tally and names the blocker', () => {
    const tree = buildTree(makeRows(
      { id: 'root', title: 'Root', endDate: '2999-01-01' },
      { id: 'waiter', parentId: 'root', title: 'Waiter', sortOrder: 0, status: 'waiting', endDate: '2000-01-01' },
      { id: 'stuck', parentId: 'root', title: 'Stuck', sortOrder: 1, status: 'blocked', blockedReason: 'waiting on ops', endDate: '2999-01-01' },
    ))
    const markdown = renderTreeOverview(tree, null, 1, '2026-12-11')
    expect(markdown).toContain('卡在 1.2：Stuck（waiting on ops）')
    expect(markdown).not.toContain('逾期')
  })

  it('renders 卡在 in the context document and the overview', () => {
    const store = memoryStore()
    try {
      const root = store.create({ title: 'Root' })
      const branch = store.create({ title: 'Branch', parentId: root.id })
      store.create({ title: 'Leaf', parentId: branch.id, status: 'blocked', blockedReason: 'needs a decision' })
      expect(store.treeOverview().markdown).toContain('卡在 1.1.1：Leaf（needs a decision）')
      expect(store.contextDocument().markdown).toContain('卡在 1.1.1：Leaf（needs a decision）')
      const tree = store.tree()
      expect(renderFocusDetail(tree, tree[0].children[0].children[0])).toContain('- 卡在 1.1.1：Leaf（needs a decision）')
      expect(store.taskContext(store.getRow(store.listRows().find(row => row.title === 'Leaf').id).id).markdown)
        .toContain('- 卡在 1.1.1：Leaf（needs a decision）')
    } finally {
      store.close()
    }
  })
})

describe('tracker materialization', () => {
  it('maps 等验证 and 待验证 to waiting with full progress', () => {
    const store = memoryStore()
    try {
      store.syncTrackerTree(
        [{ id: '1', name: 'Track', lane: '', state: '进行', sortOrder: 0 }],
        [
          { id: '1.1', trackId: '1', title: 'Awaiting', state: '等验证' },
          { id: '1.2', trackId: '1', title: 'Also awaiting', state: '待验证' },
        ],
      )
      const rows = store.listRows()
      const awaiting = rows.filter(row => row.title === 'Awaiting' || row.title === 'Also awaiting')
      expect(awaiting.map(row => [row.state, row.status, row.progress])).toEqual([
        ['等验证', 'waiting', 100],
        ['等验证', 'waiting', 100],
      ])
    } finally {
      store.close()
    }
  })

  it('keeps the stored blockedReason across a re-import', () => {
    const store = memoryStore()
    try {
      const tracks = [{ id: '1', name: 'Track', lane: '', state: '进行', sortOrder: 0 }]
      const nodes = [{ id: '1.1', trackId: '1', title: 'Node', state: '卡住' }]
      store.syncTrackerTree(tracks, nodes)
      const row = store.listRows().find(item => item.title === 'Node')
      store.update(row.id, { blockedReason: 'upstream froze' })
      store.syncTrackerTree(tracks, nodes)
      expect(store.getRow(row.id).blockedReason).toBe('upstream froze')
      expect(store.getRow(row.id).status).toBe('blocked')
    } finally {
      store.close()
    }
  })
})
