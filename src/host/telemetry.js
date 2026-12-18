// Usage telemetry helpers for the assistant tools. Every event is keyed by the
// calling DSH conversation and turn; calls without a conversation (unit
// harnesses, direct invocation) are not recorded because the health monitor
// reports conversations, not harnesses.

/** @typedef {import('./store.js').GanttStore} GanttStore */
/** @typedef {import('./tree/classify.js').LandingDecision} LandingDecision */
/** @typedef {import('./tree/classify.js').LandingEmpty} LandingEmpty */

/**
 * Session id of the conversation driving one tool call, or '' when the call has
 * no agent session (unit harness, direct invocation).
 * @param {any} exec
 * @returns {string}
 */
export function sessionIdOf(exec) {
  const id = exec?.agent?.session?.id
  return typeof id === 'string' ? id : ''
}

/**
 * Agent preset id of the conversation driving one tool call, or '' when it is
 * unavailable (manual calls, older host records, unit harnesses).
 * @param {any} exec
 * @returns {string}
 */
export function agentPresetOf(exec) {
  const preset = exec?.agent?.session?.header?.agentPreset
  return typeof preset === 'string' ? preset : ''
}

/** Turn index that owns the current tool call, read from the durable log so it
 * survives a resume; null when the session is unavailable.
 * @param {any} exec
 * @returns {number | null}
 */
export function currentTurn(exec) {
  const session = exec?.agent?.session
  if (typeof session?.snapshotEvents !== 'function') return null
  const start = session.snapshotEvents().findLast(/** @param {any} event */ event => event?.type === 'turn/start')
  return start?.data?.turn ?? null
}

/**
 * Record one usage event for the calling conversation.
 * @param {GanttStore} store
 * @param {any} exec
 * @param {{ kind: string, tool: string, taskId?: string, result?: string, meta?: Record<string, unknown> }} entry
 * @returns {void}
 */
export function noteUsage(store, exec, entry) {
  const sessionId = sessionIdOf(exec)
  if (sessionId === '') return
  store.recordUsage({
    kind: entry.kind,
    tool: entry.tool,
    sessionId,
    turn: currentTurn(exec),
    taskId: entry.taskId ?? '',
    result: entry.result ?? '',
    meta: entry.meta ?? {},
  })
}

/**
 * Compact one landing score for telemetry.
 * @param {any} score
 * @returns {{ id: string, score: number, cos: number, edit: number } | null}
 */
function scoreEntry(score) {
  return score === null || score === undefined
    ? null
    : { id: score.id, score: score.score, cos: score.cos, edit: score.edit }
}

/**
 * Record one classifier answer: the query shape, the decision, the candidates
 * the model may choose from in round two, and the scores the rules read.
 * @param {GanttStore} store
 * @param {any} exec
 * @param {string} tool
 * @param {'write' | 'suggest' | 'context_for'} purpose
 * @param {string} queryTitle
 * @param {LandingDecision | LandingEmpty} decision
 * @param {Record<string, unknown>} [extra]
 * @returns {void}
 */
export function noteClassification(store, exec, tool, purpose, queryTitle, decision, extra = {}) {
  const scores = decision.scores
  noteUsage(store, exec, {
    kind: 'classify',
    tool,
    taskId: decision.attachId ?? '',
    result: decision.decision,
    meta: {
      purpose,
      decision: decision.decision,
      decisive: decision.decisive,
      weak: decision.weak,
      queryTitle: queryTitle.slice(0, 120),
      candidates: decision.candidates.map(candidate => ({
        id: candidate.id,
        as: candidate.as,
        siblingOfId: candidate.siblingOfId ?? null,
        score: candidate.score,
      })),
      scores: {
        best: scoreEntry(scores.best),
        parent: scoreEntry(scores.parent),
        rival: scoreEntry(scores.rival),
        branch: scoreEntry(scores.branch),
      },
      ...extra,
    },
  })
}

/**
 * Record one successful explicit write so a refused landing can be paired with
 * the round-two choice it caused.
 * @param {GanttStore} store
 * @param {any} exec
 * @param {string} tool
 * @param {'track' | 'create' | 'capture'} purpose
 * @param {string | null | undefined} attachId the container the write landed in
 * @param {string | null} targetId the task referenced directly by the caller
 * @returns {void}
 */
export function noteResolution(store, exec, tool, purpose, attachId, targetId) {
  noteUsage(store, exec, {
    kind: 'resolve',
    tool,
    taskId: attachId ?? '',
    result: 'resolved',
    meta: { purpose, attachId: attachId ?? '', targetId: targetId ?? '' },
  })
}
