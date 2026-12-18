import { afterEach, describe, expect, it } from 'vitest'
import { KNOWLEDGE_TOOL_NAMES } from '../../src/host/knowledge.js'
import { GanttStore } from '../../src/host/store.js'
import { knowledgeSuggestionsRoute } from '../../src/host/routes/knowledge.js'
import { ROUTES, bootPlugin, disposeAll, invoke } from '../helpers/host.js'

let boot
/** @type {any[]} */
let tools

function start() {
  tools = []
  boot = bootPlugin({ services: { tools: { register: (definition) => { tools.push(definition); return () => {} } } } })
  return boot
}

afterEach(() => {
  if (boot) disposeAll(boot.disposers)
  boot = undefined
})

/** Exec carrying an ordinary conversation id and current turn. */
function exec() {
  return {
    agent: {
      session: {
        id: 'session-a',
        header: { agentPreset: 'standard' },
        snapshotEvents: () => [{ type: 'turn/start', data: { turn: 2 } }],
      },
    },
  }
}

/** Create one task through the HTTP surface and return it. */
async function createTask(routes, title = 'Task') {
  const result = await invoke(routes, ROUTES.tasks, { title })
  expect(result.status).toBe(201)
  return result.payload.task
}

/** Queue one suggestion with the ordinary-session tool. */
async function suggest(title, taskId) {
  const definition = tools.find(entry => entry.name === KNOWLEDGE_TOOL_NAMES.suggest)
  if (definition === undefined) throw new Error('suggest tool missing')
  await definition.execute({ title, content: 'Body', taskId }, exec())
}

describe('knowledge suggestion routes', () => {
  it('lists pending suggestions with their task label and queue limits', async () => {
    const { routes } = start()
    const task = await createTask(routes)
    await suggest('Lesson', task.id)
    const result = await invoke(routes, ROUTES.knowledgeSuggestions)
    expect(result.status).toBe(200)
    expect(result.payload).toMatchObject({
      ok: true,
      pendingCount: 1,
      pruned: 0,
      limit: 20,
      ttlDays: 14,
    })
    expect(result.payload.suggestions).toHaveLength(1)
    expect(result.payload.suggestions[0]).toMatchObject({
      title: 'Lesson',
      content: 'Body',
      tags: [],
      task: { id: task.id, label: '1', title: 'Task' },
    })
  })

  it('lists an unlinked suggestion and a task with an external ref', async () => {
    const { routes } = start()
    const track = await invoke(routes, ROUTES.tasks, { title: 'Track', kind: 'track', ref: 'T1' })
    await suggest('Unlinked')
    await suggest('Referenced', track.payload.task.id)
    const result = await invoke(routes, ROUTES.knowledgeSuggestions)
    const byTitle = Object.fromEntries(result.payload.suggestions.map(entry => [entry.title, entry.task]))
    expect(byTitle.Unlinked).toBeNull()
    expect(byTitle.Referenced).toEqual({ id: track.payload.task.id, label: 'T1', title: 'Track' })
  })

  it('renders a dangling task link as unlinked', async () => {
    const store = new GanttStore(':memory:')
    try {
      store.db.exec('PRAGMA foreign_keys = OFF')
      store.db.prepare(
        'INSERT INTO knowledge_suggestions (id, kind, title, content, task_id, tags, session_id, turn, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run('dangling', 'lesson', 'Dangling', 'Body', 'missing-task', '[]', '', null, '2026-12-18T00:00:00.000Z', '2099-01-01T00:00:00.000Z')
      const response = await knowledgeSuggestionsRoute.fetch(
        new Request('http://localhost/api/gantt/knowledge/suggestions'),
        {
          store,
          endpoints: [],
          get: () => undefined,
          titles: { resolve: async () => new Map() },
        },
      )
      const payload = await response.json()
      expect(payload.suggestions[0]).toMatchObject({ id: 'dangling', task: null })
    } finally {
      store.close()
    }
  })

  it('accepts a suggestion into the confirmed store', async () => {
    const { routes } = start()
    await suggest('Lesson')
    const listed = await invoke(routes, ROUTES.knowledgeSuggestions)
    const id = listed.payload.suggestions[0].id
    const result = await invoke(routes, ROUTES.acceptKnowledgeSuggestion, { id })
    expect(result.status).toBe(200)
    expect(result.payload.ok).toBe(true)
    expect(result.payload.entry).toMatchObject({ id, title: 'Lesson' })
    const after = await invoke(routes, ROUTES.knowledgeSuggestions)
    expect(after.payload.suggestions).toEqual([])
  })

  it('discards a suggestion without confirming it', async () => {
    const { routes } = start()
    await suggest('Lesson')
    const listed = await invoke(routes, ROUTES.knowledgeSuggestions)
    const id = listed.payload.suggestions[0].id
    const result = await invoke(routes, ROUTES.discardKnowledgeSuggestion, { id })
    expect(result.status).toBe(200)
    expect(result.payload).toEqual({ ok: true, discarded: id })
    const after = await invoke(routes, ROUTES.knowledgeSuggestions)
    expect(after.payload.suggestions).toEqual([])
  })

  it('maps missing ids to 400 and unknown suggestions to 404', async () => {
    const { routes } = start()
    const missing = await invoke(routes, ROUTES.acceptKnowledgeSuggestion, {})
    expect(missing.status).toBe(400)
    expect(missing.payload.error).toBe('id is required')
    const unknown = await invoke(routes, ROUTES.discardKnowledgeSuggestion, { id: 'missing' })
    expect(unknown.status).toBe(404)
    expect(unknown.payload.error).toBe('knowledge suggestion missing was not found')
  })

  it('rejects malformed bodies', async () => {
    const { routes } = start()
    const malformed = await invoke(routes, ROUTES.acceptKnowledgeSuggestion, '{')
    expect(malformed.status).toBe(400)
    expect(malformed.payload.error).toBe('request body must be valid JSON')
  })
})
