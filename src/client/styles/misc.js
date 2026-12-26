/** Endpoint catalog, toasts, filter bar and dialog extras. */
export const CSS_MISC = `
  .gantt-method[data-method="POST"] {
    background: color-mix(in srgb, var(--gantt-accent) 15%, transparent);
    color: var(--gantt-accent);
  }
  .gantt-api-path { white-space: normal; overflow-wrap: anywhere; font-size: 11px; padding: 2px 5px; }
  .gantt-api-desc { font-size: 11.5px; color: var(--gantt-muted); line-height: 1.5; }
  .gantt-toast {
    position: absolute;
    left: 50%;
    bottom: 20px;
    transform: translateX(-50%);
    z-index: 80;
    max-width: min(520px, 80%);
    padding: 9px 14px;
    border-radius: 10px;
    border: 1px solid var(--gantt-line-strong);
    background: var(--gantt-surface-2);
    color: var(--gantt-text);
    font-size: 12px;
    box-shadow: 0 12px 30px color-mix(in srgb, #000 20%, transparent);
  }
  .gantt-toast[data-error="true"] {
    color: var(--dsw-alias-state-error-primary);
    border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent);
  }
  .gantt-filter {
    position: relative;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: nowrap;
    padding: 7px 22px;
    border-bottom: 1px solid var(--gantt-line);
    background: var(--gantt-bg);
  }
  .gantt-filter-label { font-size: 11px; color: var(--gantt-muted); white-space: nowrap; }
  .gantt-filter-count { font-size: 11px; color: var(--gantt-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .gantt-filter-recompute { margin-left: auto; flex: 0 0 auto; }
  .gantt-filter-recompute-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .gantt-label-wrap { position: relative; flex: 0 1 auto; min-width: 0; }
  .gantt-label-trigger { max-width: min(240px, 60cqw); }
  .gantt-label-prefix { font-size: 11px; color: var(--gantt-muted); }
  .gantt-filter-recompute-short { display: none; }
  .gantt-label-trigger[data-active="true"] {
    color: var(--gantt-accent);
    border-color: color-mix(in srgb, var(--gantt-accent) 45%, transparent);
    background: color-mix(in srgb, var(--gantt-accent) 13%, transparent);
  }
  .gantt-label-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .gantt-label-more {
    flex: 0 0 auto;
    padding: 0 5px;
    border-radius: 999px;
    font-size: 10.5px;
    color: var(--gantt-accent);
    background: color-mix(in srgb, var(--gantt-accent) 16%, transparent);
  }
  .gantt-label-caret { flex: 0 0 auto; font-size: 10px; color: var(--gantt-muted); }
  .gantt-label-pop {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 50;
    width: min(300px, calc(100cqw - 28px));
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border: 1px solid var(--gantt-line-strong);
    border-radius: 10px;
    background: var(--gantt-surface);
    box-shadow: 0 14px 36px color-mix(in srgb, #000 22%, transparent);
  }
  .gantt-label-search { height: 30px; font-size: 12px; flex: 0 0 auto; }
  .gantt-label-list { display: flex; flex-direction: column; align-items: stretch; gap: 3px; max-height: min(320px, 45vh); overflow-y: auto; }
  .gantt-label-empty { padding: 10px 8px; text-align: center; font-size: 11.5px; color: var(--gantt-muted); }
  .gantt-tag-option {
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--gantt-line);
    background: transparent;
    color: var(--gantt-muted);
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
    transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
  }
  .gantt-label-list .gantt-tag-option {
    height: 28px;
    padding: 0 9px;
    border-radius: 7px;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .gantt-tag-option:hover { color: var(--gantt-text); border-color: var(--gantt-line-strong); }
  .gantt-tag-option[data-kind="preset"] {
    border-style: dashed;
    color: var(--gantt-text);
  }
  .gantt-tag-option[data-kind="preset"][data-active="true"] {
    color: var(--gantt-accent);
    border-style: dashed;
  }
  .gantt-tag-option[data-active="true"] {
    color: var(--gantt-accent);
    border-color: color-mix(in srgb, var(--gantt-accent) 45%, transparent);
    background: color-mix(in srgb, var(--gantt-accent) 14%, transparent);
    font-weight: 600;
  }
  .gantt-tag-clear { margin-left: auto; height: 26px; flex: 0 0 auto; }
  .gantt-filter-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 42px 24px;
    text-align: center;
    color: var(--gantt-muted);
  }
  .gantt-parent-summary {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    padding: 9px 11px;
    border: 1px solid var(--gantt-line);
    border-radius: 9px;
    background: color-mix(in srgb, var(--gantt-bg) 60%, transparent);
  }
  .gantt-parent-summary .gantt-task-title { flex: 0 1 auto; }
  .gantt-decompose-row {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px 10px;
    border: 1px solid var(--gantt-line);
    border-radius: 10px;
    background: color-mix(in srgb, var(--gantt-bg) 50%, transparent);
  }
  .gantt-decompose-head {
    display: grid;
    grid-template-columns: 22px minmax(0, 1.1fr) minmax(0, 1fr) 32px;
    gap: 7px;
    align-items: center;
  }
  .gantt-decompose-index { font-size: 10.5px; color: var(--gantt-muted); font-variant-numeric: tabular-nums; }
  .gantt-decompose-head .gantt-btn { width: 32px; height: 32px; }
  .gantt-decompose-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 7px; }
  .gantt-context-text { min-height: 260px; max-height: 46vh; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; line-height: 1.5; white-space: pre; }
  .gantt-context-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 11.5px; color: var(--gantt-muted); font-variant-numeric: tabular-nums; }
  .gantt-context-truncated { color: var(--gantt-accent); }
`
