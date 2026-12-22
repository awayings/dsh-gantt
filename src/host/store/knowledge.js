// Knowledge facade for the gantt-long-run dispatch preset: the judgments a
// dispatcher records after locating work, the feedback on those judgments, and
// the lessons distilled from them. Entries live beside the task tree in the
// same SQLite database, so the dispatch conversation stays lean — it pulls
// what it needs through gantt_knowledge_query instead of carrying a growing
// wiki in context. A deleted task unlinks its entries rather than deleting
// them: a lesson outlives the task it was learned on.

import { randomUUID } from 'node:crypto'
import { GanttError } from '../errors.js'
import { MAX_DESCRIPTION, normalizeTags, normalizeTitle, oneOf, parseTagsJson } from './tasks.js'

/** @typedef {import('./gantt.js').GanttStore} GanttStore */

/** Entry kinds: a distilled lesson, feedback on one judgment, or a loose note. */
export const KNOWLEDGE_KINDS = ['lesson', 'feedback', 'note']

/** Rows one query returns by default, and the most it ever returns. */
export const DEFAULT_QUERY_LIMIT = 8
export const MAX_QUERY_LIMIT = 50

/** Pending suggestions kept before the oldest is evicted. */
export const KNOWLEDGE_SUGGESTION_LIMIT = 20

/** Days a pending suggestion stays reviewable before it expires. */
export const KNOWLEDGE_SUGGESTION_TTL_DAYS = 14

/** Column names one knowledge row carries, snake_case in storage, camelCase out. */
const KNOWLEDGE_SELECT = 'SELECT id, kind, title, content, task_id AS taskId, tags, session_id AS sessionId, turn, created_at AS createdAt, updated_at AS updatedAt FROM knowledge_entries'

/** The same shape for a pending suggestion, plus its expiry. */
const SUGGESTION_SELECT = 'SELECT id, kind, title, content, task_id AS taskId, tags, session_id AS sessionId, turn, created_at AS createdAt, expires_at AS expiresAt FROM knowledge_suggestions'

/** One saved knowledge entry.
 * @typedef {{ id: string, kind: string, title: string, content: string,
 * taskId: string | null, tags: string[], sessionId: string, turn: number | null,
 * createdAt: string, updatedAt: string }} KnowledgeEntry */

/** One pending knowledge suggestion waiting for user confirmation.
 * @typedef {{ id: string, kind: string, title: string, content: string,
 * taskId: string | null, tags: string[], sessionId: string, turn: number | null,
 * createdAt: string, expiresAt: string }} KnowledgeSuggestion */

/** Result of adding one suggestion, with the cleanup it triggered.
 * @typedef {{ suggestion: KnowledgeSuggestion, deduped: boolean,
 * pendingCount: number, pruned: number, limit: number, ttlDays: number }} KnowledgeSuggestionResult */

/** Fields {@link saveKnowledge} accepts; `id` replaces an existing entry.
 * @typedef {{ id?: unknown, kind?: unknown, title: unknown, content: unknown,
 * taskId?: unknown, tags?: unknown }} KnowledgeInput */

/** Filters {@link queryKnowledge} accepts; every field is optional.
 * @typedef {{ query?: unknown, taskId?: unknown, kind?: unknown,
 * tag?: unknown, limit?: unknown }} KnowledgeQuery */

/** Which conversation and turn wrote an entry; omitted for manual writes.
 * @typedef {{ sessionId: string, turn: number | null }} KnowledgeProvenance */

/**
 * Normalize one entry kind for a write: the default is a lesson.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeKind(value) {
  if (value === undefined || value === null) return 'lesson'
  return oneOf(value, 'kind', KNOWLEDGE_KINDS)
}

/**
 * Resolve the linked task for a write or a query: the internal id of a row that
 * exists, or null when no task is linked. The model-facing reference forms
 * (point numbers, refs) are resolved before this layer.
 * @param {GanttStore} store
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeTaskId(store, value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new GanttError('taskId must be a string')
  const id = value.trim()
  if (store.getRow(id) === null) throw new GanttError(`task ${id} was not found`, 404)
  return id
}

/**
 * Escape the LIKE wildcards in a keyword so user text matches literally.
 * @param {string} keyword
 * @returns {string}
 */
function escapeLike(keyword) {
  return keyword.replace(/([%_\\])/g, '\\$1')
}

/**
 * Normalize one knowledge search keyword: '' when absent.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeKeyword(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new GanttError('query must be a string')
  return value.trim()
}

/**
 * Read one stored row in its camelCase form, or null when the id is unknown.
 * @param {GanttStore} store
 * @param {string} id
 * @returns {KnowledgeEntry | null}
 */
function knowledgeRow(store, id) {
  const row = /** @type {any} */ (store.db.prepare(`${KNOWLEDGE_SELECT} WHERE id = ?`).get(id))
  return row === undefined ? null : { ...row, tags: parseTagsJson(row.tags) }
}

