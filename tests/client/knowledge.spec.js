// Dialog behavior of the knowledge suggestion review surface: listing,
// confirming, discarding, empty, loading, and failure states.
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import {
  buttonByText,
  click,
  deferred,
  dialogTitle,
  flush,
  installFetch,
  jsonResponse,
  mount,
  requestBody,
  setupApp,
  unmountAll,
} from './harness.js'
import { metaPayload, treePayload } from './fixtures.js'

const TREE = 'api/gantt/tree'
const META = 'api/gantt/meta'
const KNOWLEDGE = 'api/gantt/knowledge/suggestions'

afterEach(unmountAll)

const SUGGESTIONS = [
  {
    id: 'k1',
    kind: 'lesson',
    title: 'Lesson one',
    content: 'Body one',
    task: { id: 'c1', label: '1.1', title: 'Write spec' },
    tags: ['x'],
    sessionId: 's',
    turn: 1,
    createdAt: '2026-11-18T00:00:00.000Z',
    expiresAt: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 'k2',
    kind: 'note',
    title: 'Lesson two',
    content: 'Body two',
    task: null,
    tags: [],
    sessionId: 's',
    turn: 2,
    createdAt: '2026-11-18T00:00:00.000Z',
    expiresAt: '2026-12-02T00:00:00.000Z',
  },
]

/** Mount the page with every API route stubbed; individual specs override. */
async function renderPage(routes = {}) {
  const fetchState = installFetch({
    [TREE]: () => jsonResponse(treePayload()),
    [META]: () => jsonResponse(metaPayload()),
    ...routes,
  })
  const app = setupApp()
  const view = mount(createElement(app.page().component))
  await flush()
  return { ...fetchState, app, view }
}

describe('knowledge suggestion dialog', () => {
  it('lists pending suggestions, confirms one, and discards the other', async () => {
    let suggestions = [...SUGGESTIONS]
    const { calls, view } = await renderPage({
      [KNOWLEDGE]: () => jsonResponse({
        ok: true,
        suggestions,
        pendingCount: suggestions.length,
        limit: 20,
        ttlDays: 14,
      }),
      [`${KNOWLEDGE}/accept`]: (call) => {
        const { id } = requestBody(call)
        suggestions = suggestions.filter(suggestion => suggestion.id !== id)
        return jsonResponse({ ok: true, entry: { id, title: 'Lesson one' } })
      },
      [`${KNOWLEDGE}/discard`]: (call) => {
        const { id } = requestBody(call)
        suggestions = suggestions.filter(suggestion => suggestion.id !== id)
        return jsonResponse({ ok: true, discarded: id })
      },
    })

    click(buttonByText(view.container, 'Pending knowledge'))
    await flush()
    expect(dialogTitle(view.container)).toBe('Pending knowledge suggestions')
    expect(view.container.textContent).toContain('2 pending')
    expect(view.container.textContent).toContain('Task 1.1: Write spec')
    expect(view.container.textContent).toContain('Up to 20 suggestions are kept')
    expect(view.container.textContent).toContain('Lesson one')
    expect(view.container.textContent).toContain('Body one')
    expect(view.container.textContent).toContain('Lesson two')

    click(buttonByText(view.container, 'Confirm'))
    await flush()
    const accepted = calls.filter(call => call.path === `${KNOWLEDGE}/accept`)
    expect(accepted).toHaveLength(1)
    expect(requestBody(accepted[0])).toEqual({ id: 'k1' })
    expect(view.container.textContent).toContain('1 pending')
    expect(view.container.textContent).not.toContain('Lesson one')

    click(buttonByText(view.container, 'Discard'))
    await flush()
    const discarded = calls.filter(call => call.path === `${KNOWLEDGE}/discard`)
    expect(discarded).toHaveLength(1)
    expect(requestBody(discarded[0])).toEqual({ id: 'k2' })
    expect(view.container.textContent).toContain('No pending suggestions.')
  })

  it('shows the empty state', async () => {
    const { view } = await renderPage({
      [KNOWLEDGE]: () => jsonResponse({ ok: true, suggestions: [], pendingCount: 0, limit: 20, ttlDays: 14 }),
    })
    click(buttonByText(view.container, 'Pending knowledge'))
    await flush()
    expect(view.container.textContent).toContain('No pending suggestions.')
    expect(view.container.textContent).toContain('0 pending')
  })

  it('shows the loading state and reports a non-Error load failure', async () => {
    const gate = deferred()
    const { view } = await renderPage({ [KNOWLEDGE]: () => gate.promise })
    click(buttonByText(view.container, 'Pending knowledge'))
    expect(view.container.textContent).toContain('Loading suggestions…')
    gate.reject('load exploded')
    await flush()
    expect(view.container.textContent).toContain('load exploded')
  })

  it('keeps the suggestion and reports an action failure', async () => {
    const { view } = await renderPage({
      [KNOWLEDGE]: () => jsonResponse({
        ok: true,
        suggestions: SUGGESTIONS,
        pendingCount: SUGGESTIONS.length,
        limit: 20,
        ttlDays: 14,
      }),
      [`${KNOWLEDGE}/accept`]: () => jsonResponse({ ok: false, error: 'accept refused' }, 500),
    })
    click(buttonByText(view.container, 'Pending knowledge'))
    await flush()
    click(buttonByText(view.container, 'Confirm'))
    await flush()
    expect(view.container.textContent).toContain('Could not update this suggestion: accept refused')
    expect(view.container.textContent).toContain('Lesson one')
  })

  it('ignores a load result after unmount', async () => {
    const gate = deferred()
    const { view } = await renderPage({ [KNOWLEDGE]: () => gate.promise })
    click(buttonByText(view.container, 'Pending knowledge'))
    view.unmount()
    gate.resolve(jsonResponse({ ok: true, suggestions: [], pendingCount: 0, limit: 20, ttlDays: 14 }))
    await flush()
  })

  it('ignores a load failure after unmount', async () => {
    const gate = deferred()
    const { view } = await renderPage({ [KNOWLEDGE]: () => gate.promise })
    click(buttonByText(view.container, 'Pending knowledge'))
    view.unmount()
    gate.reject(new Error('late failure'))
    await flush()
  })
})
