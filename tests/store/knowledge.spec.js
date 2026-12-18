import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { GanttStore, SCHEMA_VERSION } from '../../src/host/store.js'
import {
  KNOWLEDGE_KINDS,
  KNOWLEDGE_SUGGESTION_LIMIT,
  KNOWLEDGE_SUGGESTION_TTL_DAYS,
  MAX_QUERY_LIMIT,
  acceptKnowledgeSuggestion,
  discardKnowledgeSuggestion,
  knowledgeForFocus,
  listKnowledgeSuggestions,
  queryKnowledge,
  saveKnowledge,
  suggestKnowledge,
} from '../../src/host/store/knowledge.js'
import { expectGanttError, makeTempDir, removeTempDir } from '../helpers/gantt.js'

let store

beforeEach(() => {
  store = new GanttStore(':memory:')
})

afterEach(() => {
  store?.close()
  store = undefined
})

/** Save one entry through the facade under test. */
function save(input, origin) {
  return saveKnowledge(store, input, origin)
}

/** Seed one track (ref T1) with one child task (number 1.1). */
function seedTask() {
  const track = store.create({ title: 'Content platform', kind: 'track', ref: 'T1' })
  const task = store.create({ title: 'Collect data', parentId: track.id, doneWhen: 'Data ready' })
  return { track, task }
}

describe('saveKnowledge', () => {
  it('saves a fresh entry with defaults and provenance', () => {
    const entry = save({ title: ' 落点判定 ', content: '用户要 X，落在 1.8，因为口径一致' }, { sessionId: 'session-a', turn: 2 })
    expect(entry.id).not.toBe('')
    expect(entry.kind).toBe('lesson')
    expect(entry.title).toBe('落点判定')
    expect(entry.content).toBe('用户要 X，落在 1.8，因为口径一致')
    expect(entry.taskId).toBe(null)
    expect(entry.tags).toEqual([])
    expect(entry.sessionId).toBe('session-a')
    expect(entry.turn).toBe(2)
    expect(entry.createdAt).toBe(entry.updatedAt)
  })

  it('links a resolved task and normalizes kind and tags', () => {
    const { task } = seedTask()
    const entry = save({
      kind: 'feedback',
      title: '判定反馈',
      content: '这次落在采集任务下是对的',
      taskId: task.id,
      tags: ['dispatch', ' 归档 ', 'dispatch'],
    })
    expect(entry.kind).toBe('feedback')
    expect(entry.taskId).toBe(task.id)
    expect(entry.tags).toEqual(['dispatch', '归档'])
  })

  it('replaces an existing entry by id and keeps its created timestamp', () => {
    const first = save({ title: 'A', content: 'B' })
    const second = save({ id: first.id, kind: 'note', title: 'C', content: 'D', tags: ['x'] })
    expect(second.id).toBe(first.id)
    expect(second.createdAt).toBe(first.createdAt)
    expect(second.title).toBe('C')
    expect(second.kind).toBe('note')
    expect(queryKnowledge(store, {})).toHaveLength(1)
  })

  it('treats a blank or non-string id as a fresh entry', () => {
    expect(save({ id: '   ', title: 'A', content: 'B' }).id).not.toBe('')
    expect(save({ id: 5, title: 'A2', content: 'B2' }).id).not.toBe('')
    expect(queryKnowledge(store, {})).toHaveLength(2)
  })

  it('rejects an unknown replace id', () => {
    expectGanttError(() => save({ id: 'missing', title: 'A', content: 'B' }), 'knowledge missing was not found', 404)
  })

  it('rejects hostile titles, content, and kinds', () => {
    expectGanttError(() => save({ title: 5, content: 'B' }), 'title is required')
    expectGanttError(() => save({ title: '   ', content: 'B' }), 'title must not be empty')
    expectGanttError(() => save({ title: 'あ'.repeat(201), content: 'B' }), 'title must be at most 200 characters')
    expectGanttError(() => save({ title: 'A' }), 'content is required')
    expectGanttError(() => save({ title: 'A', content: 5 }), 'content is required')
    expectGanttError(() => save({ title: 'A', content: '   ' }), 'content must not be empty')
    expectGanttError(() => save({ title: 'A', content: 'あ'.repeat(4001) }), 'content must be at most 4000 characters')
    expectGanttError(() => save({ title: 'A', content: 'B', kind: 'bad' }), 'kind must be one of lesson, feedback, note')
  })

  it('rejects an unknown or non-string linked task', () => {
    expectGanttError(() => save({ title: 'A', content: 'B', taskId: 'missing' }), 'task missing was not found', 404)
    expectGanttError(() => save({ title: 'A', content: 'B', taskId: 5 }), 'taskId must be a string')
    expect(save({ title: 'A', content: 'B', taskId: '' }).taskId).toBe(null)
  })

  it('rejects hostile tags', () => {
    expectGanttError(() => save({ title: 'A', content: 'B', tags: 5 }), 'tags must be an array')
    expectGanttError(() => save({ title: 'A', content: 'B', tags: [5] }), 'tags[0] must be a string')
    expectGanttError(() => save({ title: 'A', content: 'B', tags: [''] }), 'tags[0] must not be empty')
    expectGanttError(() => save({ title: 'A', content: 'B', tags: ['x'.repeat(41)] }), 'tags[0] must be at most 40 characters')
    expectGanttError(() => save({ title: 'A', content: 'B', tags: Array.from({ length: 21 }, () => 'x') }), 'tags must have at most 20 entries')
  })

  it('stores empty provenance without a conversation or a turn', () => {
    expect(save({ title: 'A', content: 'B' })).toMatchObject({ sessionId: '', turn: null })
    expect(save({ title: 'C', content: 'D' }, { sessionId: 's', turn: 'x' })).toMatchObject({ sessionId: 's', turn: null })
  })
})

