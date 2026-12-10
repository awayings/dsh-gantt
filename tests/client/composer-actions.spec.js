import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerActions } from '../../src/client/composer-actions.js'
import { h } from '../../src/client/dom.js'
import { DICTS } from '../../src/client/i18n/index.js'
import { click, flush, flushMicrotasks, keydown, mount, mouseEvent, q, qa, text, unmountAll, setupApp } from './harness.js'

const DOCK = 'conversation.input.dock:gantt-composer-actions'

afterEach(() => {
  unmountAll()
  vi.useRealTimers()
  document.querySelector('[data-sidebar-list-area]')?.remove()
})

/** One SkillEntry-shaped row; `description` stays optional like the contract. */
function skill(name, description) {
  return { name, description, modelInvocable: false }
}

/** Input-state selector hook: plain function, the spec re-renders to publish changes. */
function inputHook(state) {
  return selector => selector(state)
}

/** InputActions fake: records the one composer verb the row still uses. */
function fakeActions() {
  const calls = []
  return {
    calls,
    captureInsertion: () => ({ from: 0, to: 0, rev: 3 }),
    insertText(value, span) {
      calls.push(['insertText', value, span])
      return true
    },
  }
}

/** commands Remote fake; `resolve` decides each `execute` settlement. */
function fakeCommandsRemote(resolve) {
  const calls = []
  return {
    calls,
    async execute(sessionId, line, attachments) {
      calls.push({ sessionId, line, attachments })
      return resolve(sessionId, line)
    },
  }
}

/** One successful `commands/execute` acknowledgement for `/compact`. */
const COMPACT_OK = { ok: true, value: { commandId: 'c1', result: { kind: 'success', text: 'Compacted 3 history items.' } } }

/** skills Remote fake; `resolve` decides each `list` settlement. */
function fakeSkillsRemote(resolve) {
  const calls = []
  return {
    calls,
    async list(request, signal) {
      calls.push({ request, signal })
      return resolve(request, signal)
    },
  }
}

/** Bare snapshot source: `getSnapshot`/`subscribe` are the whole service contract. */
function observableOf(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    put(next) {
      value = next
      for (const listener of listeners) listener()
    },
    listenerCount: () => listeners.size,
  }
}

/**
 * Workspace + Session catalogs over one Workspace, plus the two Workspace UI
 * verbs the row calls: `openSession` for the arrows and `startSession` for the
 * New Session button. `members` is the Workspace's membership; `rows` overrides
 * fields, recency included; `withoutStart` models a host whose Workspace UI
 * predates the creation verb.
 */
function fakeCatalog({ members = ['session-1', 'session-2'], rows = {}, refuse = false, refuseStart = false, withoutStart = false } = {}) {
  const workspaceList = observableOf({
    items: [{ workspaceId: 'ws-1', path: '/ws', title: 'ws', createdAt: '', updatedAt: '', sessionIds: members }],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'idle',
    phase: 'ready',
    error: null,
  })
  const byId = Object.fromEntries(members.map((id, index) => [id, {
    id,
    displayTitle: `title of ${id}`,
    // Members arrive in display order, so recency has to agree with it unless a
    // case overrides the timestamp.
    updatedAt: members.length - index,
    running: false,
    blank: false,
    ...(rows[id] ?? {}),
  }]))
  const sessionList = observableOf({ ids: members, byId, phase: 'ready', projectionsBySession: {} })
  const opened = []
  const started = []
  const uiWorkspace = {
    openSession(id) {
      if (refuse) throw new Error('selection refused')
      opened.push(id)
    },
  }
  if (!withoutStart) {
    uiWorkspace.startSession = (...args) => {
      if (refuseStart) throw new Error('creation refused')
      started.push(args)
    }
  }
  return {
    workspaceList,
    sessionList,
    opened,
    started,
    services: {
      workspaces: { list: workspaceList },
      sessions: { list: sessionList },
      uiWorkspace,
    },
  }
}

