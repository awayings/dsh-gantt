import { ComposerActions } from './composer-actions.js'
import { NS } from './constants.js'
import { h } from './dom.js'
import { DICTS } from './i18n/index.js'
import { HealthGlyph, SidebarIcon, TodayGlyph, TrendGlyph } from './icons.js'
import { GanttPage } from './pages/gantt.js'
import { HealthPage } from './pages/health.js'
import { GanttPanel } from './pages/panel.js'
import { TodayPage } from './pages/today.js'
import { TrendPage } from './pages/trend.js'
import { GanttWorkbench } from './pages/workbench.js'
import { installPanelCapture, restorePanel } from './panel-session.js'
import { resumeHandedSession } from './session-window.js'

// The browser half of the plugin: registers the two sidebar entries, the two
// keyed main pages, and (when dsh-better-sidebar is installed) the compact tree
// and the workbench as native conversation-sidebar tabs. The host context is
// passed into every component at registration, so no plugin-scoped state lives
// in module scope.
/** Plugin descriptor consumed by the DSH client module loader. */
export const plugin = {
  // `uiSession` names the Session on screen and `uiSession.sessionStatus` is
  // its per-Session running/pending snapshot; Cordis refuses the nested
  // service access unless the plugin declares it.
  inject: ['slots', 'locale', 'uiSession', 'uiSession.sessionStatus'],
  apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, DICTS), 'gantt: locale dictionaries')
    // Subscribes to `main` removals synchronously so the selected page is
    // captured before concurrent fiber teardown unregisters the `main` entries;
    // the next apply restores it.
    installPanelCapture(ctx)
    const t = ctx.locale.bind(NS)
    // A window opened by the workbench's execute button carries its target
    // conversation in a short-lived handoff; select it once the catalog is ready.
    resumeHandedSession(ctx)
    // Contribute the compact tree and the workbench as tabs of the native
    // conversation sidebar. A host without dsh-better-sidebar simply never
    // resolves this injection.
    if (typeof ctx.inject === 'function') {
      ctx.inject(['betterSidebar'], (injected) => {
        ctx.effect(() => injected.betterSidebar.registerTab({
          id: 'gantt',
          title: () => t('nav.label'),
          description: () => t('panel.description'),
          order: 22,
          single: true,
          component: props => h(GanttPanel, { ctx: props.ctx, scope: props.scope, visible: props.visible }),
        }), 'gantt: better-sidebar tab')
        ctx.effect(() => injected.betterSidebar.registerTab({
          id: 'gantt-work',
          title: () => t('panel.workbench'),
          description: () => t('workbench.description'),
          order: 23,
          single: true,
          component: props => h(GanttWorkbench, { ctx: props.ctx, scope: props.scope, visible: props.visible }),
        }), 'gantt: workbench tab')
      })
    }
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: 'gantt',
      order: 20,
      label: () => t('nav.label'),
    }, SidebarIcon))
    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: 'gantt',
    }, () => h(GanttPage, { ctx })))
    // 19, not 20: dsh-context's overview entry also claims order 20, and the
    // Today row must sit directly above the gantt row, with no tie that another
    // panel could interleave.
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: 'today',
      order: 19,
      label: () => t('nav.today'),
    }, TodayGlyph))
    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: 'today',
    }, () => h(TodayPage, { ctx })))
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: 'health',
      order: 18,
      label: () => t('nav.health'),
    }, HealthGlyph))
    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: 'health',
    }, () => h(HealthPage, { ctx })))
    // Above the health row (18): the timeline is the longitudinal view of the
    // same monitoring family.
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: 'trend',
      order: 17,
      label: () => t('nav.trend'),
    }, TrendGlyph))
    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: 'trend',
    }, () => h(TrendPage, { ctx })))
    // Quick actions above the main composer. The optional services are
    // resolved per click through `ctx.get`, so a host without the skill remote
    // or the trigger controller keeps the row and refuses the one action it
    // cannot run instead of losing the whole entry.
    //
    // Order 15 keeps the row *above* the harness queue dock (order 20). That
    // dock ends with `margin-bottom: -(stack-gap + 3px)` so its panel tucks
    // under the input card as one attached surface — it only reads correctly
    // as the last dock item, so this row must never sort after it.
    const getService = name => (typeof ctx.get === 'function' ? ctx.get(name) : undefined)
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'gantt-composer-actions',
      order: 15,
    }, props => h(ComposerActions, { ...props, t, getService })))
    // After both keyed entries exist: the layout rejects an unknown panel id.
    restorePanel(ctx)
  },
}
