// Previous/next Session navigation over what the Workspace sidebar actually
// shows — the pair the composer quick actions put beside Compact and Skills.
//
// Order is read where the user sees it: the sidebar renders one row per Session
// with `data-row-key="session:<id>"` under `[data-sidebar-list-area]`
// (`client/ui-workspace/src/client/rows/Rows.tsx`), so the rows in document
// order ARE the displayed order, whatever grouping, order mode or fold state
// produced it. That beats re-deriving the order from catalogs: the Workspace
// browser keeps `groupBy`/`orderBy`/manual drag positions in browser-local UI
// storage no other plugin can read, and a re-derivation would silently walk an
// order the sidebar is not showing.
//
// The DOM is not always there (narrow layout, folded group holding the current
// row, a sidebar that has not painted yet), so the pair falls back to the
// Workspace's own membership plus each Session's `updatedAt`, which reproduces
// the browser's default recency section (`orderByRecency`, `sectionMembers`,
// `sessionVisible` in `client/ui-workspace/src/client/tree.ts`).
//
// Callers recompute on every click instead of caching a pair: both the sidebar
// order and the catalogs move whenever a Session starts, finishes or gets
// renamed.

/** Prefix of one sidebar Session row's `data-row-key`. */
const ROW_KEY_PREFIX = 'session:'
/** Marks the sidebar's scrolling list, the scope rows are read from. */
const LIST_AREA_SELECTOR = '[data-sidebar-list-area]'
/** One sidebar Session row, in document (that is, display) order. */
const ROW_SELECTOR = `[data-row-key^="${ROW_KEY_PREFIX}"]`

/** Ordering result: the two members adjacent to one Session, absent at a boundary. */
export const NO_NEIGHBOURS = { prev: undefined, next: undefined }

/**
 * Whether one catalogued Session is an ordinary top-level row of its Workspace.
 * @param summary - catalog row for the member.
 * @param currentId - Session the order is centered on.
 * @param archived - registry-global archive set.
 * @returns true when the row may appear as a neighbour.
 */
function isRow(summary, currentId, archived) {
  if (summary.origin === 'subagent') return false
  if (summary.blank === true && summary.id !== currentId) return false
  return !archived.has(summary.id)
}

/**
 * Newest first, with Session identity as the deterministic tie-break.
 * @param left - one visible row.
 * @param right - another visible row.
 * @returns the comparator result.
 */
function byRecency(left, right) {
  if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt
  return left.id.localeCompare(right.id)
}

/**
 * Read the Session ids the sidebar displays, in display order.
 * @param root - document (or any node with the sidebar beneath it); absent before the UI mounts.
 * @returns the displayed ids, or undefined when the sidebar shows no Session row.
 */
export function displayedSessionIds(root) {
  if (root === undefined || root === null || typeof root.querySelector !== 'function') return undefined
  const scope = root.querySelector(LIST_AREA_SELECTOR) ?? root
  if (typeof scope.querySelectorAll !== 'function') return undefined
  const ids = []
  for (const row of scope.querySelectorAll(ROW_SELECTOR)) {
    const key = typeof row.getAttribute === 'function' ? row.getAttribute('data-row-key') : undefined
    if (typeof key !== 'string' || !key.startsWith(ROW_KEY_PREFIX)) continue
    ids.push(key.slice(ROW_KEY_PREFIX.length))
  }
  return ids.length === 0 ? undefined : ids
}

/**
 * Resolve the previous and next Session of the Workspace that owns one Session.
 * @param workspaceSnapshot - Workspace Controller snapshot: membership, archive and pin sets.
 * @param sessionSnapshot - Session Controller list snapshot: one row per catalogued Session.
 * @param currentId - Session the pair is centered on.
 * @returns the adjacent members in display order, each absent at a boundary.
 */
export function sessionNeighbours(workspaceSnapshot, sessionSnapshot, currentId) {
  const workspace = workspaceSnapshot.items.find(candidate => candidate.sessionIds.includes(currentId))
  // A Session outside every Workspace (or one whose row has not been pulled
  // yet) has no ordered membership to walk.
  if (workspace === undefined) return NO_NEIGHBOURS
  const archived = new Set(workspaceSnapshot.archivedSessionIds)
  const pinned = new Set(workspaceSnapshot.pinnedSessionIds)
  const placeholders = []
  const leading = []
  const rest = []
  for (const id of workspace.sessionIds) {
    const summary = sessionSnapshot.byId[id]
    if (summary === undefined || !isRow(summary, currentId, archived)) continue
    if (summary.blank === true) placeholders.push(summary)
    else if (pinned.has(id)) leading.push(summary)
    else rest.push(summary)
  }
  // Same three-way partition as the sidebar's section: the selected New
  // Session row, then pinned rows, then everything else, each newest first.
  const ordered = [...placeholders, ...leading.sort(byRecency), ...rest.sort(byRecency)]
  const index = ordered.findIndex(summary => summary.id === currentId)
  // The current Session is archived, or its own row is not visible: neither
  // button has a target to name.
  if (index < 0) return NO_NEIGHBOURS
  return { prev: ordered[index - 1], next: ordered[index + 1] }
}

/**
 * Pick the Session one arrow click opens: the neighbour the sidebar displays
 * when the current row is among the displayed rows, otherwise the neighbour
 * the catalog order derives.
 * @param input - click context: sidebar root, both catalog snapshots, the current Session and the direction.
 * @returns the Session to open, or the hint key explaining why there is none.
 */
export function clickTarget(input) {
  const { root, workspaceSnapshot, sessionSnapshot, currentId, direction } = input
  const shown = displayedSessionIds(root)
  const index = shown === undefined ? -1 : shown.indexOf(currentId)
  if (index >= 0) {
    const displayed = shown[index + direction]
    return displayed === undefined
      ? { hint: direction < 0 ? 'noPrev' : 'noNext' }
      : { sessionId: displayed }
  }
  const pair = sessionNeighbours(workspaceSnapshot, sessionSnapshot, currentId)
  const neighbour = direction < 0 ? pair.prev : pair.next
  return neighbour === undefined
    ? { hint: direction < 0 ? 'noPrev' : 'noNext' }
    : { sessionId: neighbour.id }
}
