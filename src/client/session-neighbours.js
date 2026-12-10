// Previous/next Session navigation inside the Workspace that owns the current
// Session — the pair the composer quick actions put beside Compact and Skills.
//
// The Client Session catalog exposes no navigation of its own ("navigation
// belongs to view owners"), and the Workspace browser keeps its ordering in
// browser-local UI state that no other plugin can read. `WorkspaceView
// .sessionIds` is the Host's manual order for the Workspace, which is the order
// the sidebar renders unless that browser was switched to recency: the closest
// stable definition of "the previous/next Session here", with no UI store of
// its own to keep in sync.
//
// Membership mirrors the sidebar's top-level rows: an archived Session keeps no
// usable slot, a direct-parent subagent is reached through its parent, and only
// the selected blank Session counts as a row of its own.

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
 * Resolve the previous and next Session of the Workspace that owns one Session.
 * @param workspaceSnapshot - Workspace Controller snapshot: membership, manual order, archive and pin sets.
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
  const members = workspace.sessionIds.flatMap((id) => {
    const summary = sessionSnapshot.byId[id]
    return summary === undefined || !isRow(summary, currentId, archived) ? [] : [summary]
  })
  // Pinned rows lead their sidebar section, so they lead this order too; the
  // Host's manual order stays intact inside each partition.
  const pinned = new Set(workspaceSnapshot.pinnedSessionIds)
  const ordered = [
    ...members.filter(summary => pinned.has(summary.id)),
    ...members.filter(summary => !pinned.has(summary.id)),
  ]
  const index = ordered.findIndex(summary => summary.id === currentId)
  // The current Session is archived, or its own row is not visible: neither
  // button has a target to name.
  if (index < 0) return NO_NEIGHBOURS
  return { prev: ordered[index - 1], next: ordered[index + 1] }
}
