// Knowledge suggestion review routes: the user-facing confirmation surface for
// ordinary-conversation knowledge suggestions. Accepting is the only path from
// a pending suggestion into the confirmed knowledge_entries store.

import { flattenTree } from '../tree.js'
import { acceptKnowledgeSuggestion, discardKnowledgeSuggestion, listKnowledgeSuggestions } from '../store/knowledge.js'
import { json, readBody, requiredId } from './http.js'

/** @typedef {import('./http.js').RouteSpec} RouteSpec */

/**
 * Add the linked task's stable label and title to one pending suggestion.
 * @param {import('../store.js').GanttStore} store
 * @param {import('../store/knowledge.js').KnowledgeSuggestion} suggestion
 */
function withTask(store, suggestion) {
  if (suggestion.taskId === null) return { ...suggestion, task: null }
  const node = flattenTree(store.tree()).find(candidate => candidate.id === suggestion.taskId)
  return {
    ...suggestion,
    task: node === undefined ? null : { id: node.id, label: node.ref === '' ? node.number : node.ref, title: node.title },
  }
}

/** @type {RouteSpec} */
export const knowledgeSuggestionsRoute = {
  method: 'GET',
  path: '/api/gantt/knowledge/suggestions',
  description: 'List pending knowledge suggestions awaiting user confirmation. Expired and excess rows are pruned first.',
  fetch: async (_request, { store }) => {
    const result = listKnowledgeSuggestions(store)
    return json({
      ok: true,
      suggestions: result.suggestions.map(suggestion => withTask(store, suggestion)),
      pendingCount: result.pendingCount,
      pruned: result.pruned,
      limit: result.limit,
      ttlDays: result.ttlDays,
    })
  },
}

/** @type {RouteSpec} */
export const acceptKnowledgeSuggestionRoute = {
  method: 'POST',
  path: '/api/gantt/knowledge/suggestions/accept',
  description: 'Confirm one pending knowledge suggestion and write it to knowledge_entries. Body: { id }.',
  fetch: async (request, { store }) => {
    const body = await readBody(request)
    const entry = acceptKnowledgeSuggestion(store, requiredId(body))
    return json({ ok: true, entry })
  },
}

/** @type {RouteSpec} */
export const discardKnowledgeSuggestionRoute = {
  method: 'POST',
  path: '/api/gantt/knowledge/suggestions/discard',
  description: 'Discard one pending knowledge suggestion without writing it. Body: { id }.',
  fetch: async (request, { store }) => {
    const body = await readBody(request)
    const suggestion = discardKnowledgeSuggestion(store, requiredId(body))
    return json({ ok: true, discarded: suggestion.id })
  },
}
