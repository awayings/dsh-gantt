# Documentation

`dsh-gantt` is a DeepSeek Harness Web UI plugin: a hierarchical task tree, a
personal day plan, a deterministic daily 该动 brief, and an authenticated JSON
API, backed by SQLite. The host half is ESM under `src/host/`, organized by
resource (`routes/`, `store/`, `tree/`, `tracker/`, `daily/`); the
browser half is ESM under `src/client/` bundled into the single `lib/client.js`
artifact. The
Gantt page and the Today page render one unified tree
imported from an external task-tracker workspace; the Gantt page adds one
label row that mixes the predefined views (unfinished / active / frontier /
next / today / done / inspiration) with manual `#tags` as a union filter, and a native
conversation gets a right-rail **甘特** tab
plus host assistant tools for focused-task context, keyword and completion-window
search, decomposition, and automatic session/turn provenance. Start with the
[README](../README.md) for installation
and a feature tour.

## Guides

| Document | Audience | Contents |
| --- | --- | --- |
| [development.md](development.md) | contributors | Prerequisites, setup, install, toolchain, quality gates, test layout, schema and data layers, task-day clock, dev loop, verification, troubleshooting |
| [api.md](api.md) | integrators | Complete JSON API reference: thirty-three endpoints on thirty-two paths, auth, the extended task shape, frontier `brief` and the daily report, decompose/schedule/context, brief read/recompute, knowledge suggestion review, conversation focus, task trajectory, work-mode bindings, external agents and completion reports, tag-filtered tree/ready reads, request/response examples, errors |
| [tools.md](tools.md) | integrators | The fifteen model-facing assistant tools: registration inventory, shared conventions, per-tool parameters and returns (including batch writes, context read views, task deletion, full metadata, knowledge deletion, and the plan tool), the closed task/knowledge/plan/delegation loops, prompt protocol context, and the deliberate gaps versus HTTP and MCP |
| [mcp.md](mcp.md) | integrators | The external-agent MCP server: stdio/HTTP transports, authentication, the thirteen tools with parameter and return schemas, worker identity and trajectory provenance, database path resolution, Kubernetes scope, troubleshooting |
| [health-monitor.md](health-monitor.md) | maintainers, operators | The health and trends pages: recorded usage events, landing/context/tree metrics, observed accuracy and second-pass definitions, per-session risk alert thresholds, the daily metric timeline with its change ledger (versions, checkout commits, task completions), and the JSON endpoints |
| [landing-attribution.md](landing-attribution.md) | maintainers, integrators | Where a no-focus conversation's new work attaches: the scoring kernel and child-or-sibling rules, the two-round write flow across the assistant and MCP tools, the `moveTo` correction path, and the replay/case calibration workflow that gates every classifier change |
| [worker-flow.md](worker-flow.md) | integrators, operators | How a worker joins the shared context store: pull-only model, per-client setup (Codex on macOS, Claude Code), the round loop, decomposition and provenance rules, round-closing discipline, failure modes, smoke tests |
| [deployment.md](deployment.md) | operators | Deploying the two units of one release tarball: k3s same-Pod sidecar (topology, PVC layout, first install, sidecar-only vs full upgrade, rollback, schema contract), health checks, Claude Code/Codex client setup, token rotation, troubleshooting, legacy systemd appendix |
| [remote-exec.md](remote-exec.md) | contributors, operators | The safety-gated SSH wrapper for host-side steps: guard rules, audit log, redaction, tests, and the Claude Code HTTP integration it serves |
| [compatibility.md](compatibility.md) | maintainers | The compatibility contract: the supported DSH set and its record, harness seams with evidence (optional tools, right-rail sidebar, and systemPrompt services), rules, known limitations, and the re-verification pointer |
| [schema-migrations.md](schema-migrations.md) | maintainers, operators | Schema history v2→v16: the data layers, per-version upgrade notes, and the copy/verify steps for an older database |
| [runbooks/dsh-upgrade.md](runbooks/dsh-upgrade.md) | maintainers | Re-verifying a DSH release: automated gate, seam re-read, compatibility checks, disposable-profile acceptance, GUI checklist, and the record plus contract update |
| [notes/README.md](notes/README.md) | maintainers | Dated, append-only verification records and their index |
| [personal-task-system.md](personal-task-system.md) | integrators, maintainers | The unified task tree and the system built on it: tracks/nodes/decomposed tasks, refs and provenance, state mapping, decomposition discipline, frontier/next, the daily 该动 report algorithm, predefined labels and manual tags, native-conversation assistant tools, task trajectory/protocol context, links, context export, deferred work |
| [work-context.md](work-context.md) | integrators, maintainers | What a work-mode conversation sees: the static protocol section, the dynamic focus context (ancestor chain, focus detail including the description, trajectory), the `gantt_context` result, the workbench prompt editor, data sources, renderers, and the rules for adding a new context field |
| [model-context.md](model-context.md) | integrators, maintainers | The combined model context with this plugin installed: the four request inputs, where `gantt:protocol` / `gantt:focus` / the assistant tools land relative to AGENTS.md, memory, skills and harness snapshots, a verified round timeline, the shared renderers, and how to inspect a real session |

