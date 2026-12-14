import { describe, expect, it, vi } from 'vitest'
import { currentTurn, noteClassification, noteResolution, noteUsage, sessionIdOf } from '../../src/host/telemetry.js'

/** Minimal exec carrying a session id and an optional durable event log. */
function execWith(id, events) {
  const session = { id }
  if (events !== undefined) session.snapshotEvents = () => events
  return { agent: { session } }
}

describe('telemetry helpers', () => {
  it('reads session ids and turn numbers defensively', () => {
    expect(sessionIdOf(execWith('s1'))).toBe('s1')
    expect(sessionIdOf(execWith(5))).toBe('')
    expect(sessionIdOf({})).toBe('')
    expect(sessionIdOf(undefined)).toBe('')

    expect(currentTurn(execWith('s1'))).toBe(null)
    expect(currentTurn(execWith('s1', [{ type: 'turn/start', data: { turn: 3 } }, { type: 'turn/start', data: { turn: 4 } }]))).toBe(4)
    expect(currentTurn(execWith('s1', [{ type: 'turn/start' }]))).toBe(null)
    expect(currentTurn(execWith('s1', [{ type: 'message' }]))).toBe(null)
    expect(currentTurn({ agent: { session: { id: 's1', snapshotEvents: undefined } } })).toBe(null)
  })

  it('records usage only for conversations and fills defaults', () => {
    const store = /** @type {any} */ ({ recordUsage: vi.fn() })
    noteUsage(store, { agent: { session: { id: '' } } }, { kind: 'context', tool: 'gantt_context' })
    expect(store.recordUsage).not.toHaveBeenCalled()

    const exec = execWith('s1', [{ type: 'turn/start', data: { turn: 2 } }])
    noteUsage(store, exec, { kind: 'context', tool: 'gantt_context' })
    expect(store.recordUsage).toHaveBeenLastCalledWith({
      kind: 'context',
      tool: 'gantt_context',
      sessionId: 's1',
      turn: 2,
      taskId: '',
      result: '',
      meta: {},
    })
    noteUsage(store, exec, {
      kind: 'resolve',
      tool: 'gantt_track',
      taskId: 't1',
      result: 'resolved',
      meta: { purpose: 'track' },
    })
    expect(store.recordUsage).toHaveBeenLastCalledWith(expect.objectContaining({
      taskId: 't1',
      result: 'resolved',
      meta: { purpose: 'track' },
    }))
  })

  it('records classifier answers with scores, candidates, and extras', () => {
    const store = /** @type {any} */ ({ recordUsage: vi.fn() })
    const exec = execWith('s1', [{ type: 'turn/start', data: { turn: 1 } }])
    const longTitle = 'x'.repeat(200)
    noteClassification(store, exec, 'gantt_create_task', 'write', longTitle, {
      decision: 'child',
      attachId: 't1',
      decisive: true,
      weak: false,
      reason: 'specific',
      candidates: [],
      scores: {
        best: { id: 't1', cos: 0.4, edit: 0.2, score: 0.43 },
        parent: null,
        rival: undefined,
        branch: null,
      },
    })
    expect(store.recordUsage).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'classify',
      tool: 'gantt_create_task',
      taskId: 't1',
      result: 'child',
      meta: expect.objectContaining({
        purpose: 'write',
        decision: 'child',
        decisive: true,
        queryTitle: 'x'.repeat(120),
        candidates: [],
        scores: {
          best: { id: 't1', score: 0.43, cos: 0.4, edit: 0.2 },
          parent: null,
          rival: null,
          branch: null,
        },
      }),
    }))

    noteClassification(store, exec, 'gantt_suggest_landing', 'suggest', 'new work', {
      decision: 'ambiguous',
      attachId: null,
      decisive: false,
      weak: true,
      reason: 'tie',
      candidates: [
        { id: 'a', as: 'child', siblingOfId: null, score: 0.3 },
        { id: 'b', as: 'sibling', siblingOfId: 'c', score: 0.2 },
      ],
      scores: { best: null, parent: null, rival: null, branch: null },
    }, { createdTaskId: 't2' })
    expect(store.recordUsage).toHaveBeenLastCalledWith(expect.objectContaining({
      result: 'ambiguous',
      meta: expect.objectContaining({
        createdTaskId: 't2',
        candidates: [
          { id: 'a', as: 'child', siblingOfId: null, score: 0.3 },
          { id: 'b', as: 'sibling', siblingOfId: 'c', score: 0.2 },
        ],
      }),
    }))
  })

  it('records resolution shapes for explicit writes', () => {
    const store = /** @type {any} */ ({ recordUsage: vi.fn() })
    const exec = execWith('s1', [])
    noteResolution(store, exec, 'gantt_track', 'track', 't1', 't1')
    expect(store.recordUsage).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'resolve',
      tool: 'gantt_track',
      taskId: 't1',
      result: 'resolved',
      meta: { purpose: 'track', attachId: 't1', targetId: 't1' },
    }))
    noteResolution(store, exec, 'gantt_create_task', 'create', null, null)
    expect(store.recordUsage).toHaveBeenLastCalledWith(expect.objectContaining({
      taskId: '',
      meta: { purpose: 'create', attachId: '', targetId: '' },
    }))
  })
})