/** Mount the dock entry; returns the view plus the pieces a test asserts on. */
function mountRow({ locale = 'en', services = {}, state = {}, session = {}, actions = fakeActions(), withoutGet = false } = {}) {
  const app = setupApp({ locale, services })
  if (withoutGet) delete app.ctx.get
  const entry = app.registrations.get(DOCK)
  expect(entry).toBeDefined()
  const input = { draft: '', phase: 'plain', attachmentIds: [], ...state }
  const snapshot = { sessionId: 'session-1', running: false, ...session }
  const element = entry.component({
    session: snapshot,
    input,
    useInput: inputHook(input),
    inputActions: actions,
  })
  const view = mount(element)
  return {
    app,
    view,
    actions,
    buttons: () => qa(view.container, '.gantt-ca-row .gantt-ca-btn'),
    compact: () => qa(view.container, '.gantt-ca-row .gantt-ca-btn')[0],
    skills: () => qa(view.container, '.gantt-ca-row .gantt-ca-btn')[1],
    prevArrow: () => qa(view.container, '.gantt-ca-row .gantt-ca-nav')[0],
    nextArrow: () => qa(view.container, '.gantt-ca-row .gantt-ca-nav')[1],
    newButton: () => q(view.container, '.gantt-ca-row .gantt-ca-new'),
    menu: () => q(view.container, '.gantt-ca-menu'),
    items: () => qa(view.container, '.gantt-ca-item'),
    hint: () => text(view.container, '.gantt-ca-hint'),
  }
}

describe('composer quick actions: compact', () => {
  it('fires the host /compact command without touching the composer', async () => {
    const commands = fakeCommandsRemote(() => COMPACT_OK)
    const row = mountRow({ services: { 'remote.commands': commands } })
    expect(row.compact().disabled).toBe(false)
    click(row.compact())
    await flush()
    expect(commands.calls).toEqual([{ sessionId: 'session-1', line: '/compact', attachments: [] }])
    expect(row.actions.calls).toEqual([])
    expect(row.hint()).toBeNull()
  })

  it('reports a deployment whose host resolves no /compact definition', async () => {
    const commands = fakeCommandsRemote(() => ({ ok: true, value: undefined }))
    const row = mountRow({ services: { 'remote.commands': commands } })
    click(row.compact())
    await flush()
    expect(row.hint()).toBe('This deployment has no /compact command')
  })

  it('reports a failed execution call', async () => {
    const commands = fakeCommandsRemote(() => ({ ok: false, error: { code: 'internal', message: 'boom' } }))
    const row = mountRow({ services: { 'remote.commands': commands } })
    click(row.compact())
    await flush()
    expect(row.hint()).toBe('The compact command did not start; try again')
  })

  it('surfaces the host refusal text verbatim', async () => {
    const refusal = 'Compaction is unavailable because this process has an active compaction, or the agent is not idle.'
    const commands = fakeCommandsRemote(() => ({
      ok: true, value: { commandId: 'c1', result: { kind: 'error', text: refusal } },
    }))
    const row = mountRow({ services: { 'remote.commands': commands } })
    click(row.compact())
    await flush()
    expect(row.hint()).toBe(refusal)
  })

  it('reports a transport rejection', async () => {
    const commands = fakeCommandsRemote(() => Promise.reject(new Error('socket closed')))
    const row = mountRow({ services: { 'remote.commands': commands } })
    click(row.compact())
    await flush()
    expect(row.hint()).toBe('The compact command did not start; try again')
  })

  it('refuses when the host exposes no commands remote', async () => {
    const row = mountRow()
    click(row.compact())
    await flush()
    expect(row.hint()).toBe('This deployment has no /compact command')
  })

  it('refuses when the host exposes no optional-service resolver at all', async () => {
    const row = mountRow({ withoutGet: true })
    click(row.compact())
    await flush()
    expect(row.hint()).toBe('This deployment has no /compact command')
  })

  it('stays enabled while the composer holds a draft it never touches', async () => {
    const commands = fakeCommandsRemote(() => COMPACT_OK)
    const row = mountRow({ services: { 'remote.commands': commands }, state: { draft: 'hello' } })
    expect(row.compact().disabled).toBe(false)
    click(row.compact())
    await flush()
    expect(commands.calls).toHaveLength(1)
    expect(row.actions.calls).toEqual([])
  })

  it('stays disabled while the agent is running', () => {
    const row = mountRow({ session: { running: true } })
    expect(row.compact().disabled).toBe(true)
    expect(row.compact().title).toBe('The agent is busy; compact once it is idle')
  })

  it('stays disabled while a submission is in flight', () => {
    const row = mountRow({ state: { phase: 'sending' } })
    expect(row.compact().disabled).toBe(true)
    expect(row.compact().title).toBe('The agent is busy; compact once it is idle')
  })

  it('shows the in-flight title and ignores a second press while the command runs', async () => {
    let release
    const commands = fakeCommandsRemote(() => new Promise((resolve) => {
      release = resolve
    }))
    const row = mountRow({ services: { 'remote.commands': commands } })
    click(row.compact())
    expect(row.compact().disabled).toBe(true)
    expect(row.compact().title).toBe('Compacting…')
    click(row.compact())
    release(COMPACT_OK)
    await flush()
    expect(commands.calls).toHaveLength(1)
    expect(row.compact().disabled).toBe(false)
  })

  it('titles the idle button with what it does', () => {
    const row = mountRow()
    expect(row.compact().title).toBe('Compact this conversation in one click (same as /compact)')
  })

  it('translates the label through the plugin dictionary', () => {
    const row = mountRow({ locale: 'zh' })
    expect(row.compact().textContent).toContain('压缩')
    expect(row.skills().textContent).toContain('技能')
  })
})

