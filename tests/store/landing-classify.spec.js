import { describe, expect, it } from 'vitest'
import { LANDING_THRESHOLDS, suggestLanding } from '../../src/host/tree/classify.js'

/** @typedef {import('../../src/host/tree/classify.js').LandingDecision} LandingDecision */
/** @typedef {import('../../src/host/tree.js').TreeTask} LandingTreeRow */

let seq = 0

/**
 * One synthetic row; titles are Chinese so the tokenizer sees realistic
 * bigram runs, and `uniq` tails stretch the norms so scores land inside the
 * windows the rules read.
 * @param {string | null} parentId
 * @param {string} title
 * @param {Partial<LandingTreeRow>} [options]
 * @returns {LandingTreeRow}
 */
function row(parentId, title, options = {}) {
  seq += 1
  return /** @type {LandingTreeRow} */ (/** @type {unknown} */ ({
    id: `r${seq}`,
    parentId,
    title,
    description: options.description ?? '',
    doneWhen: options.doneWhen ?? '',
    status: options.status ?? 'todo',
    kind: options.kind ?? 'task',
    inspiration: options.inspiration ?? '',
    tags: options.tags ?? [],
    sortOrder: options.sortOrder ?? 0,
    createdAt: `2024-01-0${(seq % 9) + 1}T00:00:00.000Z`,
  }))
}

/** A long unique tail of Han characters with embedded digits.
 * @param {number} count @param {string} seed @returns {string} */
const uniq = (count, seed) => Array.from({ length: count }, (_, index) => `独${seed}${index % 10}字`).join('')

/** A two-track corpus with `size` filler rows carrying one common token each
 * plus a long tail, so inverse document frequency differentiates the way a
 * real tree does.
 * @param {number} size
 * @param {string[]} tokens the vocabulary the filler rows distribute
 */
function corpus(size, tokens) {
  const rows = [row(null, '投资研究', { kind: 'track' }), row(null, '做饭清单', { kind: 'track' })]
  for (let index = 0; index < size; index += 1) {
    rows.push(row(index % 2 === 0 ? rows[0].id : rows[1].id, tokens[index % tokens.length] + uniq(30, String(index))))
  }
  return rows
}

/** The vocabulary the line scenario distributes. */
const LINE_TOKENS = ['归档', '整理', '排序', '存档', '修订', '校对', '核验', '收尾', '归集', '汇总', '盘点', '清点']

