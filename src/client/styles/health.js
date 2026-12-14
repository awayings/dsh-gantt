/** Health monitor cards, alerts, distribution bars, and session tables. */
export const CSS_HEALTH = `
  .health-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 12px 22px 28px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .health-meta { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 11px; color: var(--gantt-muted); }
  .health-section { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  .health-section-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; }
  .health-section-title { margin: 0; font-size: 13px; font-weight: 650; }
  .health-section-note { font-size: 11px; color: var(--gantt-muted); }
  .health-count {
    display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px;
    border-radius: 999px; border: 1px solid var(--gantt-line-strong);
    background: var(--gantt-surface); color: var(--gantt-muted);
    font-size: 10.5px; font-variant-numeric: tabular-nums;
  }
  .health-count[data-tone="high"] {
    color: var(--dsw-alias-state-error-primary);
    border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  }
  .health-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(148px, 1fr)); gap: 9px; }
  .health-card {
    display: flex; flex-direction: column; gap: 3px; min-width: 0;
    padding: 9px 11px; border: 1px solid var(--gantt-line); border-radius: 10px;
    background: var(--gantt-surface);
  }
  .health-card[data-tone="high"] { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); }
  .health-card[data-tone="warn"] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); }
  .health-card-label { font-size: 10.5px; color: var(--gantt-muted); }
  .health-card-value { font-size: 18px; font-weight: 650; line-height: 1.2; font-variant-numeric: tabular-nums; }
  .health-card-hint { font-size: 10.5px; color: var(--gantt-muted); line-height: 1.4; }
  .health-split { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; align-items: start; }
  .health-subsection { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  .health-dist { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .health-dist-title { font-size: 11px; color: var(--gantt-muted); }
  .health-bar-row {
    display: grid; grid-template-columns: 62px minmax(70px, 1fr) 72px;
    gap: 8px; align-items: center; font-size: 11px; color: var(--gantt-muted);
  }
  .health-bar { height: 8px; border-radius: 999px; background: var(--gantt-line); overflow: hidden; }
  .health-bar > span { display: block; height: 100%; border-radius: inherit; background: var(--gantt-accent); }
  .health-bar-count { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .health-kv-grid {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px;
    padding: 8px 10px; border: 1px solid var(--gantt-line); border-radius: 9px;
    background: var(--gantt-surface); font-size: 11.5px; color: var(--gantt-muted);
  }
  .health-kv-grid b { color: var(--gantt-text); font-variant-numeric: tabular-nums; }
  .health-tool-list { display: flex; flex-wrap: wrap; gap: 6px; }
  .health-tool {
    display: inline-flex; align-items: baseline; gap: 6px; padding: 3px 8px;
    border: 1px solid var(--gantt-line); border-radius: 999px;
    background: var(--gantt-surface); font-size: 11px; font-variant-numeric: tabular-nums;
  }
  .health-tool-name { color: var(--gantt-muted); }
  .health-alerts { display: flex; flex-direction: column; gap: 7px; }
  .health-alert {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px;
    padding: 8px 10px; border: 1px solid var(--gantt-line); border-left-width: 3px;
    border-radius: 8px; background: var(--gantt-surface); font-size: 11.5px;
  }
  .health-alert[data-severity="high"] {
    border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
    border-left-color: var(--dsw-alias-state-error-primary);
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent);
  }
  .health-alert[data-severity="warn"] {
    border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent);
    border-left-color: var(--dsw-alias-state-warn-primary);
    background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent);
  }
  .health-badge {
    font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px;
    border: 1px solid currentColor;
  }
  .health-badge[data-severity="high"] { color: var(--dsw-alias-state-error-primary); }
  .health-badge[data-severity="warn"] { color: var(--dsw-alias-state-warn-primary); }
  .health-alert-session { font-weight: 600; }
  .health-alert-text { color: var(--gantt-muted); }
  .health-empty {
    padding: 14px 12px; border: 1px dashed var(--gantt-line); border-radius: 9px;
    color: var(--gantt-muted); font-size: 11.5px; text-align: center;
  }
  .health-table-wrap {
    overflow: auto; border: 1px solid var(--gantt-line); border-radius: 10px;
    background: var(--gantt-surface);
  }
  .health-table { width: 100%; border-collapse: collapse; font-size: 11.5px; font-variant-numeric: tabular-nums; }
  .health-table th {
    text-align: left; white-space: nowrap; font-weight: 500; color: var(--gantt-muted);
    padding: 7px 9px; border-bottom: 1px solid var(--gantt-line); background: var(--gantt-bg);
  }
  .health-table td { white-space: nowrap; padding: 6px 9px; border-bottom: 1px solid var(--gantt-line); }
  .health-table tr:last-child td { border-bottom: 0; }
  .health-table tr[data-alerts]:not([data-alerts="0"]) td:first-child { box-shadow: inset 2px 0 var(--dsw-alias-state-warn-primary); }
  .health-session-title {
    display: inline-block; max-width: 220px; overflow: hidden; text-overflow: ellipsis;
    vertical-align: bottom;
  }
  .health-session-id { color: var(--gantt-muted); font-size: 10.5px; }
  @container (max-width: 520px) {
    .health-body { padding: 10px 12px 22px; }
    .health-cards { grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); }
  }
`
