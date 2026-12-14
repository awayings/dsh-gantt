// Pure landing classification: where the new work of a conversation with no
// focused task attaches in the tree. Global scoring over every node (a
// TF-IDF cosine over weighted term bags plus a title edit-distance signal),
// then the child-or-sibling rules R1–R5 decide the landing shape. The replay
// over the exported tree fixture showed two things that shape the final
// semantics: a lone high score is not trustworthy (cross-branch lexical
// collisions), and a silent wrong write costs more than one confirming call —
// so an auto-place needs the best and the rival to agree on the branch, and
// everything else hands ≤3 candidates back to the model. The module never
// touches the database, never calls a model, and its thresholds are the
// single tuning surface: `tests/store/landing-*.spec.js` gate any change.

/** Tuning surface of the landing rules. Recorded in
 * `tests/fixtures/landing-baseline.json`; changes must keep the replay gates
 * green (see docs/landing-attribution.md). */
export const LANDING_THRESHOLDS = Object.freeze({
  /** Best-versus-rival gap at or below which the landing is ambiguous. */
  TIE_BAND: 0.03,
  /** Margin the best node must beat its parent by to earn a child landing;
   * at or below it child and sibling both stay on the table (the replay over
   * the real tree never hit a non-done margin in any band, so the extra
   * sibling rule was folded into this one threshold). */
  SPEC_MARGIN: 0.05,
  /** Below this best score the classifier only aggregates branches or falls
   * back to weak candidates. */
  ORPHAN_MAX: 0.15,
  /** Title edit similarity that marks a near-duplicate. */
  REUSE_EDIT_SIM: 0.70,
  /** TF-IDF cosine that marks a near-duplicate. */
  REUSE_COS: 0.85,
  /** Weight of the title edit-distance signal in the combined score. */
  EDIT_WEIGHT: 0.15,
  /** Weight of every ancestor title in a node's term bag. */
  ANCESTOR_WEIGHT: 0.5,
  /** Weight of the inspiration text in a term bag. */
  INSPIRATION_WEIGHT: 0.5,
  /** A node scores as a branch hit at or above this. */
  BRANCH_HIT: 0.05,
  /** Subtree hits a branch container must collect to qualify. */
  BRANCH_MIN_HITS: 2,
  /** Branch hits summed into the branch score. */
  BRANCH_TOP_HITS: 3,
  /** An auto-place needs this many top hits (best and rival) inside the
   * attach branch. Fewer means the region is not agreed on: round two. */
  CONSENSUS_MIN: 2,
  /** Rival floor that still counts towards the consensus. */
  CONSENSUS_HIT: 0.05,
})

/** @typedef {object} LandingRow
 * @property {string} id
 * @property {string | null} parentId
 * @property {string} title
 * @property {string} description
 * @property {string} doneWhen
 * @property {string} status
 * @property {string} kind
 * @property {string} inspiration
 * @property {string[]} tags
 */
/** @typedef {object} LandingQuery
 * @property {unknown} title
 * @property {unknown} [doneWhen]
 * @property {unknown} [description]
 * @property {unknown} [inspiration]
 */
/** One scored node: the raw cosine, the title edit signal, and the combined
 * score the rules read.
 * @typedef {object} LandingScore
 * @property {string} id
 * @property {number} cos
 * @property {number} edit
 * @property {number} score
 */
/** One attach option. `as` names the shape: 'child' lands the new task as a
 * child of `id`; 'sibling' lands it in `siblingOfId`'s sibling group (as the
 * last child of `id`).
 * @typedef {object} LandingCandidate
 * @property {string} id attach container
 * @property {'child' | 'sibling'} as
 * @property {string | null} siblingOfId
 * @property {number} score
 */
/** The scores the rules read; `best` is always present once any node exists.
 * @typedef {object} LandingScores
 * @property {LandingScore} best
 * @property {LandingScore | null} parent
 * @property {LandingScore | null} rival
 * @property {LandingScore | null} branch
 */