## Records

[notes/](notes/README.md) holds the dated compatibility evidence: one file per
pass or investigation, named `YYYY-MM-DD-<topic>.md`, never rewritten. The
contract is [compatibility.md](compatibility.md); it is rewritten when a fact
changes, and it points at the record that proved the fact. Plans that outlive a
round go to `proposed/` on first use — the directory is not created ahead of
need. Open plans: [proposed/2026-12-11-agent-dispatch-design.md](proposed/2026-12-11-agent-dispatch-design.md)
— the outbox/daemon-transport design behind the remaining dispatch work.
Implemented plans kept for their evidence:
[proposed/2026-12-14-task-landing-classifier-design.md](proposed/2026-12-14-task-landing-classifier-design.md)
— the zero-dependency landing classifier design; shipped with one calibration
change (the empty sibling-margin band folded into the specificity threshold)
and documented in [landing-attribution.md](landing-attribution.md).

## Reference notes

[reference/dsh-context/](reference/dsh-context/README.md) holds internal study
notes about DeepSeek Harness internals (context assembly, instructions, memory,
compaction, extension points). They are background reading for maintainers, not
plugin documentation and not a compatibility contract.

[reference/dsh-isolation.md](reference/dsh-isolation.md) (Chinese, like the notes
above) maps what each capability is keyed on — cwd, project root, session, git
branch, preset — and what is resident in context versus read on demand, with
per-layer source checks for persona, `KEY.md` injection, the `AGENTS.md` chain
and MCP scoping, then applies it to separating one person's roles across three
workspaces.

[reference/orca-agent-integration.md](reference/orca-agent-integration.md)
(Chinese) studies how the upstream `orca` repo (a read-only clone beside this
repo in the workspace) perceives and drives Claude Code, Codex and twenty-odd
other CLI agents: the three channels (managed hooks, the OSC 7501 terminal
protocol, structured SDK/app-server/ACP), what a generated hook script actually
does, the four distinct sources of an agent's "result", the status model, and the
loopback/`endpoint.env`/spool mechanics that survive an app restart — read it
before designing any new external-agent reporting path.

[reference/engineering-cybernetics/](reference/engineering-cybernetics/README.md)
(Chinese) summarizes Qian Xuesen & Song Jian's *Engineering Cybernetics* (3rd
ed., all 21 chapters) into an AI-Native Agent control-plane reference and audits
`dsh-gantt`'s current health monitor and metric timeline against it, listing
staged P0/P1/P2 metric and alert additions for throughput, in-flight latency,
human-attention backlog, control overhead, task thrashing, and knowledge-loop
noise.

## Contributing

[CONTRIBUTING.md](../CONTRIBUTING.md) covers the workflow — commits, the local
gates, and the release checklist. [AGENTS.md](../AGENTS.md) holds the engineering
policy.

## Conventions

- Documentation is English; UI copy ships in English and Chinese.
- `docs/` is lowercase. There is no `Docs/` directory.
- The contract is rewritten; records are appended. A compatibility pass adds one
  dated record under `notes/` and updates only the facts that changed in
  `compatibility.md`.
- Keep relative links valid when moving pages.
