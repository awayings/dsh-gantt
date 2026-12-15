// Agent-row validation and the SQL the store runs on the `agents` table. An
// agent is an external operator: a human or an AI coding tool that registers
// itself, reads task context, and reports completion back.

import { randomUUID } from 'node:crypto'
import { GanttError } from '../errors.js'

/** Allowed `agents.type` values. @type {Array<'human' | 'ai-agent'>} */
export const AGENT_TYPES = ['human', 'ai-agent']
export const MAX_AGENT_NAME = 100
export const MAX_AGENT_TEXT = 2000

const AGENT_COLUMNS = 'id, name, type, role, description, details, endpoint, created_at AS createdAt, updated_at AS updatedAt'
export const AGENT_SELECT = `SELECT ${AGENT_COLUMNS} FROM agents`
export const INSERT_AGENT = 'INSERT INTO agents (id, name, type, role, description, details, endpoint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
export const UPDATE_AGENT = 'UPDATE agents SET name = ?, type = ?, role = ?, description = ?, details = ?, endpoint = ?, updated_at = ? WHERE id = ?'

/** One stored agent, camel-cased for the API. @typedef {{ id: string, name: string,
 * type: 'human' | 'ai-agent', role: string, description: string, details: string,
 * endpoint: string, createdAt: string, updatedAt: string }} AgentRow */

/** Raw registration input accepted by the store and the routes. @typedef {{ id?: unknown,
 * name?: unknown, type?: unknown, role?: unknown, description?: unknown, details?: unknown,
 * endpoint?: unknown }} AgentInput */

/** The normalized fields of one agent. @typedef {{ name: string, type: 'human' | 'ai-agent',
 * role: string, description: string, details: string, endpoint: string }} AgentFields */

/** Filters accepted by listAgents(). @typedef {{ type?: unknown, role?: unknown, q?: unknown,
 * limit?: unknown }} AgentFilter */

/** A normalized list query. @typedef {{ type: string, role: string, q: string, limit: number }} AgentQuery */

/**
 * One text field: undefined/null becomes ''; anything else must be a string
 * within the agent text cap.
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function textField(value, field) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new GanttError(`${field} must be a string`)
  const text = value.trim()
  if ([...text].length > MAX_AGENT_TEXT) throw new GanttError(`${field} must be at most ${MAX_AGENT_TEXT} characters`)
  return text
}

/**
 * The registration name, shared by insert and update: required, trimmed,
 * whitespace-collapsed, at most {@link MAX_AGENT_NAME} characters.
 * @param {AgentInput} input
 * @returns {string}
 */
export function normalizeAgentName(input) {
  if (typeof input.name !== 'string') throw new GanttError('name is required')
  const name = input.name.trim().replace(/\s+/g, ' ')
  if (name === '') throw new GanttError('name is required')
  if ([...name].length > MAX_AGENT_NAME) throw new GanttError(`name must be at most ${MAX_AGENT_NAME} characters`)
  return name
}

/**
 * The registration type: the `ai-agent` default when the call omits it, else
 * one of {@link AGENT_TYPES}.
 * @param {unknown} value
 * @returns {'human' | 'ai-agent'}
 */
function normalizeType(value) {
  if (value === undefined || value === null) return 'ai-agent'
  const type = AGENT_TYPES.find(candidate => candidate === value)
  if (type === undefined) throw new GanttError(`type must be one of ${AGENT_TYPES.join(', ')}`)
  return type
}

/**
 * Validate and normalize one agent registration. The name is required and
 * unique within the store; the type defaults to `ai-agent`.
 * @param {AgentInput} [input]
 * @returns {AgentFields}
 */
export function normalizeAgentFields(input = {}) {
  return {
    name: normalizeAgentName(input),
    type: normalizeType(input.type),
    role: textField(input.role, 'role'),
    description: textField(input.description, 'description'),
    details: textField(input.details, 'details'),
    endpoint: textField(input.endpoint, 'endpoint'),
  }
}

/**
 * The fields of one agent re-registration: a field the call omits (undefined
 * or null) keeps its stored value, so an identity-only re-register — an
 * installer's evidence call passes just name/type/role/description — cannot
 * wipe the dispatch contract (details, endpoint) an earlier fuller
 * registration recorded. Providing a field, empty string included, still
 * overwrites, so intentionally clearing a field keeps working.
 * @param {AgentRow} existing
 * @param {AgentInput} [input]
 * @returns {AgentFields}
 */
export function mergeAgentFields(existing, input = {}) {
  /**
   * One stored-text field: the fallback when the call omits it, validated and
   * trimmed when it provides one.
   * @param {unknown} value @param {string} field @param {string} fallback
   * @returns {string}
   */
  const pick = (value, field, fallback) => (value === undefined || value === null ? fallback : textField(value, field))
  return {
    name: normalizeAgentName(input),
    type: input.type === undefined || input.type === null ? existing.type : normalizeType(input.type),
    role: pick(input.role, 'role', existing.role),
    description: pick(input.description, 'description', existing.description),
    details: pick(input.details, 'details', existing.details),
    endpoint: pick(input.endpoint, 'endpoint', existing.endpoint),
  }
}

