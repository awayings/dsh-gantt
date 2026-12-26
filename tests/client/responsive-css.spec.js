// Narrow-pane layout contract: the fixed top stays single-line so the Gantt
// body keeps height on a phone, and the filter folds into a searchable popover.
import { describe, expect, it } from 'vitest'
import { CSS } from '../../src/client/styles/index.js'
import { CSS_RESPONSIVE } from '../../src/client/styles/responsive.js'

describe('narrow-pane stylesheet', () => {
  it('keeps head, stats and filter on one row with horizontal scrolling', () => {
    expect(CSS_RESPONSIVE).toContain('@container (max-width: 980px)')
    expect(CSS_RESPONSIVE).toContain('.gantt-head, .gantt-stats, .gantt-filter { flex-wrap: nowrap; }')
    expect(CSS_RESPONSIVE).toContain('.gantt-actions, .gantt-stats {')
    expect(CSS_RESPONSIVE).toContain('overflow-x: auto;')
    expect(CSS_RESPONSIVE).toContain('@container (max-width: 520px)')
    expect(CSS_RESPONSIVE).toContain('.gantt-tag-clear { display: none; }')
    expect(CSS_RESPONSIVE).toContain('.gantt-filter-recompute { max-width: 104px; }')
    expect(CSS_RESPONSIVE).toContain('.gantt-info-pop { right: 0; left: auto; }')
    expect(CSS).toContain('.gantt-body { flex: 1; min-height: 0;')
  })

  it('renders the label popover outside the filter row flow', () => {
    expect(CSS).toContain('.gantt-label-pop {')
    expect(CSS).toContain('position: absolute;')
    expect(CSS).toContain('max-height: min(320px, 45vh); overflow-y: auto;')
  })
})