/**
 * Read one pending suggestion in its camelCase form, or null.
 * @param {GanttStore} store
 * @param {string} id
 * @returns {KnowledgeSuggestion | null}
 */
function suggestionRow(store, id) {
  const row = /** @type {any} */ (store.db.prepare(`${SUGGESTION_SELECT} WHERE id = ?`).get(id))
  return row === undefined ? null : { ...row, tags: parseTagsJson(row.tags) }
}

/**
 * Drop expired suggestions and, when needed, the oldest pending rows to keep
 * the queue at or below the cap. `reserve` is the row about to be inserted.
 * @param {GanttStore} store
 * @param {string} nowIso
 * @param {number} [reserve]
 * @returns {number} rows removed
 */
function pruneSuggestions(store, nowIso, reserve = 0) {
  const expired = store.db.prepare('DELETE FROM knowledge_suggestions WHERE expires_at <= ?').run(nowIso)
  let removed = Number(expired.changes)
  const total = /** @type {{ count: number }} */ (store.db.prepare('SELECT COUNT(*) AS count FROM knowledge_suggestions').get()).count
  const surplus = total + reserve - KNOWLEDGE_SUGGESTION_LIMIT
  if (surplus <= 0) return removed
  const ids = /** @type {{ id: string }[]} */ (
    store.db.prepare('SELECT id FROM knowledge_suggestions ORDER BY created_at ASC, rowid ASC LIMIT ?').all(surplus)
  )
  const remove = store.db.prepare('DELETE FROM knowledge_suggestions WHERE id = ?')
  for (const { id } of ids) removed += Number(remove.run(id).changes)
  return removed
}

/**
 * Normalize one entry body: required non-empty text within the shared
 * description cap.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeContent(value) {
  if (typeof value !== 'string') throw new GanttError('content is required')
  if ([...value].length > MAX_DESCRIPTION) throw new GanttError(`content must be at most ${MAX_DESCRIPTION} characters`)
  const content = value.trim()
  if (content === '') throw new GanttError('content must not be empty')
  return content
}

/**
 * Save one knowledge entry: a fresh row, or the full replacement of an
 * existing id. The linked task must exist; a deleted task later unlinks the
 * entry in its place, never removes the lesson.
 * @param {GanttStore} store
 * @param {KnowledgeInput} input
 * @param {KnowledgeProvenance} [origin]
 * @returns {KnowledgeEntry}
 */
export function saveKnowledge(store, input, origin) {
  const kind = normalizeKind(input.kind)
  const title = normalizeTitle(input.title)
  const content = normalizeContent(input.content)
  const taskId = normalizeTaskId(store, input.taskId)
  const tags = JSON.stringify(normalizeTags(input.tags))
  const sessionId = typeof origin?.sessionId === 'string' ? origin.sessionId : ''
  const turn = origin !== undefined && Number.isInteger(origin.turn) ? origin.turn : null
  const now = new Date().toISOString()
  const replaceId = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : null
  if (replaceId !== null && knowledgeRow(store, replaceId) === null) {
    throw new GanttError(`knowledge ${replaceId} was not found`, 404)
  }
  const id = replaceId === null ? randomUUID() : replaceId
  if (replaceId === null) {
    store.db
      .prepare('INSERT INTO knowledge_entries (id, kind, title, content, task_id, tags, session_id, turn, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, title, content, taskId, tags, sessionId, turn, now, now)
  } else {
    store.db
      .prepare('UPDATE knowledge_entries SET kind = ?, title = ?, content = ?, task_id = ?, tags = ?, session_id = ?, turn = ?, updated_at = ? WHERE id = ?')
      .run(kind, title, content, taskId, tags, sessionId, turn, now, id)
  }
  return /** @type {KnowledgeEntry} */ (knowledgeRow(store, id))
}

/**
 * Delete one confirmed knowledge entry by id. Deleting the entry removes the
 * row; it does not touch the task it was linked to. Pending suggestions are a
 * separate queue and are not affected.
 * @param {GanttStore} store
 * @param {unknown} value
 * @returns {KnowledgeEntry}
 */
export function deleteKnowledge(store, value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id === '') throw new GanttError('id is required')
  const entry = knowledgeRow(store, id)
  if (entry === null) throw new GanttError(`knowledge ${id} was not found`, 404)
  store.db.prepare('DELETE FROM knowledge_entries WHERE id = ?').run(id)
  return entry
}

/**
 * Queue one knowledge suggestion for user confirmation. Ordinary sessions
 * cannot write `knowledge_entries` directly, so this is their write surface.
 * Expired rows and the oldest rows beyond the cap are pruned on every add; a
 * byte-identical pending suggestion is refreshed instead of duplicated.
 * @param {GanttStore} store
 * @param {KnowledgeInput} input
 * @param {KnowledgeProvenance} [origin]
 * @param {Date} [now]
 * @returns {KnowledgeSuggestionResult}
 */