/**
 * Validate a list query. `limit` defaults to 20 and is capped at 100; blank
 * optional strings mean "no filter".
 * @param {AgentFilter} [input]
 * @returns {AgentQuery}
 */
export function normalizeAgentFilter(input = {}) {
  const type = input.type === undefined || input.type === null || input.type === '' ? '' : input.type
  if (type !== '' && !AGENT_TYPES.some(candidate => candidate === type)) throw new GanttError(`type must be one of ${AGENT_TYPES.join(', ')}`)
  const role = optionalText(input.role, 'role')
  const q = optionalText(input.q, 'q')
  let limit = 20
  if (input.limit !== undefined && input.limit !== null && input.limit !== '') {
    const candidate = typeof input.limit === 'string' ? Number(input.limit) : input.limit
    if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate < 1 || candidate > 100) {
      throw new GanttError('limit must be an integer from 1 to 100')
    }
    limit = candidate
  }
  return { type: /** @type {string} */ (type), role, q, limit }
}

/**
 * A blank-tolerant optional string; non-strings are rejected.
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function optionalText(value, field) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new GanttError(`${field} must be a string`)
  return value.trim()
}

/**
 * The display-name lookup over registered agents: operator and completer ids
 * render as names wherever a task's context is shown.
 * @param {AgentRow[]} agents
 * @returns {Map<string, string>}
 */
export function agentNameMap(agents) {
  return new Map(agents.map(agent => [agent.id, agent.name]))
}

/** @typedef {import('./gantt.js').GanttStore} GanttStore */

/**
 * Register or update one operator against the store. An existing id updates
 * that row; otherwise the name is the upsert key, so re-registering the same
 * tool is idempotent. Fields the call omits keep their stored values.
 * @param {GanttStore} store
 * @param {AgentInput} [input]
 * @returns {AgentRow}
 */
export function registerAgent(store, input = {}) {
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const name = normalizeAgentName(input)
  const now = new Date().toISOString()
  const existing = id === '' ? null : getAgent(store, id)
  if (existing !== null) {
    const fields = mergeAgentFields(existing, input)
    const owner = /** @type {AgentRow | null} */ (store.db.prepare(`${AGENT_SELECT} WHERE name = ?`).get(fields.name) ?? null)
    if (owner !== null && owner.id !== existing.id) throw new GanttError(`agent name ${fields.name} already exists`, 409)
    store.db.prepare(UPDATE_AGENT).run(
      fields.name, fields.type, fields.role, fields.description, fields.details,
      fields.endpoint, now, existing.id,
    )
    return /** @type {AgentRow} */ (getAgent(store, existing.id))
  }
  const byName = /** @type {AgentRow | null} */ (store.db.prepare(`${AGENT_SELECT} WHERE name = ?`).get(name) ?? null)
  if (byName !== null) {
    const fields = mergeAgentFields(byName, input)
    store.db.prepare(UPDATE_AGENT).run(
      fields.name, fields.type, fields.role, fields.description, fields.details,
      fields.endpoint, now, byName.id,
    )
    return /** @type {AgentRow} */ (getAgent(store, byName.id))
  }
  const fields = normalizeAgentFields(input)
  const created = randomUUID()
  store.db.prepare(INSERT_AGENT).run(
    created, fields.name, fields.type, fields.role, fields.description, fields.details,
    fields.endpoint, now, now,
  )
  return /** @type {AgentRow} */ (getAgent(store, created))
}

/**
 * The registered operators matching one filter, ordered by name.
 * @param {GanttStore} store
 * @param {AgentFilter} [filter]
 * @returns {AgentRow[]}
 */
export function listAgents(store, filter = {}) {
  const query = normalizeAgentFilter(filter)
  /** @type {string[]} */
  const clauses = []
  /** @type {import('node:sqlite').SQLInputValue[]} */
  const params = []
  if (query.type !== '') {
    clauses.push('type = ?')
    params.push(query.type)
  }
  if (query.role !== '') {
    clauses.push('role = ?')
    params.push(query.role)
  }
  if (query.q !== '') {
    clauses.push('(name LIKE ? OR role LIKE ? OR description LIKE ? OR details LIKE ?)')
    const pattern = `%${query.q}%`
    params.push(pattern, pattern, pattern, pattern)
  }
  const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
  return /** @type {AgentRow[]} */ (store.db.prepare(`${AGENT_SELECT}${where} ORDER BY name, id LIMIT ?`).all(...params, query.limit))
}

/**
 * One stored agent by id, or null.
 * @param {GanttStore} store
 * @param {unknown} id
 * @returns {AgentRow | null}
 */
export function getAgent(store, id) {
  if (typeof id !== 'string' || id.trim() === '') return null
  return /** @type {AgentRow | null} */ (store.db.prepare(`${AGENT_SELECT} WHERE id = ?`).get(id.trim()) ?? null)
}

/**
 * One stored agent by id; an unknown id is a 404.
 * @param {GanttStore} store
 * @param {unknown} id
 * @returns {AgentRow}
 */
export function requireAgent(store, id) {
  const agent = getAgent(store, id)
  if (agent === null) throw new GanttError(`agent ${typeof id === 'string' ? id : String(id)} was not found`, 404)
  return agent
}
