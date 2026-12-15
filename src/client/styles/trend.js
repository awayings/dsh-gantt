/** Metric timeline: chart geometry, metric cards, and change-ledger rows. */
export const CSS_TREND = `
  .trend-chart-wrap {
    border: 1px solid var(--gantt-line); border-radius: 10px;
    background: var(--gantt-surface); padding: 8px 6px 4px;
  }
  .trend-chart { display: block; width: 100%; height: auto; }
  .trend-chart .trend-line { fill: none; stroke: var(--gantt-accent); stroke-width: 2; stroke-linejoin: round; }
  .trend-chart .trend-gridline { stroke: var(--gantt-line); stroke-width: 1; }
  .trend-chart .trend-axis-text { font-size: 9px; fill: var(--gantt-muted); }
  .trend-chart .trend-marker-line { stroke: color-mix(in srgb, var(--gantt-muted) 55%, transparent); stroke-width: 1; stroke-dasharray: 3 3; }
  .trend-chart .trend-marker-hit { cursor: pointer; fill: transparent; }
  .trend-chart .trend-marker-dot { cursor: pointer; }
  .trend-chart .trend-marker-dot[data-kind="version"] { fill: var(--gantt-accent); }
  .trend-chart .trend-marker-dot[data-kind="commit"] { fill: var(--gantt-muted); }
  .trend-chart .trend-marker-dot[data-kind="task_done"] { fill: var(--dsw-alias-state-ok-primary, var(--gantt-accent)); }
  .trend-chart .trend-marker-dot[data-selected="true"] { stroke: var(--gantt-text); stroke-width: 1.5; }
  .trend-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 11px; color: var(--gantt-muted); }
  .trend-legend span::before {
    content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 999px;
    margin-right: 5px; vertical-align: baseline; background: var(--gantt-accent);
  }
  .trend-legend span[data-kind="commit"]::before { background: var(--gantt-muted); }
  .trend-legend span[data-kind="task_done"]::before { background: var(--dsw-alias-state-ok-primary, var(--gantt-accent)); }
  .health-card[data-selected="true"] { border-color: var(--gantt-accent); }
  .health-card[data-metric] { cursor: pointer; }
  .trend-card-spark { display: block; width: 100%; height: 26px; }
  .trend-card-spark .trend-spark-line { fill: none; stroke: var(--gantt-muted); stroke-width: 1.4; }
  .trend-changes { display: flex; flex-direction: column; gap: 6px; }
  .trend-change {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px;
    padding: 7px 10px; border: 1px solid var(--gantt-line); border-radius: 8px;
    background: var(--gantt-surface); font-size: 11.5px; cursor: pointer;
  }
  .trend-change[data-selected="true"] { border-color: var(--gantt-accent); }
  .trend-change-kind {
    font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px;
    border: 1px solid currentColor; color: var(--gantt-muted);
  }
  .trend-change-kind[data-kind="version"] { color: var(--gantt-accent); }
  .trend-change-kind[data-kind="task_done"] { color: var(--dsw-alias-state-ok-primary, var(--gantt-accent)); }
  .trend-change-at { color: var(--gantt-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .trend-change-subject { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
  .trend-change-task { color: var(--gantt-muted); overflow-wrap: anywhere; }
  .trend-change-session { color: var(--gantt-muted); white-space: nowrap; }
  .trend-change-delta { margin-left: auto; font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--gantt-muted); }
  .trend-change-delta b { color: var(--gantt-text); font-weight: 600; }
  .trend-change-delta[data-tone="up"] b { color: var(--dsw-alias-state-ok-primary, var(--gantt-accent)); }
  .trend-change-delta[data-tone="down"] b { color: var(--dsw-alias-state-error-primary); }
  @container (max-width: 520px) {
    .trend-change-delta { margin-left: 0; }
  }
`