describe('composer quick actions: degraded hosts', () => {
  it('refuses both actions when no service resolver reaches the row', async () => {
    const actions = fakeActions()
    const input = { draft: '', phase: 'plain', attachmentIds: [] }
    const view = mount(h(ComposerActions, {
      session: { sessionId: 'session-1', running: false },
      input,
      useInput: inputHook(input),
      inputActions: actions,
      t: key => DICTS.en[key],
    }))
    click(qa(view.container, '.gantt-ca-row .gantt-ca-btn')[0])
    await flush()
    expect(text(view.container, '.gantt-ca-hint')).toBe('This deployment has no /compact command')
    click(qa(view.container, '.gantt-ca-row .gantt-ca-btn')[1])
    await flush()
    expect(text(view.container, '.gantt-ca-note')).toBe('This host has no skills service.')
    expect(actions.calls).toEqual([])
  })

  it('clears a refusal hint after the hint window', async () => {
    vi.useFakeTimers()
    const row = mountRow()
    click(row.compact())
    await flushMicrotasks()
    expect(row.hint()).toBe('This deployment has no /compact command')
    await act(async () => {
      vi.advanceTimersByTime(4000)
    })
    expect(row.hint()).toBeNull()
  })

  it('ignores a catalog rejection that lands after the abort', async () => {
    let fail
    const remote = {
      list() {
        return new Promise((resolve, reject) => {
          fail = reject
        })
      },
    }
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    row.view.unmount()
    fail(new Error('late'))
    await flush()
  })
})

