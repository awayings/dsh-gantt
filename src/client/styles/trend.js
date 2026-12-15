/** Metric timeline: chart geometry, metric cards, and aggregated change rows. */
export const CSS_TREND = `
  .trend-layout {
    display: grid; grid-template-columns: minmax(190px, 230px) minmax(0, 1fr);
    gap: 16px; align-items: start;
  }
  .trend-main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .trend-sidebar {
    position: sticky; top: 0; display: flex; flex-direction: column; gap: 8px;
    min-width: 0; max-height: calc(100vh - 24px);
  }
  .trend-search { width: 100%; min-width: 0; }
  .trend-metric-list {
    display: flex; flex-direction: column; gap: 2px; min-height: 0;
    overflow: auto; padding-right: 2px;
  }
  .trend-metric {
    display: flex; align-items: baseline; justify-content: space-between; gap: 8px;
    width: 100%; padding: 6px 9px; border: 1px solid transparent; border-radius: 8px;
    background: transparent; color: var(--gantt-text); text-align: left;
    font-size: 11.5px; cursor: pointer;
  }
  .trend-metric:hover { background: color-mix(in srgb, var(--gantt-accent) 5%, transparent); }
  .trend-metric[data-selected="true"] {
    border-color: var(--gantt-accent);
    background: color-mix(in srgb, var(--gantt-accent) 9%, transparent);
  }
  .trend-metric-label { min-width: 0; overflow-wrap: anywhere; }
  .trend-metric-value {
    font-weight: 650; font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .trend-metric-value[data-empty="true"] { color: var(--gantt-muted); font-weight: 400; }
  .trend-current-row {
    display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 14px;
  }
  .trend-current { display: inline-flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; }
  .trend-current-label { font-size: 11px; color: var(--gantt-muted); }
  .trend-current-value {
    font-size: 22px; font-weight: 650; line-height: 1.15; font-variant-numeric: tabular-nums;
  }
  .trend-current-day {
    font-size: 11px; color: var(--gantt-muted); font-variant-numeric: tabular-nums;
  }
  .trend-current-window {
    margin-left: auto; font-size: 11px; color: var(--gantt-muted);
    font-variant-numeric: tabular-nums;
  }
  .trend-chart-wrap {
    border: 1px solid var(--gantt-line); border-radius: 10px;
    background: var(--gantt-surface); padding: 8px 6px 4px;
  }
  .trend-chart { display: block; width: 100%; height: auto; }
  .trend-chart .trend-line { fill: none; stroke: var(--gantt-accent); stroke-width: 2; stroke-linejoin: round; }
  .trend-chart .trend-gridline { stroke: var(--gantt-line); stroke-width: 1; }
  .trend-chart .trend-axis-text { font-size: 9px; fill: var(--gantt-muted); }
  .trend-chart .trend-marker-line { stroke: color-mix(in srgb, var(--gantt-muted) 35%, transparent); stroke-width: 1; stroke-dasharray: 3 3; }
  .trend-chart .trend-marker-line[data-selected="true"] { stroke: var(--gantt-accent); stroke-dasharray: none; }
  .trend-chart .trend-marker-hit { cursor: pointer; fill: transparent; }
  .trend-chart .trend-marker-dot { cursor: pointer; }
  .trend-chart .trend-marker-dot[data-kind="version"] { fill: var(--gantt-accent); }
  .trend-chart .trend-marker-dot[data-kind="commit"] { fill: var(--gantt-muted); }
  .trend-chart .trend-marker-dot[data-kind="task_done"] { fill: var(--dsw-alias-state-ok-primary, var(--gantt-accent)); }
  .trend-chart .trend-marker-dot[data-selected="true"] { stroke: var(--gantt-text); stroke-width: 1.5; }
  .trend-chart .trend-marker-count {
    fill: #fff; font-size: 7.5px; font-weight: 700; pointer-events: none;
    font-variant-numeric: tabular-nums;
  }
  .trend-chart .trend-marker-count[data-dense="true"] { font-size: 6.2px; }
  .trend-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 11px; color: var(--gantt-muted); }
  .trend-legend span::before {
    content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 999px;
    margin-right: 5px; vertical-align: baseline; background: var(--gantt-accent);
  }
  .trend-legend span[data-kind="commit"]::before { background: var(--gantt-muted); }
  .trend-legend span[data-kind="task_done"]::before { background: var(--dsw-alias-state-ok-primary, var(--gantt-accent)); }
  .trend-changes { display: flex; flex-direction: column; gap: 6px; }
  .trend-bucket {
    border: 1px solid var(--gantt-line); border-radius: 8px;
    background: var(--gantt-surface); overflow: hidden;
  }
  .trend-bucket[data-selected="true"] { border-color: var(--gantt-accent); }
  .trend-change {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px;
    padding: 7px 10px; font-size: 11.5px; cursor: pointer;
  }
  .trend-bucket-head { align-items: center; }
  .trend-bucket-head:hover { background: color-mix(in srgb, var(--gantt-accent) 5%, transparent); }
  .trend-bucket-toggle {
    border: none; background: transparent; color: var(--gantt-muted);
    width: 16px; height: 16px; padding: 0; cursor: pointer; font-size: 10px;
    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .trend-bucket-kinds { display: inline-flex; flex-wrap: wrap; gap: 4px; }
  .trend-bucket-more { font-weight: 400; color: var(--gantt-muted); }
  .trend-bucket-items {
    display: flex; flex-direction: column; gap: 4px;
    padding: 6px 8px 8px 26px; border-top: 1px solid var(--gantt-line);
    background: color-mix(in srgb, var(--gantt-muted) 4%, transparent);
  }
  .trend-change-item {
    border: 1px solid var(--gantt-line); border-radius: 6px;
    background: var(--gantt-surface);
  }
  .trend-change[data-selected="true"] { border-color: var(--gantt-accent); }
  .trend-change-kind {
    font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px;
    border: 1px solid currentColor; color: var(--gantt-muted); white-space: nowrap;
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
  @container (max-width: 680px) {
    .trend-layout { grid-template-columns: minmax(0, 1fr); }
    .trend-sidebar { position: static; max-height: none; }
    .trend-metric-list { max-height: 280px; }
    .trend-current-window { margin-left: 0; }
  }
  @container (max-width: 520px) {
    .trend-change-delta { margin-left: 0; }
    .trend-bucket-items { padding-left: 8px; }
  }
`