export function suggestKnowledge(store, input, origin, now = new Date()) {
  const kind = normalizeKind(input.kind)
  const title = normalizeTitle(input.title)
  const content = normalizeContent(input.content)
  const taskId = normalizeTaskId(store, input.taskId)
  const tags = JSON.stringify(normalizeTags(input.tags))
  const sessionId = typeof origin?.sessionId === 'string' ? origin.sessionId : ''
  const turn = origin !== undefined && Number.isInteger(origin.turn) ? origin.turn : null
  const nowIso = now.toISOString()
  const expiresAt = new Date(now.getTime() + KNOWLEDGE_SUGGESTION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
  return store.transaction(() => {
    const prunedExpired = pruneSuggestions(store, nowIso, 0)
    const existing = /** @type {any} */ (store.db
      .prepare(`${SUGGESTION_SELECT} WHERE kind = ? AND title = ? AND content = ? AND task_id IS ? AND tags = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(kind, title, content, taskId, tags))
    if (existing !== undefined) {
      store.db.prepare('UPDATE knowledge_suggestions SET expires_at = ? WHERE id = ?').run(expiresAt, existing.id)
      const pendingCount = /** @type {{ count: number }} */ (store.db.prepare('SELECT COUNT(*) AS count FROM knowledge_suggestions').get()).count
      return {
        suggestion: { ...existing, tags: parseTagsJson(existing.tags), expiresAt },
        deduped: true,
        pendingCount,
        pruned: prunedExpired,
        limit: KNOWLEDGE_SUGGESTION_LIMIT,
        ttlDays: KNOWLEDGE_SUGGESTION_TTL_DAYS,
      }
    }
    const pruned = prunedExpired + pruneSuggestions(store, nowIso, 1)
    const id = randomUUID()
    store.db
      .prepare('INSERT INTO knowledge_suggestions (id, kind, title, content, task_id, tags, session_id, turn, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, title, content, taskId, tags, sessionId, turn, nowIso, expiresAt)
    const pendingCount = /** @type {{ count: number }} */ (store.db.prepare('SELECT COUNT(*) AS count FROM knowledge_suggestions').get()).count
    return {
      suggestion: /** @type {KnowledgeSuggestion} */ (suggestionRow(store, id)),
      deduped: false,
      pendingCount,
      pruned,
      limit: KNOWLEDGE_SUGGESTION_LIMIT,
      ttlDays: KNOWLEDGE_SUGGESTION_TTL_DAYS,
    }
  })
}

/**
 * List pending suggestions newest first, pruning expired and excess rows.
 * @param {GanttStore} store
 * @param {{ now?: Date }} [options]
 * @returns {{ suggestions: KnowledgeSuggestion[], pendingCount: number,
 * pruned: number, limit: number, ttlDays: number }}
 */
export function listKnowledgeSuggestions(store, options = {}) {
  const now = options.now ?? new Date()
  return store.transaction(() => {
    const pruned = pruneSuggestions(store, now.toISOString(), 0)
    const suggestions = /** @type {any[]} */ (
      store.db.prepare(`${SUGGESTION_SELECT} ORDER BY created_at DESC, rowid DESC`).all()
    ).map(row => ({ ...row, tags: parseTagsJson(row.tags) }))
    return {
      suggestions,
      pendingCount: suggestions.length,
      pruned,
      limit: KNOWLEDGE_SUGGESTION_LIMIT,
      ttlDays: KNOWLEDGE_SUGGESTION_TTL_DAYS,
    }
  })
}

/**
 * Confirm one suggestion: copy it into `knowledge_entries` and remove it from
 * the pending queue in one transaction. Expired suggestions are rejected.
 * @param {GanttStore} store
 * @param {unknown} value
 * @param {Date} [now]
 * @returns {KnowledgeEntry}
 */
export function acceptKnowledgeSuggestion(store, value, now = new Date()) {
  if (typeof value !== 'string' || value.trim() === '') throw new GanttError('id is required')
  const id = value.trim()
  const nowIso = now.toISOString()
  return store.transaction(() => {
    const suggestion = suggestionRow(store, id)
    if (suggestion === null) throw new GanttError(`knowledge suggestion ${id} was not found`, 404)
    if (suggestion.expiresAt <= nowIso) {
      store.db.prepare('DELETE FROM knowledge_suggestions WHERE id = ?').run(id)
      throw new GanttError(`knowledge suggestion ${id} expired`, 409)
    }
    const tagsJson = JSON.stringify(suggestion.tags)
    store.db
      .prepare('INSERT INTO knowledge_entries (id, kind, title, content, task_id, tags, session_id, turn, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        suggestion.id, suggestion.kind, suggestion.title, suggestion.content, suggestion.taskId,
        tagsJson, suggestion.sessionId, suggestion.turn, nowIso, nowIso,
      )
    store.db.prepare('DELETE FROM knowledge_suggestions WHERE id = ?').run(id)
    return /** @type {KnowledgeEntry} */ (knowledgeRow(store, id))
  })
}

/**
 * Discard one pending suggestion without writing it to `knowledge_entries`.
 * @param {GanttStore} store
 * @param {unknown} value
 * @returns {KnowledgeSuggestion}
 */
export function discardKnowledgeSuggestion(store, value) {
  if (typeof value !== 'string' || value.trim() === '') throw new GanttError('id is required')
  const id = value.trim()
  return store.transaction(() => {
    const suggestion = suggestionRow(store, id)
    if (suggestion === null) throw new GanttError(`knowledge suggestion ${id} was not found`, 404)
    store.db.prepare('DELETE FROM knowledge_suggestions WHERE id = ?').run(id)
    return suggestion
  })
}

/**
 * Query saved knowledge, newest first: an optional keyword over title and
 * content, an optional linked task, kind, or tag, bounded by a limit.
 * @param {GanttStore} store
 * @param {KnowledgeQuery} query
 * @returns {KnowledgeEntry[]}
 */
export function queryKnowledge(store, query) {
  const keyword = normalizeKeyword(query.query)
  const taskId = normalizeTaskId(store, query.taskId)
  /** @type {string | undefined} */
  let kind
  if (query.kind !== undefined && query.kind !== null) kind = oneOf(query.kind, 'kind', KNOWLEDGE_KINDS)
  /** @type {string | undefined} */
  let tag
  if (query.tag !== undefined && query.tag !== null) {
    if (typeof query.tag !== 'string') throw new GanttError('tag must be a string')
    tag = query.tag.trim()
    if (tag === '') throw new GanttError('tag must not be empty')
  }
  let limit = DEFAULT_QUERY_LIMIT
  const rawLimit = query.limit
  if (rawLimit !== undefined && rawLimit !== null) {
    if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_QUERY_LIMIT) {
      throw new GanttError(`limit must be an integer between 1 and ${MAX_QUERY_LIMIT}`)
    }
    limit = rawLimit
  }
  const parts = []
  /** @type {Array<string | number>} */
  const bindings = []
  if (keyword !== '') {
    const like = `%${escapeLike(keyword)}%`
    parts.push("(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')")
    bindings.push(like, like)
  }
  if (taskId !== null) {
    parts.push('task_id = ?')
    bindings.push(taskId)
  }
  if (kind !== undefined) {
    parts.push('kind = ?')
    bindings.push(kind)
  }
  const where = parts.length === 0 ? '' : ` WHERE ${parts.join(' AND ')}`
  const rows = /** @type {any[]} */ (store.db
    .prepare(`${KNOWLEDGE_SELECT}${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(...bindings, limit))
  const entries = rows.map(row => ({ ...row, tags: parseTagsJson(row.tags) }))
  return tag === undefined ? entries : entries.filter(entry => entry.tags.includes(tag))
}

/** What one focus reaches in the knowledge store: the tasks whose chain the
 * conversation is working under, newest task first, plus the tags they carry.
 * @typedef {{ taskIds: string[], tags?: string[], limit: number }} FocusKnowledgeScope */

/** Knowledge entries a focused conversation receives without asking: what is
 * linked to the focused task itself, then to its nearest ancestors, then
 * anything sharing one of their tags. Nearest first is the whole point — the
 * more specific the task, the more specific the knowledge — so this reads one
 * bounded query per chain rung through the validated {@link queryKnowledge}
 * and never grows a query of its own.
 * @param {GanttStore} store
 * @param {FocusKnowledgeScope} scope
 * @returns {KnowledgeEntry[]}
 */
export function knowledgeForFocus(store, scope) {
  const { taskIds, tags = [], limit } = scope
  /** @type {KnowledgeEntry[]} */
  const entries = []
  const seen = new Set()
  for (const taskId of taskIds) {
    for (const entry of queryKnowledge(store, { taskId, limit })) {
      seen.add(entry.id)
      entries.push(entry)
    }
    if (entries.length >= limit) return entries.slice(0, limit)
  }
  const wanted = new Set(tags)
  if (wanted.size === 0) return entries.slice(0, limit)
  for (const entry of queryKnowledge(store, { limit: MAX_QUERY_LIMIT })) {
    if (seen.has(entry.id)) continue
    if (!entry.tags.some(tag => wanted.has(tag))) continue
    seen.add(entry.id)
    entries.push(entry)
    if (entries.length >= limit) break
  }
  return entries.slice(0, limit)
}
