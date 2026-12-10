// Composer quick actions: a one-click `/compact` and a dropdown over the
// Session's user-invocable skills, rendered in the `conversation.input.dock`
// list slot. That slot is one flex column above the composer card shared with
// the shell's todo, goal and queue docks, all of them in flow: this row only
// stacks, it never overlays them (so the menu expands in flow too — a fixed
// overlay would both collide with those docks and be clipped by the docked
// composer, see the slot contract).
//
// The two actions take deliberately different paths:
// - `/compact` is a bare host command (no free-form input), so it is fired
//   straight through `remote.commands.execute`, the same RPC the composer's
//   submit transaction ends on. The host appends `command/run`/`command/done`
//   itself, so the transcript renders the command node exactly as a typed
//   invocation would, and the composer draft is never touched. Going through
//   the composer instead cannot work: a bare command produces no
//   `leadingInput` claim, and `inputTriggers` exposes claims only on a
//   per-session controller that a slot without a session-scoped Context
//   cannot reach (`ctx.inputTriggers` is the root service: `registerSource`
//   plus `sessionOf(actx)`).
// - A skill pick only inserts its `/name ` literal, the same text the built-in
//   skill list inserts, and never sends on its own.
import { useEffect, useRef, useState } from 'react'
import { h } from './dom.js'

const COMPACT_TOKEN = '/compact'
/** Settled submit plane; anything else means the composer is mid-flight. */
const IDLE_PHASE = 'plain'
/** Inline hint lifetime for a refused action. */
const HINT_TIMEOUT_MS = 4000

const CSS = `
/* Left edge on the composer card's own stroke: the dock stack spans the whole
   column, so the row reproduces the card's width axis (side clearance, capped
   by the card cap) instead of stretching across the pane. */
.gantt-ca { display: block; flex: none; box-sizing: border-box; margin: 0 auto;
  width: calc(100% - 2 * var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 952px); }
.gantt-ca-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.gantt-ca-btn { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--dsh-content-font-size-secondary, 12px);
  white-space: nowrap; cursor: pointer; }
.gantt-ca-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.gantt-ca-btn:focus-visible { outline: none; box-shadow: 0 0 0 var(--dsw-focus-ring-width, 2px) var(--dsw-focus-ring-color); }
.gantt-ca-btn:disabled { opacity: .45; cursor: default; }
.gantt-ca-btn[aria-expanded="true"] { border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }
.gantt-ca-glyph { font-size: 11px; opacity: .8; }
.gantt-ca-caret { font-size: 9px; opacity: .7; }
.gantt-ca-hint { font-size: var(--dsh-content-font-size-secondary, 12px); color: var(--dsw-alias-label-tertiary); }
.gantt-ca-menu { display: flex; flex-direction: column; gap: 2px; margin-top: 6px; padding: 4px;
  width: min(420px, 100%);
  max-height: 264px; overflow-y: auto; border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .16); }
.gantt-ca-item { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%;
  padding: 6px 8px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent;
  color: inherit; font: inherit; text-align: left; cursor: pointer; }
.gantt-ca-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gantt-ca-item:focus-visible { outline: none; box-shadow: 0 0 0 var(--dsw-focus-ring-width, 2px) var(--dsw-focus-ring-color); }
.gantt-ca-name { font-size: var(--dsh-content-font-size-secondary, 12px); font-weight: 600; color: var(--dsw-alias-label-primary); }
.gantt-ca-desc { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--dsh-content-font-delta, 11px); color: var(--dsw-alias-label-tertiary); }
.gantt-ca-note { margin: 0; padding: 4px 8px; font-size: var(--dsh-content-font-size-secondary, 12px);
  color: var(--dsw-alias-label-tertiary); }
.gantt-ca-error { color: var(--dsw-alias-state-error-primary); }
`

/** Menu states: `cold` never opened, the rest mirror one fetch lifecycle. */
const COLD_MENU = { kind: 'cold', skills: [] }

/**
 * Floating quick actions above the main composer: one-click `/compact` plus a
 * dropdown of the skills this Session can invoke.
 * @param props - slot runtime values: owner `session`, standard `useInput` and
 * `inputActions`, the bound translator, and the optional-service resolver.
 */
