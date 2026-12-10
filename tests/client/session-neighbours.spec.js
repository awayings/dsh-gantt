// Previous/next Session neighbours: the order the sidebar displays, plus the
// catalog-derived fallback for when that rendering is not on screen.
import { describe, expect, it } from 'vitest'
import {
  clickTarget, displayedSessionIds, NO_NEIGHBOURS, sessionNeighbours,
} from '../../src/client/session-neighbours.js'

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


/** One rendered sidebar row stand-in: only `data-row-key` matters. */
function domRow(key) {
  return { getAttribute: name => (name === 'data-row-key' ? key : null) }
}

/** A node whose rows are what the sidebar paints, in paint order; ids are Session ids. */
function sidebarOf(ids, { area = true } = {}) {
  const rows = ids.map(id => domRow(`session:${id}`))
  const scope = { querySelectorAll: () => rows }
  return {
    querySelector: selector => (area && selector === '[data-sidebar-list-area]' ? scope : null),
    querySelectorAll: () => rows,
  }
}

/** Neighbour ids only: what the pair of buttons cares about. */
function ids(pair) {
  return [pair.prev?.id, pair.next?.id]
}

describe('session neighbours', () => {
  it('walks one Workspace newest first', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    // Membership order is not display order: the sidebar sorts by recency.
    const catalog = catalogOf([row('a', { updatedAt: 1 }), row('b', { updatedAt: 3 }), row('c', { updatedAt: 2 })])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual(['b', 'a'])
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual([undefined, 'c'])
  })

  it('leaves one side empty at each boundary', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a', { updatedAt: 3 }), row('b', { updatedAt: 2 }), row('c', { updatedAt: 1 })])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'b'])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual(['b', undefined])
  })

  it('breaks a recency tie on Session identity', () => {
    const workspace = workspaceOf(['b', 'a'])
    const catalog = catalogOf([row('a'), row('b')])
    // Equal timestamps must not let the catalog's own order decide.
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'b'])
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual(['a', undefined])
  })

  it('never lands on an archived Session', () => {
    const workspace = workspaceOf(['a', 'b', 'c'], { archivedSessionIds: ['b'] })
    const catalog = catalogOf([row('a', { updatedAt: 3 }), row('b', { updatedAt: 2 }), row('c', { updatedAt: 1 })])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'c'])
  })

  it('never lands on a direct-parent subagent row', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a', { updatedAt: 1 }), row('b', { updatedAt: 3, origin: 'subagent' }), row('c', { updatedAt: 2 })])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual([undefined, 'a'])
  })

  it('leads the current blank Session and skips every other blank', () => {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a', { updatedAt: 1 }), row('b', { updatedAt: 2, blank: true }), row('c', { updatedAt: 3 })])
    // `b` is the provisional New Session row: it heads the section, so it walks
    // forward into the newest Session and back into nothing.
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual([undefined, 'c'])
    // Every other blank row is invisible: `a` and `c` walk each other.
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual(['c', undefined])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual([undefined, 'a'])
  })

  it('leads pinned Sessions, as their sidebar section does', () => {
    const workspace = workspaceOf(['a', 'b', 'c'], { pinnedSessionIds: ['a'] })
    const catalog = catalogOf([row('a', { updatedAt: 1 }), row('b', { updatedAt: 3 }), row('c', { updatedAt: 2 })])
    // A pin outranks recency: `a` is the oldest row and still leads.
    expect(ids(sessionNeighbours(workspace, catalog, 'b'))).toEqual(['a', 'c'])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'b'])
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
    const catalog = catalogOf([row('a', { updatedAt: 2 }), row('c', { updatedAt: 1 })])
    expect(ids(sessionNeighbours(workspace, catalog, 'a'))).toEqual([undefined, 'c'])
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
    const catalog = catalogOf([row('a'), row('b'), row('c', { updatedAt: 2 }), row('d', { updatedAt: 1 })])
    expect(ids(sessionNeighbours(workspace, catalog, 'c'))).toEqual([undefined, 'd'])
  })
})