describe('knowledge suggestions', () => {
  it('queues a suggestion without writing knowledge_entries', () => {
    const { task } = seedTask()
    const result = suggestKnowledge(store, {
      kind: 'feedback',
      title: ' 判定反馈 ',
      content: '落在采集任务下',
      taskId: task.id,
      tags: ['归档'],
    }, { sessionId: 'session-a', turn: 3 }, new Date('2026-12-18T00:00:00.000Z'))
    expect(result.deduped).toBe(false)
    expect(result.pendingCount).toBe(1)
    expect(result.pruned).toBe(0)
    expect(result.suggestion).toMatchObject({
      kind: 'feedback',
      title: '判定反馈',
      content: '落在采集任务下',
      taskId: task.id,
      tags: ['归档'],
      sessionId: 'session-a',
      turn: 3,
      expiresAt: '2027-01-01T00:00:00.000Z',
    })
    expect(queryKnowledge(store, {})).toEqual([])
    expect(listKnowledgeSuggestions(store, { now: new Date('2026-12-18T00:00:00.000Z') }).suggestions)
      .toEqual([result.suggestion])
  })

  it('refreshes an identical pending suggestion instead of duplicating it', () => {
    const now = new Date('2026-12-18T00:00:00.000Z')
    const first = suggestKnowledge(store, { title: 'A', content: 'B' }, undefined, now)
    const second = suggestKnowledge(store, { title: 'A', content: 'B' }, undefined, new Date('2026-12-20T00:00:00.000Z'))
    expect(second.deduped).toBe(true)
    expect(second.suggestion.id).toBe(first.suggestion.id)
    expect(second.suggestion.expiresAt).toBe('2027-01-03T00:00:00.000Z')
    expect(listKnowledgeSuggestions(store).pendingCount).toBe(1)
  })

  it('expires pending suggestions after the TTL', () => {
    const now = new Date('2026-12-18T00:00:00.000Z')
    suggestKnowledge(store, { title: 'A', content: 'B' }, undefined, now)
    const later = new Date(now.getTime() + (KNOWLEDGE_SUGGESTION_TTL_DAYS + 1) * 24 * 60 * 60 * 1000)
    const result = listKnowledgeSuggestions(store, { now: later })
    expect(result.suggestions).toEqual([])
    expect(result.pruned).toBe(1)
  })

  it('evicts the oldest pending rows beyond the cap', () => {
    const base = Date.UTC(2026, 11, 1)
    for (let index = 1; index <= KNOWLEDGE_SUGGESTION_LIMIT + 3; index += 1) {
      suggestKnowledge(store, { title: `T${index}`, content: 'C' }, undefined, new Date(base + index * 1000))
    }
    const result = listKnowledgeSuggestions(store, { now: new Date(base + 1_000_000) })
    expect(result.pendingCount).toBe(KNOWLEDGE_SUGGESTION_LIMIT)
    expect(result.suggestions[0].title).toBe(`T${KNOWLEDGE_SUGGESTION_LIMIT + 3}`)
    expect(result.suggestions.some(entry => entry.title === 'T1')).toBe(false)
  })

  it('accepts a suggestion into knowledge_entries and removes it from the queue', () => {
    const { task } = seedTask()
    const queued = suggestKnowledge(store, {
      kind: 'note',
      title: 'A',
      content: 'B',
      taskId: task.id,
      tags: ['x'],
    }, { sessionId: 'session-a', turn: 2 }, new Date('2026-12-18T00:00:00.000Z'))
    const entry = acceptKnowledgeSuggestion(store, queued.suggestion.id, new Date('2026-12-19T00:00:00.000Z'))
    expect(entry).toMatchObject({
      id: queued.suggestion.id,
      kind: 'note',
      title: 'A',
      taskId: task.id,
      tags: ['x'],
      sessionId: 'session-a',
      turn: 2,
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z',
    })
    expect(listKnowledgeSuggestions(store).suggestions).toEqual([])
    expect(queryKnowledge(store, {})).toEqual([entry])
  })

  it('rejects and removes an expired suggestion on accept', () => {
    const queued = suggestKnowledge(store, { title: 'A', content: 'B' }, undefined, new Date('2026-12-18T00:00:00.000Z'))
    const later = new Date('2027-01-02T00:00:00.000Z')
    expectGanttError(() => acceptKnowledgeSuggestion(store, queued.suggestion.id, later), `knowledge suggestion ${queued.suggestion.id} expired`, 409)
    expect(listKnowledgeSuggestions(store, { now: later }).pendingCount).toBe(0)
    expect(queryKnowledge(store, {})).toEqual([])
  })

  it('discards a suggestion without touching knowledge_entries', () => {
    const queued = suggestKnowledge(store, { title: 'A', content: 'B' })
    expect(discardKnowledgeSuggestion(store, queued.suggestion.id)).toMatchObject({ title: 'A' })
    expect(listKnowledgeSuggestions(store).suggestions).toEqual([])
    expect(queryKnowledge(store, {})).toEqual([])
  })

  it('rejects missing or invalid suggestion ids', () => {
    expectGanttError(() => acceptKnowledgeSuggestion(store, ''), 'id is required')
    expectGanttError(() => acceptKnowledgeSuggestion(store, 'missing'), 'knowledge suggestion missing was not found', 404)
    expectGanttError(() => discardKnowledgeSuggestion(store, 'missing'), 'knowledge suggestion missing was not found', 404)
  })

  it('unlinks a pending suggestion when its task is deleted', () => {
    const { task } = seedTask()
    suggestKnowledge(store, { title: 'A', content: 'B', taskId: task.id })
    store.delete(task.id)
    expect(listKnowledgeSuggestions(store).suggestions[0].taskId).toBe(null)
  })

  it('rejects hostile suggestion input through the shared validators', () => {
    expectGanttError(() => suggestKnowledge(store, /** @type {any} */ ({ content: 'B' })), 'title is required')
    expectGanttError(() => suggestKnowledge(store, /** @type {any} */ ({ title: 'A' })), 'content is required')
    expectGanttError(() => suggestKnowledge(store, { title: 'A', content: 'B', kind: 'bad' }), 'kind must be one of lesson, feedback, note')
    expectGanttError(() => suggestKnowledge(store, { title: 'A', content: 'B', taskId: 'missing' }), 'task missing was not found', 404)
    expectGanttError(() => suggestKnowledge(store, { title: 'A', content: 'B', tags: [''] }), 'tags[0] must not be empty')
  })
})