export function ComposerActions(props) {
  const { session, useInput, inputActions, t, getService } = props
  const phase = useInput(state => state.phase)
  const [open, setOpen] = useState(false)
  const [menu, setMenu] = useState(COLD_MENU)
  const [pending, setPending] = useState(false)
  const [hint, setHint] = useState('')
  const root = useRef(null)
  const abort = useRef(null)

  useEffect(() => () => {
    if (abort.current !== null) abort.current.abort()
  }, [])

  // Escape and an outside press both close the menu without stealing focus.
  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (root.current !== null && !root.current.contains(event.target)) setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (hint === '') return undefined
    const timer = setTimeout(() => setHint(''), HINT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [hint])

  /** Pull the Session's user-invocable skills through the skill remote. */
  const loadSkills = async () => {
    const remote = getService === undefined ? undefined : getService('remote.skills')
    if (remote === undefined) {
      setMenu({ kind: 'unavailable', skills: [] })
      return
    }
    if (abort.current !== null) abort.current.abort()
    const controller = new AbortController()
    abort.current = controller
    setMenu({ kind: 'loading', skills: [] })
    try {
      const result = await remote.list({ sessionId: session.sessionId }, controller.signal)
      if (controller.signal.aborted) return
      if (!result.ok) {
        setMenu({ kind: 'error', skills: [] })
        return
      }
      const skills = [...result.value.skills].sort((left, right) => left.name.localeCompare(right.name))
      setMenu({ kind: 'ready', skills })
    } catch {
      if (!controller.signal.aborted) setMenu({ kind: 'error', skills: [] })
    }
  }

  const toggleSkills = () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    // Every open refetches: the catalog is cheap to pull and the user may have
    // installed a skill since. It never polls on its own.
    loadSkills()
  }

  /** Insert the `/name ` literal; the user still owns the send. */
  const pick = (name) => {
    const span = inputActions.captureInsertion()
    inputActions.insertText(`/${name} `, span)
    setOpen(false)
  }

  const compactDisabled = pending || session.running === true || phase !== IDLE_PHASE
  const compactTitle = () => {
    if (pending) return t('composer.compact.running')
    if (session.running === true || phase !== IDLE_PHASE) return t('composer.compact.busy')
    return t('composer.compact.title')
  }

  const runCompact = async () => {
    setHint('')
    setPending(true)
    try {
      const commands = getService === undefined ? undefined : getService('remote.commands')
      if (commands === undefined) {
        setHint(t('composer.compact.unavailable'))
        return
      }
      const result = await commands.execute(session.sessionId, COMPACT_TOKEN, [])
      if (!result.ok) {
        setHint(t('composer.compact.failed'))
      } else if (result.value === undefined) {
        // The host resolved neither syntax nor name, so nothing ran and
        // nothing was logged: this deployment has no `/compact`.
        setHint(t('composer.compact.unavailable'))
      } else if (result.value.result.kind === 'error') {
        // Host-owned refusal text, surfaced verbatim: the shell's error-surface
        // policy keeps command failure strings unlocalized
        // (`dsh-client-ui-plan/src/client/index.ts:130`).
        setHint(result.value.result.text)
      }
    } catch {
      setHint(t('composer.compact.failed'))
    } finally {
      setPending(false)
    }
  }

  const menuItems = () => {
    if (menu.kind === 'unavailable') {
      return [h('p', { key: 'note', className: 'gantt-ca-note' }, t('composer.skills.unavailable'))]
    }
    if (menu.kind === 'error') {
      return [
        h('p', { key: 'note', className: 'gantt-ca-note gantt-ca-error' }, t('composer.skills.error')),
        h('button', { key: 'retry', type: 'button', className: 'gantt-ca-btn', onClick: loadSkills }, t('composer.skills.retry')),
      ]
    }
    if (menu.kind === 'ready' && menu.skills.length === 0) {
      return [h('p', { key: 'note', className: 'gantt-ca-note' }, t('composer.skills.empty'))]
    }
    if (menu.kind !== 'ready') {
      return [h('p', { key: 'note', className: 'gantt-ca-note' }, t('composer.skills.loading'))]
    }
    return menu.skills.map(skill => h('button', {
      key: skill.name,
      type: 'button',
      className: 'gantt-ca-item',
      onClick: () => pick(skill.name),
    },
    h('span', { className: 'gantt-ca-name' }, `/${skill.name}`),
    typeof skill.description === 'string' && skill.description !== ''
      ? h('span', { className: 'gantt-ca-desc' }, skill.description)
      : null))
  }

  return h('div', { className: 'gantt-ca', ref: root },
    h('style', { key: 'css' }, CSS),
    h('div', { className: 'gantt-ca-row', role: 'toolbar', 'aria-label': t('composer.label') },
      h('button', {
        type: 'button',
        className: 'gantt-ca-btn',
        disabled: compactDisabled,
        title: compactTitle(),
        onClick: runCompact,
      },
      h('span', { className: 'gantt-ca-glyph', 'aria-hidden': 'true' }, '⇣'),
      t('composer.compact')),
      h('button', {
        type: 'button',
        className: 'gantt-ca-btn',
        'aria-expanded': open ? 'true' : 'false',
        'aria-haspopup': 'true',
        title: t('composer.skills.title'),
        onClick: toggleSkills,
      },
      h('span', { className: 'gantt-ca-glyph', 'aria-hidden': 'true' }, '/'),
      t('composer.skills'),
      h('span', { className: 'gantt-ca-caret', 'aria-hidden': 'true' }, '▾')),
      hint === '' ? null : h('span', { className: 'gantt-ca-hint', role: 'status' }, hint)),
    open
      ? h('div', { className: 'gantt-ca-menu', role: 'group', 'aria-label': t('composer.skills') }, menuItems())
      : null)
}
