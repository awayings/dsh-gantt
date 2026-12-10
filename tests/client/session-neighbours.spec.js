// Previous/next Session neighbours inside one Workspace: membership, order and
// the row filters that mirror the sidebar's top-level rows.
import { describe, expect, it } from 'vitest'
import { NO_NEIGHBOURS, sessionNeighbours } from '../../src/client/session-neighbours.js'

/** One catalog row; only the fields the derivation reads. */
function row(id, extra = {}) {
  return { id, displayTitle: id, updatedAt: 1, running: false, blank: false, ...extra }
}

/** Workspace snapshot with one Workspace holding `sessionIds`. */
function workspaceOf(sessionIds, extra = {}) {
  return {
    items: [{ workspaceId: 'w1', path: '/w', title: 'w', createdAt: '', updatedAt: '', sessionIds }],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
    ...extra,
  }
}

/** Session list snapshot over the given rows, in the given id order. */
function catalogOf(rows) {
  return {
    ids: rows.map(entry => entry.id),
    byId: Object.fromEntries(rows.map(entry => [entry.id, entry])),
    phase: 'ready',
    projectionsBySession: {},
  }
}

/** Neighbour ids only: what the pair of buttons cares about. */
function ids(pair) {
  return [pair.prev?.id, pair.next?.id]
}

describe('session neighbours', () => {
  it('walks one Workspace in its Host manual order', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a'), row('b'), row('c')])
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual(['a', 'c'])
  })

  it('leaves one side empty at each boundary', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a'), row('b'), row('c')])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'b'])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual(['b', undefined])
  })

  it('never lands on an archived Session', () => {
    const workspace = workspaceOf(['a', 'b', 'c'], { archivedSessionIds: ['b'] })
    const catalog = catalogOf([row('a'), row('b'), row('c')])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'c'])
  })

  it('never lands on a direct-parent subagent row', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a'), row('b', { origin: 'subagent' }), row('c')])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual(['a', undefined])
  })

  it('keeps the current blank Session and skips every other blank', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a'), row('b', { blank: true }), row('c')])
    // `b` is the provisional New Session row: a neighbour of nobody else, but
    // walkable while it is the current one.
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual(['a', 'c'])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'c'])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual(['a', undefined])
  })

  it('leads pinned Sessions, as their sidebar section does', () => {
    const workspace = workspaceOf(['a', 'b', 'c'], { pinnedSessionIds: ['c'] })
    const catalog = catalogOf([row('a'), row('b'), row('c')])
    // `c` leads, so walking back from `a` reaches it and walking forward from
    // `c` reaches `a`.
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual(['c', 'b'])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual([undefined, 'a'])
  })

  it('answers with no neighbours for a Session outside every Workspace', () => {
    const workspace = workspaceOf(['a', 'b'])
    const catalog = catalogOf([row('a'), row('b'), row('stray')])
    expect(sessionNeighbours(workspace, catalog, 'stray')).toEqual({ prev: undefined, next: undefined })
    expect(sessionNeighbours(workspace, catalog, 'stray')).toBe(NO_NEIGHBOURS)
  })

  it('answers with no neighbours when its own row is hidden', () => {
    const workspace = workspaceOf(['a', 'b'], { archivedSessionIds: ['b'] })
    const catalog = catalogOf([row('a'), row('b')])
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual([undefined, undefined])
  })

  it('skips a member whose catalog row has not arrived yet', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a'), row('c')])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual(['a', undefined])
  })

  it('ignores the members of a different Workspace', () => {
    const workspace = {
      items: [
        { workspaceId: 'w1', path: '/w1', title: 'w1', createdAt: '', updatedAt: '', sessionIds: ['a', 'b'] },
        { workspaceId: 'w2', path: '/w2', title: 'w2', createdAt: '', updatedAt: '', sessionIds: ['c', 'd'] },
      ],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    }
    const catalog = catalogOf([row('a'), row('b'), row('c'), row('d')])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual([undefined, 'd'])
  })
})
