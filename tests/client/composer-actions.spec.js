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
})

/** One SkillEntry-shaped row; `description` stays optional like the contract. */
function skill(name, description) {
  return { name, description, modelInvocable: false }
}

/** Input-state selector hook: plain function, the spec re-renders to publish changes. */
function inputHook(state) {
  return selector => selector(state)
}

/** InputActions fake: records the two verbs the row uses and the insertion span. */
function fakeActions() {
  const calls = []
  return {
    calls,
    captureInsertion: () => ({ from: 0, to: 0, rev: 3 }),
    setDraft(value) {
      calls.push(['setDraft', value])
    },
    submit() {
      calls.push(['submit'])
    },
    insertText(value, span) {
      calls.push(['insertText', value, span])
      return true
    },
  }
}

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
    menu: () => q(view.container, '.gantt-ca-menu'),
    items: () => qa(view.container, '.gantt-ca-item'),
    hint: () => text(view.container, '.gantt-ca-hint'),
  }
}

describe('composer quick actions: compact', () => {
  it('resolves the command claim, then submits the /compact draft', async () => {
    const claims = []
    const triggers = {
      resolveClaim(token, signal) {
        claims.push({ token, aborted: signal.aborted })
        return Promise.resolve({ name: 'compact', token: '/compact' })
      },
    }
    const row = mountRow({ services: { inputTriggers: triggers } })
    expect(row.compact().disabled).toBe(false)
    click(row.compact())
    await flush()
    expect(claims).toHaveLength(1)
    expect(claims[0].token).toBe('/compact')
    expect(row.actions.calls).toEqual([['setDraft', '/compact'], ['submit']])
    expect(row.hint()).toBeNull()
  })

  it('refuses when no trigger source claims the token', async () => {
    const triggers = { resolveClaim: () => Promise.resolve(undefined) }
    const row = mountRow({ services: { inputTriggers: triggers } })
    click(row.compact())
    await flush()
    expect(row.actions.calls).toEqual([])
    expect(row.hint()).toBe('This deployment has no /compact command')
  })

  it('refuses when the host exposes no trigger controller', async () => {
    const row = mountRow()
    click(row.compact())
    await flush()
    expect(row.actions.calls).toEqual([])
    expect(row.hint()).toBe('This deployment has no /compact command')
  })

  it('refuses when the host exposes no optional-service resolver at all', async () => {
    const row = mountRow({ withoutGet: true })
    click(row.compact())
    await flush()
    expect(row.actions.calls).toEqual([])
    expect(row.hint()).toBe('This deployment has no /compact command')
  })

  it('reports a claim warmup failure instead of sending a plain message', async () => {
    const triggers = { resolveClaim: () => Promise.reject(new Error('catalog down')) }
    const row = mountRow({ services: { inputTriggers: triggers } })
    click(row.compact())
    await flush()
    expect(row.actions.calls).toEqual([])
    expect(row.hint()).toBe('The compact command did not start; try again')
  })

  it('stays disabled while the composer holds a draft', async () => {
    const triggers = { resolveClaim: () => Promise.resolve({ name: 'compact' }) }
    const row = mountRow({ services: { inputTriggers: triggers }, state: { draft: 'hello' } })
    expect(row.compact().disabled).toBe(true)
    expect(row.compact().title).toBe('Clear the composer (text and attachments) first')
    click(row.compact())
    await flush()
    expect(row.actions.calls).toEqual([])
  })

  it('stays disabled while the composer holds attachments', () => {
    const row = mountRow({ state: { attachmentIds: ['a1'] } })
    expect(row.compact().disabled).toBe(true)
    expect(row.compact().title).toBe('Clear the composer (text and attachments) first')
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

  it('shows the in-flight title and ignores a second press while the claim resolves', async () => {
    let release
    const triggers = {
      resolveClaim: () => new Promise((resolve) => {
        release = resolve
      }),
    }
    const row = mountRow({ services: { inputTriggers: triggers } })
    click(row.compact())
    expect(row.compact().disabled).toBe(true)
    expect(row.compact().title).toBe('Compacting…')
    click(row.compact())
    release({ name: 'compact' })
    await flush()
    expect(row.actions.calls).toEqual([['setDraft', '/compact'], ['submit']])
    expect(row.compact().disabled).toBe(false)
  })

  it('gives up when the claim warmup outlives the timeout', async () => {
    vi.useFakeTimers()
    const triggers = {
      resolveClaim: (token, signal) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('claim warmup timed out')))
      }),
    }
    const row = mountRow({ services: { inputTriggers: triggers } })
    click(row.compact())
    await flushMicrotasks()
    expect(row.compact().title).toBe('Compacting…')
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    await flushMicrotasks()
    expect(row.actions.calls).toEqual([])
    expect(row.hint()).toBe('The compact command did not start; try again')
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
