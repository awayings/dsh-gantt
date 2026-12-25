# Landing attribution

Where the new work of a conversation with no focused task attaches in the
tree — the algorithm, the tools that carry it, and the calibration workflow
that gates every change to it.

## Why

Without a focus, a conversation used to face a hard choice: drill the tree
level by level (several `gantt_context` calls) before writing, or pass a
shallow reference and land wide. It always landed wide — the mechanism is
tool economics, not model judgment — and level 2 kept widening with work that
belongs three levels deeper. The design study with the evidence is
[proposed/2026-12-14-task-landing-classifier-design.md](proposed/2026-12-14-task-landing-classifier-design.md);
this page documents what shipped and how to change it safely.

## The decision

`src/host/tree/classify.js` — pure, zero dependencies, deterministic. One
call scores every node against the query (the new work's title, plus
doneWhen/description/inspiration where the tool carries them):

1. **Tokens**: Han runs become character bigrams, other runs stay words;
   full-width folds to half-width; text outside the corpus vocabulary drops
   out of the weighted bag (unknown words cannot argue for a branch).
2. **Term bags**: title/doneWhen/description/tags at full weight, inspiration
   at half, every ancestor title at half — a deep node inherits its branch
   vocabulary, a wide node gains nothing it does not say.
3. **Score**: TF-IDF cosine over the bags plus `0.15 ×` normalized title edit
   distance.
4. **Rules** (first hit wins, thresholds in `LANDING_THRESHOLDS`):
   - `reuse` — edit ≥ 0.70 or cosine ≥ 0.85: a near-duplicate covers the
     work; nothing is created.
   - weak (< 0.15) — branch aggregation: if one container's subtree holds
     ≥ 2 hits and self + 0.5 × top-3 hits clears the bar, it is a `line`
     candidate; otherwise `orphan` with the tracks as candidates.
   - `sibling` — the best node is done/cancelled: a new instance of the
     class opens under its parent.
   - `ambiguous` — a rival within the 0.03 tie band, or the best node does
     not beat its parent by the 0.05 specificity margin: child and sibling
     both go back as candidates.
   - `child` — the best node beats its parent by ≥ 0.05: it lands as the
     best node's child.

The replay showed one more thing that shapes the semantics: a **lone high
score is not trustworthy** (cross-branch lexical collisions). So an
auto-write needs consensus — the best **and** the rival (≥ 0.05) must agree on
the attach branch. Everything else hands ≤ 3 candidates back, each naming the
exact re-call shape. The model picks in round two; the plugin never calls an
LLM.

## The surfaces

- summary-only `gantt_update_task` and `gantt_create_task` without an explicit
  target in a no-focus conversation: decisive landing writes directly (the
  message carries the reason and the scores land in `task_events`);
  non-decisive refuses with candidates.
- `gantt_create_task` takes `parent` (land as the container's last child) or
  `id` (append as a sibling) so round two is one call. It is the only create
  entry: with `inspiration` and no `doneWhen` it records an unshaped idea.
- `gantt_update_task` gains `moveTo`: re-parent a task as the last child of
  the named container — the correction path when a landing (or a human)
  turns out wrong. The message reports both labels, `1.1.1 → 2.1`.
- `gantt_suggest_landing`: read-only; the same decision rendered as advice.
  A non-decisive answer with candidates also carries each candidate's compact
  task context (chain, state/progress, completion standard, description
  excerpt, direct children, recent trajectory), bounded per candidate and in
  total, with a `gantt_context { id }` hint where it truncates — so round two
  can usually re-call from the advice without a context read. A no-focus
  conversation also gets the first-level overview in the same answer, so the
  opening costs one call and the discovery pull disappears from the health
  counts.
- MCP: `suggest_landing` (read-only decision), `update_task` takes
  `parentId` for the move; the worker guide and instructions name them.
- The no-focus opening and the round-closing policy both live in
  `PROTOCOL_SECTION` (the focus state is read off the injected block, never
  probed); the write path and the correction exit live in the tool
  descriptions (`gantt_create_task`, `gantt_update_task`).

## Calibration: the numbers and the gate

The evidence set is the real tree. The workflow:

```bash
pnpm run landing:fixture      # export the live DB → tests/fixtures/landing-tree.json (gitignored: real task content)
pnpm run landing              # replay + cases vs the committed baseline; --update-baseline re-records
```

- `tests/fixtures/landing-tree.json` — the exported tree (191 rows). Real
  task content, so it stays **gitignored**; regenerate it wherever the live
  database is (`/data/dsh-home/gantt/tasks.db`). On a machine without it the
  replay spec skips and only the synthetic rule tests run.
- `tests/fixtures/landing-baseline.json` — committed: the fixture hash and
  the recorded metrics. `tests/store/landing-replay.spec.js` fails when the
  fixture hash differs (re-baseline deliberately) or when a metric regresses
  past its floor.
- `tests/fixtures/landing-cases.json` — committed: the curated cases. Two
  shapes: free-text (`title` + `expect`) for examples the boss hands over,
  and tree-anchored (`replay: "3.1.3.1.34"`) locks that re-run a real row.
  **Adding a case is the way new evidence enters**: append it, run
  `pnpm run landing`, and make the suite pass again before committing.

Recorded baseline (2026-12-14, 185 replay rows):

| metric | value |
| --- | --- |
| auto-written (decisive) | 104 = 56.2% of rows |
| auto exact / near / miss | 55 / 37 / 12 — 88.5% landed in the right family |
| round-two covered (real parent in candidates) | 33 |
| unreached | 35 |
| reuse / orphan | 2 / 11 |

This is the worst-case floor: the replay feeds only the row's title and
doneWhen, while a live conversation carries the round summary. Misses
concentrate in cross-branch lexical collisions and terse imported titles.

**Rule: any change to `classify.js`, its thresholds, or the landing flow in
`tools.js` requires `pnpm exec vitest run tests/store/landing-classify.spec.js
tests/store/landing-replay.spec.js` fully green (plus the coverage gate),
and a re-baselined `landing-baseline.json` when the metrics move.** The
`AGENTS.md` Gates section points here.

## In bounds, out of bounds

- The classifier never writes without the store's validation; the red line
  stands: the plugin calls no LLM, changes no focus state.
- It never invents branches: containers always exist in the tree; orphans
  say so and hand the tracks back.
- No embeddings, no external services — the tree is too small to need them,
  and `classify.js` is the single seam if that ever changes.