describe('composer quick actions: skills', () => {
  it('lists the session skills sorted by name and inserts the picked literal', async () => {
    const remote = fakeSkillsRemote(() => ({
      ok: true,
      value: { skills: [skill('zebra', 'Last one'), skill('office', 'Office files')] },
    }))
    const row = mountRow({ services: { 'remote.skills': remote } })
    expect(row.menu()).toBeNull()
    click(row.skills())
    await flush()
    expect(remote.calls[0].request).toEqual({ sessionId: 'session-1' })
    expect(row.items().map(item => item.querySelector('.gantt-ca-name').textContent)).toEqual(['/office', '/zebra'])
    expect(row.items()[0].querySelector('.gantt-ca-desc').textContent).toBe('Office files')
    click(row.items()[1])
    expect(row.actions.calls).toEqual([['insertText', '/zebra ', { from: 0, to: 0, rev: 3 }]])
    expect(row.menu()).toBeNull()
  })

  it('shows loading while the catalog is in flight', async () => {
    let settle
    const remote = fakeSkillsRemote(() => new Promise((resolve) => {
      settle = resolve
    }))
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    expect(text(row.view.container, '.gantt-ca-note')).toBe('Loading skills…')
    settle({ ok: true, value: { skills: [skill('alpha', '')] } })
    await flush()
    expect(row.items()).toHaveLength(1)
    expect(row.items()[0].querySelector('.gantt-ca-desc')).toBeNull()
  })

  it('reports a host without the skill service', async () => {
    const row = mountRow()
    click(row.skills())
    await flush()
    expect(text(row.view.container, '.gantt-ca-note')).toBe('This host has no skills service.')
    expect(row.items()).toEqual([])
  })

  it('notes an empty catalog', async () => {
    const remote = fakeSkillsRemote(() => ({ ok: true, value: { skills: [] } }))
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    expect(text(row.view.container, '.gantt-ca-note')).toBe('No skills in this session.')
  })

  it('renders the failure state and retries into a listing', async () => {
    let attempt = 0
    const remote = fakeSkillsRemote(() => {
      attempt += 1
      if (attempt === 1) return { ok: false, error: { code: 'internal', message: 'boom' } }
      return { ok: true, value: { skills: [skill('alpha', 'First')] } }
    })
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    expect(text(row.view.container, '.gantt-ca-note')).toBe('Could not load the skills.')
    const retry = qa(row.view.container, '.gantt-ca-btn').find(button => button.textContent === 'Retry')
    click(retry)
    await flush()
    expect(row.items().map(item => item.querySelector('.gantt-ca-name').textContent)).toEqual(['/alpha'])
    expect(remote.calls).toHaveLength(2)
  })

  it('treats a thrown RPC as the failure state', async () => {
    const remote = fakeSkillsRemote(() => Promise.reject(new Error('offline')))
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    expect(text(row.view.container, '.gantt-ca-note')).toBe('Could not load the skills.')
  })

  it('closes on the toggle, on Escape and on an outside press but not an inside one', async () => {
    const remote = fakeSkillsRemote(() => ({ ok: true, value: { skills: [skill('alpha', 'First')] } }))
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    expect(row.menu()).not.toBeNull()
    click(row.skills())
    expect(row.menu()).toBeNull()

    click(row.skills())
    await flush()
    click(row.items()[0])
    expect(row.menu()).toBeNull()

    click(row.skills())
    await flush()
    mouseEvent(row.view.container.querySelector('.gantt-ca-row'), 'pointerdown')
    expect(row.menu()).not.toBeNull()
    mouseEvent(document.body, 'pointerdown')
    expect(row.menu()).toBeNull()

    click(row.skills())
    await flush()
    keydown(document, 'Enter')
    expect(row.menu()).not.toBeNull()
    keydown(document, 'Escape')
    expect(row.menu()).toBeNull()
  })

  it('aborts an in-flight catalog pull when the composer unmounts', async () => {
    const signals = []
    const remote = fakeSkillsRemote((request, signal) => new Promise((resolve) => {
      signals.push(signal)
      resolve({ ok: true, value: { skills: [skill('alpha', 'First')] } })
    }))
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    expect(signals[0].aborted).toBe(false)
    row.view.unmount()
    expect(signals[0].aborted).toBe(true)
  })

  it('drops a settlement from a pull that a later open aborted', async () => {
    const pendings = []
    const remote = {
      list(request, signal) {
        return new Promise((resolve) => {
          pendings.push({ resolve, signal })
        })
      },
    }
    const row = mountRow({ services: { 'remote.skills': remote } })
    click(row.skills())
    await flush()
    click(row.skills())
    click(row.skills())
    await flush()
    expect(pendings).toHaveLength(2)
    expect(pendings[0].signal.aborted).toBe(true)
    pendings[0].resolve({ ok: true, value: { skills: [skill('stale', 'Old')] } })
    await flush()
    expect(row.items()).toEqual([])
    pendings[1].resolve({ ok: true, value: { skills: [skill('fresh', 'New')] } })
    await flush()
    expect(row.items().map(item => item.querySelector('.gantt-ca-name').textContent)).toEqual(['/fresh'])
  })
})

/** Paint a sidebar list of Session rows, the order the arrows read on click. */
function paintSidebar(ids) {
  const area = document.createElement('div')
  area.setAttribute('data-sidebar-list-area', '')
  for (const id of ids) {
    const row = document.createElement('div')
    row.setAttribute('data-row-key', `session:${id}`)
    area.append(row)
  }
  document.body.append(area)
  return area
}