describe('queryKnowledge', () => {
  it('matches a keyword over title and content case-insensitively', () => {
    save({ title: '资金流 model', content: '判定按流速' })
    save({ title: '其他', content: '资金流出现在正文' })
    save({ title: '无关', content: '无关内容' })
    expect(queryKnowledge(store, { query: '资金流' })).toHaveLength(2)
    expect(queryKnowledge(store, { query: 'MODEL' })).toHaveLength(1)
    expect(queryKnowledge(store, { query: null })).toHaveLength(3)
  })

  it('escapes LIKE wildcards inside a keyword', () => {
    save({ title: '100% done', content: 'B' })
    save({ title: 'a_b', content: 'B' })
    save({ title: 'plain', content: 'B' })
    expect(queryKnowledge(store, { query: '100%' })).toHaveLength(1)
    expect(queryKnowledge(store, { query: 'a_b' })).toHaveLength(1)
    expect(queryKnowledge(store, { query: '%' })).toHaveLength(1)
    expect(queryKnowledge(store, { query: '_' })).toHaveLength(1)
  })

  it('filters by task, kind, and exact tag', () => {
    const { track, task } = seedTask()
    const other = store.create({ title: 'Other', parentId: track.id })
    save({ kind: 'feedback', title: 'F1', content: 'C', taskId: task.id, tags: ['归档'] })
    save({ kind: 'lesson', title: 'L1', content: 'C', taskId: other.id, tags: ['x'] })
    save({ kind: 'note', title: 'N1', content: 'C', taskId: task.id })
    expect(queryKnowledge(store, { taskId: task.id })).toHaveLength(2)
    expect(queryKnowledge(store, { taskId: task.id, kind: 'note' }).map(entry => entry.title)).toEqual(['N1'])
    expect(queryKnowledge(store, { tag: '归档' }).map(entry => entry.title)).toEqual(['F1'])
    expect(queryKnowledge(store, { tag: '档' })).toHaveLength(0)
    expect(queryKnowledge(store, { tag: null, kind: null, taskId: null })).toHaveLength(3)
  })

  it('returns the newest entries first within the limit', () => {
    for (let index = 1; index <= 10; index += 1) save({ title: `T${index}`, content: 'C' })
    const recent = queryKnowledge(store, {})
    expect(recent).toHaveLength(8)
    expect(recent[0].title).toBe('T10')
    expect(queryKnowledge(store, { limit: 3 }).map(entry => entry.title)).toEqual(['T10', 'T9', 'T8'])
    expect(queryKnowledge(store, { limit: MAX_QUERY_LIMIT })).toHaveLength(10)
    expect(queryKnowledge(store, { limit: null })).toHaveLength(8)
  })

  it('rejects hostile filters', () => {
    expectGanttError(() => queryKnowledge(store, { query: 5 }), 'query must be a string')
    expectGanttError(() => queryKnowledge(store, { taskId: 5 }), 'taskId must be a string')
    expectGanttError(() => queryKnowledge(store, { taskId: 'missing' }), 'task missing was not found', 404)
    expectGanttError(() => queryKnowledge(store, { kind: 'bad' }), 'kind must be one of lesson, feedback, note')
    expectGanttError(() => queryKnowledge(store, { tag: 5 }), 'tag must be a string')
    expectGanttError(() => queryKnowledge(store, { tag: '' }), 'tag must not be empty')
    expectGanttError(() => queryKnowledge(store, { limit: 0 }), 'limit must be an integer between 1 and 50')
    expectGanttError(() => queryKnowledge(store, { limit: MAX_QUERY_LIMIT + 1 }), 'limit must be an integer between 1 and 50')
    expectGanttError(() => queryKnowledge(store, { limit: 1.5 }), 'limit must be an integer between 1 and 50')
    expectGanttError(() => queryKnowledge(store, { limit: '3' }), 'limit must be an integer between 1 and 50')
  })

  it('unlinks entries when their task is deleted instead of dropping them', () => {
    const { task } = seedTask()
    save({ title: 'L', content: 'C', taskId: task.id })
    store.delete(task.id)
    const entries = queryKnowledge(store, {})
    expect(entries).toHaveLength(1)
    expect(entries[0].taskId).toBe(null)
  })
})