/** @typedef {object} LandingDecision
 * @property {'reuse' | 'child' | 'sibling' | 'line' | 'orphan' | 'ambiguous'} decision
 * @property {string | null} attachId set for reuse (the covering node) and
 * for child/sibling (the container, also offered as the first candidate when
 * the landing is not decisive)
 * @property {boolean} decisive true when the write may land without asking
 * @property {boolean} weak true when nothing cleared the orphan bar
 * @property {string} reason
 * @property {LandingCandidate[]} candidates
 * @property {LandingScores} scores
 */
/** The degenerate answer for a tree with no node left.
 * @typedef {object} LandingEmpty
 * @property {'empty'} decision
 * @property {string | null} attachId
 * @property {boolean} decisive
 * @property {boolean} weak
 * @property {string} reason
 * @property {LandingCandidate[]} candidates
 * @property {{ best: null, parent: null, rival: null, branch: null }} scores
 */

/**
 * Normalize text for matching: compatibility-folded (full-width becomes
 * half-width), lowercased, everything that is not a letter or a number turned
 * into one space.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeText(value) {
  if (typeof value !== 'string') return ''
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/**
 * Tokenize normalized text: Han runs become character bigrams (no word
 * segmentation dependency), every other run stays one word.
 * @param {string} text
 * @returns {string[]}
 */
function tokenize(text) {
  const tokens = []
  for (const word of text.split(' ')) {
    for (const segment of word.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) ?? []) {
      if (!/^\p{Script=Han}/u.test(segment)) tokens.push(segment)
      else if (segment.length === 1) tokens.push(segment)
      else for (let i = 0; i + 1 < segment.length; i += 1) tokens.push(segment.slice(i, i + 2))
    }
  }
  return tokens
}

/**
 * Normalized title similarity of two raw titles: 1 − levenshtein/maxlen over
 * the first 120 normalized characters each.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function editSimilarity(left, right) {
  const a = normalizeText(left).slice(0, 120)
  const b = normalizeText(right).slice(0, 120)
  if (a === '' || b === '') return 0
  if (a === b) return 1
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    previous = row
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length)
}

/**
 * Add one weighted field to a term bag.
 * @param {Map<string, number>} bag
 * @param {unknown} field
 * @param {number} weight
 * @returns {void}
 */
function addField(bag, field, weight) {
  for (const token of tokenize(normalizeText(field))) {
    bag.set(token, (bag.get(token) ?? 0) + weight)
  }
}

/**
 * The term bag of one node: title, doneWhen, description, and tags count
 * full weight, the inspiration half, and every ancestor title half — so a
 * deep node inherits its branch vocabulary and a wide node gains nothing it
 * does not say itself.
 * @param {LandingRow} row
 * @param {Map<string, LandingRow>} byId
 * @returns {Map<string, number>}
 */
function termBagOf(row, byId) {
  const bag = new Map()
  addField(bag, row.title, 1)
  addField(bag, row.doneWhen, 1)
  addField(bag, row.description, 1)
  addField(bag, row.tags.join(' '), 1)
  addField(bag, row.inspiration, LANDING_THRESHOLDS.INSPIRATION_WEIGHT)
  /** @type {string | null} */
  let parentId = row.parentId
  while (parentId !== null) {
    const parent = byId.get(parentId)
    if (parent === undefined) break
    addField(bag, parent.title, LANDING_THRESHOLDS.ANCESTOR_WEIGHT)
    parentId = parent.parentId
  }
  return bag
}

/**
 * The term bag of the query: the new work's own words.
 * @param {LandingQuery} query
 * @returns {Map<string, number>}
 */
function queryBagOf(query) {
  const bag = new Map()
  addField(bag, query.title, 1)
  addField(bag, query.doneWhen, 1)
  addField(bag, query.description, 1)
  addField(bag, query.inspiration, LANDING_THRESHOLDS.INSPIRATION_WEIGHT)
  return bag
}

/**
 * Build the corpus model: every node's term bag plus the shared inverse
 * document frequency.
 * @param {LandingRow[]} rows
 * @returns {{ bags: Map<string, number>[], byId: Map<string, LandingRow>, idf: Map<string, number> }}
 */
function buildModel(rows) {
  const byId = new Map(rows.map(row => [row.id, row]))
  const bags = rows.map(row => termBagOf(row, byId))
  const documentFrequency = new Map()
  for (const bag of bags) {
    for (const token of bag.keys()) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1)
  }
  const idf = new Map()
  for (const [token, frequency] of documentFrequency) {
    idf.set(token, Math.log(1 + rows.length / frequency) + 1)
  }
  return { bags, byId, idf }
}

