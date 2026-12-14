// The work mode's fallback content directory. A new dedicated conversation
// normally inherits the directory of the conversation that opened it; this is
// what the host reports for an open that cannot name that conversation (an
// API-driven open, a client without the session list). Resolved per request so
// a deployment can override it without a rebuild.

/** The documented default fallback work directory. */
export const DEFAULT_WORK_CWD = '/data/home/ws-plugin'

/**
 * Resolve the fallback work directory: `DSH_GANTT_WORK_CWD` when set and
 * non-blank, else the documented default.
 * @returns {string}
 */
export function resolveWorkCwd() {
  return (process.env.DSH_GANTT_WORK_CWD || '').trim() || DEFAULT_WORK_CWD
}