describe('suggestLanding', () => {
  it('answers empty when no node is left', () => {
    const decision = suggestLanding([], { title: 'anything' })
    expect(decision.decision).toBe('empty')
    expect(decision.weak).toBe(true)
    expect(decision.scores.best).toBe(null)
    const tree = [row(null, '唯一', { kind: 'track' })]
    expect(suggestLanding(tree, { title: 'x' }, { exclude: ['r1'] }).decision).toBe('empty')
  })

  it('flags a near-duplicate by exact title (edit signal)', () => {
    const rows = corpus(20, ['归档', '整理'])
    rows.push(row(rows[0].id, '动量因子维护'))
    const decision = suggestLanding(rows, { title: '动量因子维护' })
    expect(decision).toMatchObject({ decision: 'reuse', attachId: rows[rows.length - 1].id, decisive: true, weak: false })
    expect(decision.reason).toContain('近重复')
  })

  it('flags a near-duplicate by term bag alone (cosine signal)', () => {
    const rows = [row(null, '生活程序', { kind: 'track' })]
    rows.push(row(rows[0].id, '菜谱', { doneWhen: '做饭带饭' }))
    rows.push(row(rows[0].id, '菜谱备份', { doneWhen: '' }))
    // The second row's bag is the first one's plus extra unknown words, so the
    // cosine clears the reuse bar while the edit similarity stays below it.
    const decision = suggestLanding(rows, { title: '菜谱整理', doneWhen: '做饭带饭准备' })
    expect(decision.decision).toBe('reuse')
    expect(decision.scores.best.edit).toBeLessThan(LANDING_THRESHOLDS.REUSE_EDIT_SIM)
    expect(decision.scores.best.cos).toBeGreaterThanOrEqual(LANDING_THRESHOLDS.REUSE_COS)
  })

  it('lands a child when the best node clearly outranks its parent, with branch consensus', () => {
    const rows = corpus(20, ['归档', '整理'])
    const parent = row(rows[0].id, '因子库')
    rows.push(parent, row(parent.id, '动量因子维护'), row(parent.id, '波动因子维护'), row(rows[1].id, '菜谱'))
    const decision = suggestLanding(rows, { title: '动量因子滚动收益评估', doneWhen: '动量回测' })
    expect(decision.decision).toBe('child')
    expect(decision.attachId).toBe(rows[rows.length - 3].id)
    expect(decision.decisive).toBe(true)
    expect(decision.reason).toContain('显著高于其父')
  })

  it('offers child and sibling when the region is not agreed on', () => {
    const rows = corpus(20, ['归档', '整理'])
    const parent = row(rows[0].id, '因子库容量')
    rows.push(parent, row(parent.id, '动量因子容量'), row(rows[1].id, '菜谱'))
    const decision = suggestLanding(rows, { title: '因子容量盘点' })
    expect(decision.decision).toBe('child')
    expect(decision.decisive).toBe(false)
    expect(decision.attachId).toBe(rows[rows.length - 2].id)
    expect(decision.candidates.map(candidate => candidate.as)).toEqual(['child', 'sibling'])
  })

  it('puts work under the parent of a finished best node (new instance of the class)', () => {
    const rows = corpus(20, ['归档', '整理'])
    const parent = row(rows[0].id, '服务部署')
    rows.push(parent, row(parent.id, '部署服务甲上线', { status: 'done' }), row(parent.id, '部署服务乙上线'))
    const decision = suggestLanding(rows, { title: '部署服务甲回滚演练与复盘纪要' })
    expect(decision).toMatchObject({ decision: 'sibling', attachId: parent.id, decisive: true })
    expect(decision.reason).toContain('已完成')
  })

  it('offers the rival when a cancelled best node has no sibling', () => {
    const rows = corpus(20, ['归档', '整理'])
    const parent = row(rows[0].id, '服务部署')
    rows.push(parent, row(parent.id, '部署服务甲上线', { status: 'cancelled' }))
    const decision = suggestLanding(rows, { title: '部署服务甲回滚演练与复盘纪要' })
    expect(decision).toMatchObject({ decision: 'sibling', attachId: parent.id, decisive: false })
    expect(decision.reason).toContain('已废弃')
    expect(decision.candidates.map(candidate => candidate.id)).toEqual([parent.id])
  })

  it('offers the rival sibling of a cancelled best node above the consensus floor', () => {
    const rows = corpus(20, ['归档', '整理'])
    const parent = row(rows[0].id, '服务部署')
    rows.push(parent, row(parent.id, '服务甲上线运维手册备份清单', { status: 'cancelled' }), row(parent.id, '服务乙上线运维手册备份清单'))
    const decision = suggestLanding(rows, { title: '服务甲上线回滚演练与复盘归档整理' })
    expect(decision.decision).toBe('sibling')
    expect(decision.decisive).toBe(true)
  })

  it('lands directly on a track whose title the query matches', () => {
    const rows = corpus(20, ['归档', '整理', '素材'])
    const decision = suggestLanding(rows, { title: '投资研究素材补充' })
    expect(decision).toMatchObject({ decision: 'child', attachId: rows[0].id })
    expect(decision.reason).toContain('直接命中支线')
  })

  it('hands back both tracks when two of them tie', () => {
    const rows = [row(null, '生活程序', { kind: 'track' }), row(null, '生活记录', { kind: 'track' })]
    const decision = suggestLanding(rows, { title: '生活' })
    expect(decision).toMatchObject({ decision: 'ambiguous', attachId: null, decisive: false })
    expect(decision.candidates.map(candidate => candidate.id)).toEqual([rows[0].id, rows[1].id])
  })

  it('hands back child, sibling, and rival when two siblings tie', () => {
    const rows = corpus(20, ['归档', '整理'])
    const parent = row(rows[0].id, '朗读工具')
    rows.push(parent, row(parent.id, '划词朗读方案'), row(parent.id, '整页朗读方案'), row(rows[1].id, '菜谱'))
    const decision = suggestLanding(rows, { title: '朗读方案评审' })
    expect(decision.decision).toBe('ambiguous')
    expect(decision.candidates.map(candidate => candidate.as)).toEqual(['child', 'sibling', 'child'])
    expect(decision.candidates[1].siblingOfId).toBe(rows[rows.length - 3].id)
  })

  it('hands back child and sibling when the best node and its parent tie', () => {
    const rows = corpus(20, ['归档', '整理', '素材', '补充'])
    const parent = row(rows[0].id, '投资研究因子库' + uniq(2, 'p'))
    rows.push(parent)
    const child = row(parent.id, '投资研究因子库' + uniq(2, 'c'))
    rows.push(child)
    const decision = suggestLanding(rows, { title: '投资研究因子库' })
    expect(decision.decision).toBe('ambiguous')
    expect(decision.scores.best.id).toBe(child.id)
    expect(decision.candidates.map(candidate => candidate.as)).toEqual(['child', 'sibling'])
    expect(decision.candidates[1].siblingOfId).toBe(child.id)
    expect(decision.reason).toContain('子/兄两可')
  })

  it('aggregates a scattered vocabulary into its branch container', () => {
    const rows = corpus(200, LINE_TOKENS)
    const container = row(rows[0].id, LINE_TOKENS.slice(0, 3).join('') + uniq(28, 'b'))
    rows.push(container)
    for (const index of [0, 1, 2]) {
      rows.push(row(container.id, LINE_TOKENS[index % 12] + LINE_TOKENS[(index + 4) % 12] + uniq(12 + index * 4, `c${index}`)))
    }
    const decision = suggestLanding(rows, { title: LINE_TOKENS.join('') })
    expect(decision.decision).toBe('line')
    expect(decision.weak).toBe(true)
    expect(decision.candidates[0].id).toBe(container.id)
    expect(decision.candidates).toHaveLength(3)
    expect(decision.reason).toContain('支线聚合')
    expect(decision.scores.best.score).toBeLessThan(LANDING_THRESHOLDS.ORPHAN_MAX)
  })

  it('answers orphan with track candidates when nothing covers the work', () => {
    const rows = corpus(20, ['归档', '整理'])
    const decision = suggestLanding(rows, { title: '完全无关的量子诗歌' })
    expect(decision).toMatchObject({ decision: 'orphan', attachId: null, decisive: false, weak: true })
    expect(decision.candidates.map(candidate => candidate.as)).toEqual(['child', 'child'])
    expect(decision.candidates.map(candidate => candidate.id)).toEqual([rows[0].id, rows[1].id])
    expect(decision.reason).toContain('未过线')
  })

  it('answers orphan with no candidates on a tree without tracks', () => {
    const rows = [row(null, '唯一根任务', { kind: 'task' }), row(null, '第二根任务', { kind: 'task' })]
    const decision = suggestLanding(rows, { title: '完全无关的量子诗歌' })
    expect(decision).toMatchObject({ decision: 'orphan', attachId: null, weak: true })
    expect(decision.candidates).toEqual([])
  })

  it('treats a hit whose parent is excluded as a root-level landing', () => {
    const rows = [row(null, '投资研究', { kind: 'track' }), row(null, '生活程序', { kind: 'track' })]
    const middle = row(rows[0].id, '中间层' + uniq(8, 'm'))
    rows.push(middle)
    const first = row(middle.id, '动量列表甲' + uniq(6, 'a'))
    rows.push(first, row(middle.id, '动量列表乙' + uniq(18, 'b')), row(rows[1].id, '菜谱'))
    // The excluded middle leaves the best hit with an unresolvable parent:
    // the walk stops there and the landing treats it as a root-level node
    // instead of throwing.
    const withoutMiddle = suggestLanding(rows, { title: '动量列表甲' + uniq(2, 'q') }, { exclude: [middle.id] })
    expect(withoutMiddle.scores.best.id).toBe(first.id)
    expect(withoutMiddle.scores.parent).toBe(null)
    const withMiddle = suggestLanding(rows, { title: '动量列表甲' + uniq(2, 'q') })
    expect(['child', 'sibling', 'ambiguous', 'line', 'orphan', 'reuse']).toContain(withMiddle.decision)
  })

  it('offers the attach of a finished root track with a weak rival', () => {
    const rows = [row(null, '生活程序', { kind: 'track', status: 'done' }), row(null, '投资研究', { kind: 'track' })]
    for (let index = 0; index < 20; index += 1) {
      rows.push(row(rows[1].id, '主题' + index + '辅助素材甲乙'))
    }
    rows.push(row(rows[1].id, '因子库'))
    const decision = suggestLanding(rows, { title: '生活程序辅助辅助辅助归档整理' })
    expect(decision.decision).toBe('sibling')
    expect(decision.attachId).toBe(rows[0].id)
    expect(decision.decisive).toBe(false)
    expect(decision.candidates[0]).toMatchObject({ id: rows[0].id, as: 'sibling', siblingOfId: decision.scores.best.id })
  })

  it('moves a finished best node from a root track onto itself', () => {
    const rows = corpus(20, ['归档', '整理', '素材'])
    rows[0].status = 'done'
    rows.push(row(rows[0].id, '因子库'))
    const decision = suggestLanding(rows, { title: '投资研究素材补充' })
    expect(decision.decision).toBe('sibling')
    expect(decision.attachId).toBe(rows[0].id)
    expect(decision.reason).toContain('已完成')
  })

  it('scores an empty-titled row as zero without throwing', () => {
    const rows = [row(null, '', { kind: 'track' }), row(null, '投资研究', { kind: 'track' })]
    const decision = suggestLanding(rows, { title: '投资研究素材补充' })
    expect(decision.decision).not.toBe('empty')
  })

  it('treats a blank query as uncovered work', () => {
    const rows = [row(null, '投资研究', { kind: 'track' })]
    const decision = suggestLanding(rows, { title: '' })
    expect(decision).toMatchObject({ decision: 'orphan', weak: true })
    const nonString = suggestLanding(rows, { title: 7 })
    expect(nonString.decision).toBe('orphan')
  })

  it('falls back to weak track candidates when a branch loses its container', () => {
    const rows = [row(null, '投资研究', { kind: 'track' }), row(null, '生活程序', { kind: 'track' })]
    for (let index = 0; index < 200; index += 1) {
      rows.push(row(index % 2 === 0 ? rows[0].id : rows[1].id, LINE_TOKENS[index % 12] + uniq(30, String(index))))
    }
    const container = row(rows[0].id, LINE_TOKENS.slice(0, 3).join('') + uniq(28, 'b'))
    rows.push(container)
    for (const index of [0, 1, 2]) {
      rows.push(row(container.id, LINE_TOKENS[index % 12] + LINE_TOKENS[(index + 4) % 12] + uniq(14 - index, `c${index}`)))
    }
    // The hits' only aggregating ancestor is the excluded container: the
    // walk stops at it, the branch cannot resolve a self score, and the
    // answer degrades to weak track candidates instead of a crash.
    const decision = suggestLanding(rows, { title: LINE_TOKENS.join('') }, { exclude: [container.id] })
    expect(decision).toMatchObject({ decision: 'orphan', attachId: null, weak: true })
    expect(decision.scores.best.score).toBeLessThan(LANDING_THRESHOLDS.ORPHAN_MAX)
    expect(decision.scores.branch).toBe(null)
    expect(decision.candidates.map(candidate => candidate.id)).toEqual([rows[1].id, rows[0].id])
  })
})
