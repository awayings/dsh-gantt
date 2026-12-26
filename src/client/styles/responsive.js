/** Container-query folding for narrow panes. */
export const CSS_RESPONSIVE = `
  @container (max-width: 980px) {
    .gantt-head, .gantt-stats, .gantt-body, .gantt-backdrop { --gantt-left: 280px; }
    .gantt-subtitle { display: none; }
    .gantt-stat-progress { max-width: none; }
    .gantt-api-meta { grid-template-columns: 1fr; }
    .gantt-head, .gantt-stats { padding-left: 14px; padding-right: 14px; }
    /* Keep the fixed top single-line and horizontally scrollable instead of
       stacking rows until the Gantt body has no height left. */
    .gantt-head, .gantt-stats, .gantt-filter { flex-wrap: nowrap; }
    .gantt-head > *, .gantt-stats > *, .gantt-filter > * { flex: 0 0 auto; }
    .gantt-label-wrap { flex: 0 1 auto; min-width: 0; }
    .gantt-brand { min-width: 0; }
    .gantt-window { min-width: 0; }
    .gantt-stat-progress { margin-left: 0; min-width: 140px; }
    .gantt-actions, .gantt-stats {
      overflow-x: auto;
      scrollbar-width: none;
    }
    .gantt-actions::-webkit-scrollbar, .gantt-stats::-webkit-scrollbar { display: none; }
  }
  @container (max-width: 720px) {
    .gantt-head, .gantt-stats, .gantt-body, .gantt-backdrop { --gantt-left: 230px; }
    .gantt-number { min-width: 30px; }
    .gantt-status-label { display: none; }
    .gantt-status { padding: 0 6px; }
    .gantt-task-meta { padding-left: 10px; }
    .gantt-row-chip { max-width: 132px; }
    .gantt-form-grid { grid-template-columns: 1fr; }
    .gantt-split-head, .gantt-split-row { grid-template-columns: minmax(0, 1fr) 110px 110px 32px; }
    .gantt-api-row { grid-template-columns: 44px minmax(0, 1fr); }
    .gantt-api-desc { grid-column: 1 / -1; }
    .gantt-decompose-head { grid-template-columns: 18px minmax(0, 1fr) 32px; }
    .gantt-decompose-head > [data-field="doneWhen"] { grid-column: 2 / 4; }
    .gantt-head { padding-top: 10px; padding-bottom: 10px; gap: 8px; }
    .gantt-title { font-size: 14px; white-space: nowrap; }
    .gantt-info-pop { right: 0; left: auto; }
    .gantt-actions { flex: 1 1 auto; gap: 5px; }
    .gantt-actions > * { flex: 0 0 auto; }
    .gantt-stats { padding-top: 6px; padding-bottom: 6px; gap: 10px 12px; }
    .gantt-filter { padding-left: 14px; padding-right: 14px; gap: 8px; }
    .gantt-filter > .gantt-filter-label { display: none; }
    .gantt-label-trigger { max-width: 130px; }
    .gantt-banner { margin: 6px 14px 0; }
  }
  @container (max-width: 520px) {
    .gantt-brand-mark { display: none; }
    .gantt-head, .gantt-stats { padding-left: 10px; padding-right: 10px; }
    .gantt-filter { padding-left: 10px; padding-right: 10px; }
    .gantt-filter-count { display: none; }
    .gantt-label-trigger { max-width: 108px; }
    /* "All" inside the dropdown replaces the separate clear button on phones. */
    .gantt-tag-clear { display: none; }
    .gantt-filter-recompute { max-width: 104px; }
  }
`