describe('displayed session ids', () => {
  it('reads the rows in paint order', () => {
    expect(displayedSessionIds(sidebarOf(['c', 'a', 'b']))).toEqual(['c', 'a', 'b'])
  })

  it('reads the root itself when the list area is not marked', () => {
    const root = sidebarOf(['a'])
    root.querySelector = () => null
    expect(displayedSessionIds(root)).toEqual(['a'])
  })

  it('answers with nothing when there is no rendering to read', () => {
    expect(displayedSessionIds(undefined)).toBeUndefined()
    expect(displayedSessionIds(null)).toBeUndefined()
    expect(displayedSessionIds({})).toBeUndefined()
    expect(displayedSessionIds(sidebarOf([]))).toBeUndefined()
    expect(displayedSessionIds({ querySelector: () => ({}) })).toBeUndefined()
  })

  it('ignores rows that are not Sessions', () => {
    // Group headers and the overflow row share the list scope; a keyless node
    // has nothing to read at all.
    const mixed = {
      querySelectorAll: () => [domRow('workspace:w1'), domRow('overflow:w1'), domRow('session:a'), domRow('session:b'), { textContent: 'x' }],
    }
    expect(displayedSessionIds({ querySelector: () => mixed })).toEqual(['a', 'b'])
    const keyless = { querySelectorAll: () => [{ getAttribute: () => null }, { textContent: 'x' }] }
    expect(displayedSessionIds({ querySelector: () => keyless })).toBeUndefined()
  })
})

describe('click target', () => {
  /** One Workspace holding `members`, ordered by recency `a` < `b` < `c`. */
  function catalogs() {
    const workspace = workspaceOf(['a', 'b', 'c'])
    const catalog = catalogOf([row('a', { updatedAt: 1 }), row('b', { updatedAt: 2 }), row('c', { updatedAt: 3 })])
    return { workspace, catalog }
  }

  it('walks the order the sidebar paints, not the catalog order', () => {
    const { workspace, catalog } = catalogs()
    const root = sidebarOf(['c', 'a', 'b'])
    // Recency would put `a` last-to-first the other way round; the painted
    // order is what the user is looking at.
    expect(clickTarget({ root, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'a', direction: 1 }))
      .toEqual({ sessionId: 'b' })
    expect(clickTarget({ root, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'a', direction: -1 }))
      .toEqual({ sessionId: 'c' })
  })

  it('reports a painted boundary instead of jumping elsewhere', () => {
    const { workspace, catalog } = catalogs()
    const root = sidebarOf(['c', 'a'])
    // The catalog has neighbours beyond the painted rows; the sidebar does not.
    expect(clickTarget({ root, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'c', direction: -1 }))
      .toEqual({ hint: 'noPrev' })
    expect(clickTarget({ root, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'a', direction: 1 }))
      .toEqual({ hint: 'noNext' })
  })

  it('falls back to the catalog when the current row is not painted', () => {
    const { workspace, catalog } = catalogs()
    // A folded section hides the current row while other rows stay painted.
    const root = sidebarOf(['x', 'y'])
    // Catalog order is c, b, a: back from `b` is `c`, forward is `a`.
    expect(clickTarget({ root, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'b', direction: -1 }))
      .toEqual({ sessionId: 'c' })
    expect(clickTarget({ root, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'b', direction: 1 }))
      .toEqual({ sessionId: 'a' })
  })

  it('falls back with no rendering at all', () => {
    const { workspace, catalog } = catalogs()
    const input = { root: undefined, workspaceSnapshot: workspace, sessionSnapshot: catalog, currentId: 'b' }
    expect(clickTarget({ ...input, direction: 1 })).toEqual({ sessionId: 'a' })
    expect(clickTarget({ ...input, direction: -1, currentId: 'c' })).toEqual({ hint: 'noPrev' })
    expect(clickTarget({ ...input, direction: 1, currentId: 'a' })).toEqual({ hint: 'noNext' })
    expect(clickTarget({ ...input, direction: -1, currentId: 'stray' })).toEqual({ hint: 'noPrev' })
    expect(clickTarget({ ...input, direction: 1, currentId: 'stray' })).toEqual({ hint: 'noNext' })
  })
})
