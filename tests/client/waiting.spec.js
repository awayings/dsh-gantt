// Client rendering of the waiting status and the blocking task: stats, bars,
// row chips, and the blocked-reason field in the create/edit dialog.
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import {
  buttonByText,
  click,
  dialog,
  flush,
  installFetch,
  jsonResponse,
  mount,
  q,
  qa,
  requestBody,
  row,
  setField,
  setupApp,
  text,
  unmountAll,
} from './harness.js'

const TREE = 'api/gantt/tree'
const STATUS = 'api/gantt/task/status'
const TASKS = 'api/gantt/tasks'
const UPDATE = 'api/gantt/task/update'

afterEach(unmountAll)

const TODAY = '2026-11-18'

/** One task row in the shape the tree route returns. @param {Record<string, any>} fields */
function node(fields) {
  return {
    id: 'x',
    parentId: null,
    title: 'Task',
    description: '',
    status: 'todo',
    progress: 0,
    startDate: '2026-11-01',
    endDate: '2026-11-05',
    sortOrder: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    kind: 'task',
    ref: '',
    state: '',
    lane: '',
    dep: '',
    doneWhen: '',
    landing: '',
    estimate: '',
    category: '',
    inspiration: '',
    links: [],
    tags: [],
    source: 'manual',
    workSessionId: null,
    operatorId: '',
    completedById: '',
    report: '',
    blockedReason: '',
    blockedBy: null,
    number: '1',
    hasChildren: false,
    children: [],
    ...fields,
  }
}

/** A tree with one waiting leaf, one blocked leaf, and the blocked parent that
 * rolls up around them. */
function waitingTree() {
  const blocked = node({
    id: 'c2',
    number: '1.2',
    title: 'Build UI',
    status: 'blocked',
    progress: 0,
    startDate: '2026-11-02',
    endDate: '2026-11-04',
    parentId: 'p1',
    blockedReason: 'waiting on ops',
  })
  const blockedBy = { id: 'c2', number: '1.2', title: 'Build UI', reason: 'waiting on ops' }
  blocked.blockedBy = { ...blockedBy }
  const waiter = node({
    id: 'c1',
    number: '1.1',
    title: 'Verify build',
    status: 'waiting',
    progress: 100,
    startDate: '2026-11-16',
    endDate: '2026-11-17',
    parentId: 'p1',
  })
  return [
    node({
      id: 'p1',
      number: '1',
      title: 'Release 2.0',
      status: 'blocked',
      progress: 50,
      startDate: '2026-11-01',
      endDate: '2026-11-04',
      hasChildren: true,
      blockedBy,
      children: [waiter, blocked, node({
        id: 'legacy',
        number: '1.3',
        title: 'Old stuck',
        status: 'blocked',
        startDate: '2026-11-01',
        endDate: '2026-11-02',
        parentId: 'p1',
        blockedReason: '',
        blockedBy: { id: 'legacy', number: '1.3', title: 'Old stuck', reason: '' },
      })],
    }),
  ]
}

function payload() {
  return {
    ok: true,
    today: TODAY,
    statuses: ['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'],
    tasks: waitingTree(),
    stats: { total: 4, done: 0, inProgress: 0, waiting: 1, blocked: 3, overdue: 0, progress: 0 },
  }
}

async function render(routes = {}) {
  const fetchState = installFetch({
    [TREE]: () => jsonResponse(payload()),
    [STATUS]: () => jsonResponse({ ok: true, task: {} }),
    [TASKS]: () => jsonResponse({ ok: true, task: { id: 'new' } }, 201),
    [UPDATE]: () => jsonResponse({ ok: true, task: { id: 'p1' } }),
    ...routes,
  })
  const app = setupApp()
  const view = mount(createElement(app.page().component))
  await flush()
  return { ...fetchState, app, view }
}

/** The dialog's blocked-reason textarea, or null while it is hidden. */
function reasonField(view) {
  return q(view.container, '.gantt-dialog textarea[data-field="blockedReason"]')
}