/**
 * TF-IDF weight of one bag.
 * @param {Map<string, number>} bag
 * @param {Map<string, number>} idf
 * @returns {Map<string, number>}
 */
function weightedBag(bag, idf) {
  const weighted = new Map()
  for (const [token, count] of bag) {
    const weight = idf.get(token)
    if (weight !== undefined) weighted.set(token, count * weight)
  }
  return weighted
}

/**
 * Cosine of two TF-IDF bags.
 * @param {Map<string, number>} left
 * @param {Map<string, number>} right
 * @returns {number}
 */
function cosine(left, right) {
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (const value of left.values()) leftNorm += value * value
  for (const [token, value] of right) {
    rightNorm += value * value
    const other = left.get(token)
    if (other !== undefined) dot += other * value
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}

/**
 * The strongest branch of the second stage: the container whose strict
 * descendants contribute at least {@link LANDING_THRESHOLDS.BRANCH_MIN_HITS}
 * hits, ranked by its own score plus half the sum of its top hits.
 * @param {LandingScore[]} scored
 * @param {Map<string, LandingRow>} byId
 * @returns {{ id: string, score: number, hitIds: string[] } | null}
 */
function bestBranch(scored, byId) {
  const hits = scored.filter(entry => entry.score >= LANDING_THRESHOLDS.BRANCH_HIT)
  if (hits.length < LANDING_THRESHOLDS.BRANCH_MIN_HITS) return null
  /** @type {Map<string, { top: number[], hitIds: string[] }>} */
  const branches = new Map()
  const selfById = new Map(scored.map(entry => [entry.id, entry]))
  for (const hit of hits) {
    /** @type {string | null} */
    let parentId = /** @type {LandingRow} */ (byId.get(hit.id)).parentId
    while (parentId !== null) {
      const branch = branches.get(parentId)
      if (branch === undefined) branches.set(parentId, { top: [hit.score], hitIds: [hit.id] })
      else { branch.top.push(hit.score); branch.hitIds.push(hit.id) }
      const parent = byId.get(parentId)
      parentId = parent === undefined ? null : parent.parentId
    }
  }
  /** @type {{ id: string, score: number, hitIds: string[] } | null} */
  let best = null
  for (const [id, branch] of branches) {
    if (branch.hitIds.length < LANDING_THRESHOLDS.BRANCH_MIN_HITS) continue
    const self = selfById.get(id)
    if (self === undefined) continue
    const top = branch.top.sort((left, right) => right - left).slice(0, LANDING_THRESHOLDS.BRANCH_TOP_HITS)
    const score = self.score + 0.5 * top.reduce((sum, value) => sum + value, 0)
    if (best === null || score > best.score) best = { id, score, hitIds: branch.hitIds }
  }
  return best
}

/**
 * The landing decision for one piece of new work against a flat task tree.
 * Pure: the same rows and query always answer the same decision.
 *
 * Decision meanings: 'empty' — no node is left to land on; 'reuse' — a
 * near-duplicate already covers the work, no new node; 'child'/'sibling' —
 * the landing shape, auto-written only when decisive (best and rival agree
 * on the branch), otherwise the attach rides as the first candidate;
 * 'line' — weak single scores but one branch aggregates them; 'orphan' —
 * nothing cleared the bar, candidates are tracks; 'ambiguous' — ties the
 * rules cannot arbitrate.
 * @param {LandingRow[]} rows flat task rows, `store.listRows()` shape
 * @param {LandingQuery} query the new work's title and optional fields
 * @param {{ exclude?: Iterable<string> }} [options] nodes to pretend away
 * (the replay and case tests delete the task under test)
 * @returns {LandingDecision | LandingEmpty}
 */
export function suggestLanding(rows, query, options = {}) {
  const exclude = new Set(options.exclude ?? [])
  const nodes = rows.filter(row => !exclude.has(row.id))
  if (nodes.length === 0) {
    return { decision: 'empty',
      attachId: null,
      decisive: false,
      weak: true,
      reason: '任务树为空，无法判定落点',
      candidates: [],
      scores: { best: null, parent: null, rival: null, branch: null } }
  }
  const model = buildModel(nodes)
  const idf = model.idf
  const queryBag = weightedBag(queryBagOf(query), idf)
  const title = typeof query.title === 'string' ? query.title : ''
  const scored = nodes.map((row, index) => {
    const cos = cosine(queryBag, weightedBag(model.bags[index], idf))
    const edit = editSimilarity(title, row.title)
    return { id: row.id, cos, edit, score: cos + LANDING_THRESHOLDS.EDIT_WEIGHT * edit }
  }).sort((left, right) => right.score - left.score)
  const best = scored[0]
  const bestRow = /** @type {LandingRow} */ (model.byId.get(best.id))
  const parentRow = bestRow.parentId === null ? null : model.byId.get(bestRow.parentId) ?? null
  const parentScore = parentRow === null
    ? null
    : /** @type {LandingScore} */ (scored.find(entry => entry.id === parentRow.id))
  // Rivals exclude the best node's own ancestor line: the parent margin rules
  // (R4/R5) already arbitrate that line, so only siblings and other branches
  // can make the landing ambiguous.
  /** @type {Set<string>} */
  const lineIds = new Set([best.id])
  /** @type {string | null} */
  let walkId = bestRow.parentId
  while (walkId !== null && !lineIds.has(walkId)) {
    lineIds.add(walkId)
    const walkRow = model.byId.get(walkId)
    walkId = walkRow === undefined ? null : walkRow.parentId
  }
  const rival = scored.find(entry => !lineIds.has(entry.id)) ?? null

  if (best.edit >= LANDING_THRESHOLDS.REUSE_EDIT_SIM || best.cos >= LANDING_THRESHOLDS.REUSE_COS) {
    return { decision: 'reuse',
      attachId: best.id,
      decisive: true,
      weak: false,
      reason: `近重复：与最高分节点编辑相似度 ${best.edit.toFixed(2)}、余弦 ${best.cos.toFixed(2)}`,
      candidates: [],
      scores: { best, parent: parentScore, rival, branch: null } }
  }
  if (best.score < LANDING_THRESHOLDS.ORPHAN_MAX) {
    const branch = bestBranch(scored, model.byId)
    if (branch !== null && branch.score >= LANDING_THRESHOLDS.ORPHAN_MAX) {
      const branchScore = /** @type {LandingScore} */ (scored.find(entry => entry.id === branch.id))
      const hitCandidates = branch.hitIds.slice(0, 2).map(hitId => ({
        id: hitId,
        as: /** @type {'child'} */ ('child'),
        siblingOfId: null,
        score: /** @type {LandingScore} */ (scored.find(entry => entry.id === hitId)).score,
      }))
      return { decision: 'line',
        attachId: null,
        decisive: false,
        weak: true,
        reason: `词汇散布：单项最高分 ${best.score.toFixed(2)} 未过线，但支线聚合 ${branch.score.toFixed(2)} 过线`,
        candidates: [{ id: branch.id, as: 'child', siblingOfId: null, score: branch.score }, ...hitCandidates],
        scores: { best, parent: parentScore, rival, branch: branchScore } }
    }
    // Nothing covers the work. The replay showed a silent track pick here is
    // noise, so the tracks go back as candidates instead of a write.
    const tracks = scored.filter(entry => model.byId.get(entry.id)?.kind === 'track').slice(0, 3)
      .map(entry => ({ id: entry.id, as: /** @type {'child'} */ ('child'), siblingOfId: null, score: entry.score }))
    return { decision: 'orphan',
      attachId: null,
      decisive: false,
      weak: true,
      reason: `全树最高分 ${best.score.toFixed(2)} 未过线（无强归属）`,
      candidates: tracks,
      scores: { best, parent: parentScore, rival, branch: null } }
  }

  /**
   * Close one landing shape: auto-write when the best and the rival agree on
   * the attach branch, otherwise hand the attach and the rule's alternatives
   * to the model.
   * @param {'child' | 'sibling'} decision
   * @param {string} attachId
   * @param {string} reason
   * @param {LandingCandidate[]} alternatives options beyond the attach itself
   * @returns {LandingDecision}
   */
  const finish = (decision, attachId, reason, alternatives) => {
    /**
     * @param {string} id
     * @returns {string}
     */
    const rootOf = (id) => {
      let current = id
      for (;;) {
        const row = model.byId.get(current)
        if (row === undefined || row.parentId === null) return current
        current = row.parentId
      }
    }
    // The best hit always sits inside the attach branch (it is the attach or
    // its child), so agreement is decided by the rival alone.
    const decisive = rival !== null
      && rival.score >= LANDING_THRESHOLDS.CONSENSUS_HIT
      && rootOf(rival.id) === rootOf(attachId)
    if (decisive) {
      return { decision,
        attachId,
        decisive: true,
        weak: false,
        reason,
        candidates: [],
        scores: { best, parent: parentScore, rival, branch: null } }
    }
    const attachOption = decision === 'child'
      ? { id: attachId, as: /** @type {'child'} */ ('child'), siblingOfId: null, score: best.score }
      : { id: attachId, as: /** @type {'sibling'} */ ('sibling'), siblingOfId: best.id, score: parentScore === null ? best.score : parentScore.score }
    return { decision,
      attachId,
      decisive: false,
      weak: false,
      reason,
      candidates: [attachOption, ...alternatives].slice(0, 3),
      scores: { best, parent: parentScore, rival, branch: null } }
  }

  if (bestRow.status === 'done' || bestRow.status === 'cancelled') {
    const attachId = parentRow === null ? best.id : parentRow.id
    // No child-of-best alternative here: work never lands under a done node,
    // and a rival below the consensus floor is noise, not an option.
    const rivalChild = rival === null || rival.score < LANDING_THRESHOLDS.CONSENSUS_HIT
      ? []
      : [{ id: rival.id, as: /** @type {'child'} */ ('child'), siblingOfId: null, score: rival.score }]
    return finish('sibling', attachId,
      `最高分节点已${bestRow.status === 'done' ? '完成' : '废弃'}，同类新实例开在其父下`, rivalChild)
  }
  const childOfBest = { id: best.id, as: /** @type {'child'} */ ('child'), siblingOfId: null, score: best.score }
  const rivalTie = rival !== null && best.score - rival.score <= LANDING_THRESHOLDS.TIE_BAND
  if (parentRow === null) {
    if (rivalTie) {
      return { decision: 'ambiguous',
        attachId: null,
        decisive: false,
        weak: false,
        reason: `最高 ${best.score.toFixed(2)} 与 ${rival.score.toFixed(2)} 并列，无法唯一判定`,
        candidates: [childOfBest, { id: rival.id, as: 'child', siblingOfId: null, score: rival.score }],
        scores: { best, parent: null, rival, branch: null } }
    }
    return finish('child', best.id, `直接命中支线（最高分 ${best.score.toFixed(2)}）`, [])
  }
  // past this point the best node has a parent, so its score exists too
  const parent = /** @type {LandingScore} */ (parentScore)
  const siblingOfBest = { id: parentRow.id, as: /** @type {'sibling'} */ ('sibling'), siblingOfId: best.id, score: parent.score }
  if (rivalTie) {
    return { decision: 'ambiguous',
      attachId: null,
      decisive: false,
      weak: false,
      reason: `最高 ${best.score.toFixed(2)} 与 ${rival.score.toFixed(2)} 并列，无法唯一判定`,
      candidates: [childOfBest, siblingOfBest, { id: rival.id, as: /** @type {'child'} */ ('child'), siblingOfId: null, score: rival.score }].slice(0, 3),
      scores: { best, parent, rival, branch: null } }
  }
  if (best.score - parent.score <= LANDING_THRESHOLDS.SPEC_MARGIN) {
    return { decision: 'ambiguous',
      attachId: null,
      decisive: false,
      weak: false,
      reason: `对节点与其父分数咬紧（${best.score.toFixed(2)} vs ${parent.score.toFixed(2)}），子/兄两可`,
      candidates: [childOfBest, siblingOfBest],
      scores: { best, parent, rival, branch: null } }
  }
  return finish('child', best.id,
    `特异性判定：${best.score.toFixed(2)} 显著高于其父 ${parent.score.toFixed(2)}`,
    [siblingOfBest])
}