describe('composer quick actions: session navigation', () => {
  it('follows the sidebar it can see, not the catalog order', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2', 'session-3'] })
    // The sidebar shows a manual order the catalog cannot reproduce.
    paintSidebar(['session-3', 'session-1', 'session-2'])
    const row = mountRow({ services: catalog.services })
    click(row.nextArrow())
    click(row.prevArrow())
    expect(catalog.opened).toEqual(['session-2', 'session-3'])
  })

  it('reports a boundary of the painted list', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2'] })
    const area = paintSidebar(['session-1'])
    const row = mountRow({ services: catalog.services })
    click(row.nextArrow())
    expect(row.hint()).toBe('No next session in this workspace')
    expect(catalog.opened).toEqual([])
    area.remove()
    // With the list gone the catalogs answer again: `session-2` is next.
    click(row.nextArrow())
    expect(catalog.opened).toEqual(['session-2'])
  })

  it('walks to the neighbours of the current workspace', () => {
    const catalog = fakeCatalog({ members: ['session-3', 'session-1', 'session-2'] })
    const row = mountRow({ services: catalog.services })
    click(row.prevArrow())
    click(row.nextArrow())
    expect(catalog.opened).toEqual(['session-3', 'session-2'])
  })

  it('resolves the pair on click, not from the last render', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2'] })
    const row = mountRow({ services: catalog.services })
    // A Session the row never rendered with: the click has to see it.
    act(() => {
      catalog.workspaceList.put({
        ...catalog.workspaceList.getSnapshot(),
        items: [{
          workspaceId: 'ws-1',
          path: '/ws',
          title: 'ws',
          createdAt: '',
          updatedAt: '',
          sessionIds: ['session-1', 'session-2', 'session-3'],
        }],
      })
      const snapshot = catalog.sessionList.getSnapshot()
      catalog.sessionList.put({
        ...snapshot,
        ids: [...snapshot.ids, 'session-3'],
        byId: {
          ...snapshot.byId,
          // current Session in the middle of the new order: session-3, session-1, session-2
          'session-1': { ...snapshot.byId['session-1'], updatedAt: 5 },
          'session-2': { ...snapshot.byId['session-2'], updatedAt: 1 },
          'session-3': { id: 'session-3', displayTitle: 'title of session-3', updatedAt: 99, running: false, blank: false },
        },
      })
    })
    click(row.prevArrow())
    expect(catalog.opened).toEqual(['session-3'])
  })

  it('orders by recency rather than by membership', () => {
    const catalog = fakeCatalog({
      members: ['session-1', 'session-2', 'session-3'],
      rows: { 'session-1': { updatedAt: 1 }, 'session-2': { updatedAt: 9 }, 'session-3': { updatedAt: 5 } },
    })
    const row = mountRow({ services: catalog.services })
    // Display order is session-2, session-3, session-1: back from the current
    // Session reaches session-3, not the previous member.
    click(row.prevArrow())
    expect(catalog.opened).toEqual(['session-3'])
  })

  it('reports a boundary instead of jumping somewhere else', () => {
    const catalog = fakeCatalog({ members: ['session-1'] })
    const row = mountRow({ services: catalog.services })
    click(row.prevArrow())
    expect(row.hint()).toBe('No previous session in this workspace')
    click(row.nextArrow())
    expect(row.hint()).toBe('No next session in this workspace')
    expect(catalog.opened).toEqual([])
  })

  it('reads both catalogs on click and subscribes to neither', () => {
    const catalog = fakeCatalog()
    mountRow({ services: catalog.services })
    // Neighbours are not render state any more: nothing is held open.
    expect(catalog.workspaceList.listenerCount()).toBe(0)
    expect(catalog.sessionList.listenerCount()).toBe(0)
  })

  it('reports a deployment with no selection verb here', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2'] })
    const row = mountRow({
      services: { workspaces: catalog.services.workspaces, sessions: catalog.services.sessions },
    })
    click(row.nextArrow())
    expect(row.hint()).toBe('This deployment cannot switch sessions from here')
  })

  it('reports a host without the session catalog', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2'] })
    const row = mountRow({ services: { workspaces: catalog.services.workspaces } })
    click(row.nextArrow())
    expect(row.hint()).toBe('This deployment cannot switch sessions from here')
  })

  it('reports a host without the workspace catalog', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2'] })
    const row = mountRow({ services: { sessions: catalog.services.sessions } })
    click(row.nextArrow())
    expect(row.hint()).toBe('This deployment cannot switch sessions from here')
  })

  it('reports a selection the Workspace UI refused', () => {
    const catalog = fakeCatalog({ members: ['session-1', 'session-2'], refuse: true })
    const row = mountRow({ services: catalog.services })
    click(row.nextArrow())
    expect(row.hint()).toBe('Could not switch session; try again')
  })

  it('labels the arrows in Chinese', () => {
    const catalog = fakeCatalog()
    const row = mountRow({ locale: 'zh', services: catalog.services })
    expect(row.prevArrow().getAttribute('aria-label')).toBe('上一个会话')
    expect(row.nextArrow().getAttribute('aria-label')).toBe('下一个会话')
    // The visible words widen the hit area; the aria label keeps the sentence.
    expect(row.prevArrow().textContent).toBe('‹前')
    expect(row.nextArrow().textContent).toBe('›后')
  })
})