describe('waiting tasks on the Gantt page', () => {
  it('counts waiting in the stats bar', async () => {
    const { view } = await render()
    const stat = q(view.container, '.gantt-stat[data-stat="waiting"]')
    expect(stat).not.toBeNull()
    expect(stat.textContent).toContain('Awaiting verification')
    expect(q(stat, 'b')?.textContent).toBe('1')
  })

  it('renders the waiting pill and never marks a waiting bar overdue', async () => {
    const { view } = await render()
    const waiter = row(view.container, '1.1 Verify build')
    expect(q(waiter, '.gantt-bar')?.getAttribute('data-status')).toBe('waiting')
    expect(q(waiter, '.gantt-bar')?.getAttribute('data-overdue')).toBeNull()
    expect(text(waiter, '.gantt-status-label')).toBe('Awaiting verification')
  })

  it('names the blocking task on a rolled-up branch and on a legacy row', async () => {
    const { view } = await render()
    const chips = qa(row(view.container, '1 Release 2.0'), '.gantt-row-blocked').map(chip => chip.textContent)
    expect(chips).toEqual(['Blocked by 1.2: Build UI (waiting on ops)'])
    const leafChips = qa(row(view.container, '1.2 Build UI'), '.gantt-row-blocked').map(chip => chip.textContent)
    expect(leafChips).toEqual(['Blocked by 1.2: Build UI (waiting on ops)'])
    const legacy = qa(row(view.container, '1.3 Old stuck'), '.gantt-row-blocked').map(chip => chip.textContent)
    expect(legacy).toEqual(['Blocked by 1.3: Old stuck (no reason given)'])
  })
})

describe('blocked reason in the task dialog', () => {
  it('reveals the field for blocked, validates it, and posts it', async () => {
    const { calls, view } = await render()
    click(buttonByText(view.container, 'New task'))
    const title = q(view.container, '.gantt-dialog input.gantt-input:not([type])')
    const status = qa(view.container, '.gantt-dialog .gantt-select')[1]
    setField(title, 'Plan release')
    expect(reasonField(view)).toBeNull()
    setField(status, 'blocked', 'change')
    expect(reasonField(view)).not.toBeNull()
    click(buttonByText(view.container, 'Create'))
    expect(q(view.container, '.gantt-form-error').textContent).toBe('Explain what the task is blocked on.')
    setField(reasonField(view), '  waiting on ops  ')
    click(buttonByText(view.container, 'Create'))
    await flush()
    const post = requestBody(calls.find(call => call.path === TASKS))
    expect(post.status).toBe('blocked')
    expect(post.blockedReason).toBe('waiting on ops')
  })

  it('clears the field when the status leaves blocked', async () => {
    const { view } = await render()
    click(buttonByText(view.container, 'New task'))
    const status = qa(view.container, '.gantt-dialog .gantt-select')[1]
    setField(status, 'blocked', 'change')
    setField(reasonField(view), 'temporary')
    setField(status, 'done', 'change')
    expect(reasonField(view)).toBeNull()
    setField(status, 'blocked', 'change')
    expect(reasonField(view)?.value).toBe('')
  })

  it('prefills a stored reason when editing a blocked task', async () => {
    const { view } = await render()
    click(row(view.container, '1.2 Build UI'))
    expect(dialog(view.container)).not.toBeNull()
    expect(reasonField(view)?.value).toBe('waiting on ops')
  })

  it('prefills an empty reason for a legacy blocked row', async () => {
    const { view } = await render()
    click(row(view.container, '1.3 Old stuck'))
    expect(reasonField(view)?.value).toBe('')
    expect(reasonField(view)?.getAttribute('placeholder')).toBe('What is it stuck on?')
  })

  it('offers waiting in the status select', async () => {
    const { view } = await render()
    click(buttonByText(view.container, 'New task'))
    const status = qa(view.container, '.gantt-dialog .gantt-select')[1]
    const options = [...status.querySelectorAll('option')].map(option => option.value)
    expect(options).toEqual(['todo', 'in_progress', 'waiting', 'blocked', 'done', 'cancelled'])
  })

  it('cycles a waiting task straight to done', async () => {
    const { calls, view } = await render()
    click(q(row(view.container, '1.1 Verify build'), '.gantt-status'))
    await flush()
    const bodies = calls.filter(call => call.path === STATUS).map(requestBody)
    expect(bodies).toEqual([{ id: 'c1', status: 'done' }])
  })
})
