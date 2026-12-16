// The gantt-long-run preset plugin, mounted by the bundle's preset
// declaration. It exists on the preset plane: the host gantt plugin registers
// the task, knowledge, and delegation tools for every conversation, while
// this plugin contributes only the packaged dispatch manual's bundled skill
// inside the dispatch composition. The skill stays preset-scoped, so standard
// conversations and every other preset never list it.

import { registerDispatchSkill } from './dispatch-skill.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'gantt/long-run'

/** The preset composition always provides the skills service before apply. */
export const inject = ['skills']

/**
 * Register the packaged dispatch manual in this preset's skills layer; the
 * fiber disposer removes it.
 * @param {{ get?: (name: string) => unknown, effect: (fn: () => () => void, hint?: string) => unknown }} ctx
 * @returns {void}
 */
export function apply(ctx) {
  registerDispatchSkill(ctx)
}