describe('composer quick actions: new session', () => {
  it('starts a Session where the selection already is', () => {
    const catalog = fakeCatalog()
    const row = mountRow({ services: catalog.services })
    click(row.newButton())
    // No workspace id: `startSession` resolves the current one itself, which is
    // also what the sidebar's own New Session button does.
    expect(catalog.started).toEqual([[]])
    expect(catalog.opened).toEqual([])
    expect(row.hint()).toBeNull()
  })

  it('stays usable after a creation the Workspace UI refused', () => {
    const catalog = fakeCatalog({ refuseStart: true })
    const row = mountRow({ services: catalog.services })
    click(row.newButton())
    expect(row.hint()).toBe('Could not start a session; try again')
  })

  it('reports a Workspace UI without the creation verb', () => {
    const catalog = fakeCatalog({ withoutStart: true })
    const row = mountRow({ services: catalog.services })
    click(row.newButton())
    expect(row.hint()).toBe('This deployment cannot start a session from here')
  })

  it('reports a host with no service resolver at all', () => {
    const row = mountRow({ withoutGet: true })
    click(row.newButton())
    expect(row.hint()).toBe('This deployment cannot start a session from here')
  })

  it('labels the button in Chinese', () => {
    const catalog = fakeCatalog()
    const row = mountRow({ locale: 'zh', services: catalog.services })
    expect(row.newButton().textContent).toBe('+新')
    expect(row.newButton().getAttribute('title')).toBe('在当前工作区新建会话')
  })
})

describe('composer quick actions: one row of buttons', () => {
  it('keeps every action in the same toolbar', () => {
    const catalog = fakeCatalog()
    const row = mountRow({ services: catalog.services })
    expect(row.buttons().map(button => button.textContent))
      .toEqual(['⇣Compact', '/Skills▾', '‹Prev', '›Next', '+New'])
    // One row means every button shares the toolbar as a direct child: a nested
    // cluster would wrap on its own and break the dock's flow contract.
    const toolbar = q(row.view.container, '.gantt-ca-row')
    expect(toolbar.getAttribute('role')).toBe('toolbar')
    for (const button of row.buttons()) expect(button.parentElement).toBe(toolbar)
  })
})

/** One rule block from the row's own style child, whitespace collapsed. */
function ruleOf(container, selector) {
  const sheet = q(container, 'style').textContent.replaceAll(/\s+/g, ' ')
  const start = sheet.indexOf(`${selector} {`)
  expect(start).toBeGreaterThan(-1)
  return sheet.slice(start, sheet.indexOf('}', start))
}

describe('composer quick actions: dock geometry', () => {
  it('keeps the row on the composer card width axis', () => {
    const row = mountRow()
    const track = ruleOf(row.view.container, '.gantt-ca')
    // The dock stack spans the whole column: reproducing the card's own width
    // axis (side clearance, capped by the card cap) is what lands the buttons
    // on the card's left stroke instead of the pane's edge.
    expect(track).toContain('width: calc(100% - 2 * var(--dsh-composer-side-clearance, 16px))')
    expect(track).toContain('max-width: var(--dsh-composer-card-max-width, 952px)')
    expect(track).toContain('margin: 0 auto')
  })

  it('stacks in flow with the other dock items instead of overlaying them', () => {
    const row = mountRow()
    click(row.skills())
    // The todo, goal and queue docks share this column; an out-of-flow row or
    // menu would cover them (and the docked composer clips fixed overlays).
    for (const selector of ['.gantt-ca', '.gantt-ca-menu']) {
      const rule = ruleOf(row.view.container, selector)
      expect(rule).not.toContain('position:')
      expect(rule).not.toContain('z-index:')
    }
    expect(ruleOf(row.view.container, '.gantt-ca')).toContain('flex: none')
    expect(ruleOf(row.view.container, '.gantt-ca-menu')).toContain('width: min(420px, 100%)')
  })
})