describe('knowledge schema migration', () => {
  it('recreates the knowledge table when upgrading a v9 database', () => {
    const dir = makeTempDir('dsh-gantt-knowledge-')
    const file = path.join(dir, 'tasks.db')
    try {
      const store = new GanttStore(file)
      store.close()
      const raw = new DatabaseSync(file)
      raw.exec('PRAGMA foreign_keys = OFF')
      raw.exec('DROP TABLE knowledge_entries')
      raw.exec('PRAGMA user_version = 9')
      raw.close()
      const upgraded = new GanttStore(file)
      expect(/** @type {{ user_version: number }} */ (upgraded.db.prepare('PRAGMA user_version').get()).user_version).toBe(SCHEMA_VERSION)
      const entry = saveKnowledge(upgraded, { title: 'A', content: 'B' })
      expect(upgraded.db.prepare('SELECT COUNT(*) AS count FROM knowledge_entries').get()).toEqual({ count: 1 })
      expect(entry.title).toBe('A')
      upgraded.close()
    } finally {
      removeTempDir(dir)
    }
  })

  it('exposes the three entry kinds', () => {
    expect(KNOWLEDGE_KINDS).toEqual(['lesson', 'feedback', 'note'])
  })
})

describe('knowledgeForFocus', () => {
  it('reads the nearest task first, then a tag match, never twice', () => {
    const { track, task } = seedTask()
    save({ title: 'Track lesson', content: 'Track scope.', taskId: track.id, tags: ['deploy'] })
    save({ title: 'Focus lesson', content: 'Task scope.', taskId: task.id, tags: ['deploy'] })
    save({ title: 'Tag only', content: 'Tag scope.', tags: ['deploy'] })
    save({ title: 'Other tag', content: 'Other scope.', tags: ['tax'] })
    const entries = knowledgeForFocus(store, { taskIds: [task.id, track.id], tags: ['deploy'], limit: 8 })
    expect(entries.map(entry => entry.title)).toEqual(['Focus lesson', 'Track lesson', 'Tag only'])
  })

  it('stops at the limit before scanning by tag', () => {
    const { track, task } = seedTask()
    save({ title: 'Track lesson', content: 'Track scope.', taskId: track.id })
    save({ title: 'Focus lesson', content: 'Task scope.', taskId: task.id })
    save({ title: 'Tag only', content: 'Tag scope.', tags: ['deploy'] })
    const entries = knowledgeForFocus(store, { taskIds: [task.id, track.id], tags: ['deploy'], limit: 1 })
    expect(entries.map(entry => entry.title)).toEqual(['Focus lesson'])
  })

  it('never scans by tag when the chain carries none', () => {
    const { task } = seedTask()
    save({ title: 'Tag only', content: 'Tag scope.', tags: ['deploy'] })
    expect(knowledgeForFocus(store, { taskIds: [task.id], limit: 8 })).toEqual([])
  })

  it('fills the remaining slots from tag matches and stops at the limit', () => {
    const { task } = seedTask()
    save({ title: 'First tag', content: 'A.', tags: ['deploy'] })
    save({ title: 'Second tag', content: 'B.', tags: ['deploy'] })
    save({ title: 'Third tag', content: 'C.', tags: ['deploy'] })
    const entries = knowledgeForFocus(store, { taskIds: [task.id], tags: ['deploy'], limit: 2 })
    expect(entries.map(entry => entry.title)).toEqual(['Third tag', 'Second tag'])
  })
})
