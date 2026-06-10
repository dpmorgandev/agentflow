# agentflow

**A multi-agent app-generation factory.** Drop a structured brief into a project directory; agentflow runs a 16-agent pipeline on top of [Claude Code](https://claude.com/claude-code) that designs, plans, and then autonomously builds a working full-stack application — web (Next.js), mobile (Expo/React Native), and backend — with security review, testing, and code review built into every feature's lifecycle.

The system has two modes:

- **Mode A — design & planning (human-in-the-loop).** A gated skill chain takes the brief through mockups, style selection, screens, user flows, architecture, and task decomposition. A human signs off at each gate.
- **Mode B — autonomous build.** `/start-build` opens parallel git worktrees per feature from the task graph and runs each feature's agent sequence (builder → security → tester → reviewer), merging green features to main. It refuses to start until every Mode A artifact and sign-off gate is in place.

---

## Architecture

### Factory ↔ project split

This repository is the **factory** — it holds the agents, skills, hooks, schemas, and the orchestrator runtime used to generate apps. Generated apps live under `projects/<name>/` as **independent git repos**, each seeded with its own `.claude/` clone. The distinction is load-bearing: editing a project's agents never propagates back to the factory.

```
agentflow/                              ← THE FACTORY (this repo)
├── .claude/
│   ├── agents/                         ← 16 agent definitions (roster below)
│   └── skills/                         ← 44 slash-command skills
├── orchestrator/                       ← TypeScript runtime: agent invocation, feature DAG,
│                                         budget tracking, bug-fix loop, gate servers,
│                                         build-to-spec verification, model config resolution
├── packages/orchestrator-contracts/    ← shared types between runtime and agents
├── schemas/                            ← JSON Schemas (brief, tasks, asset inventory…)
├── scaffolding/                        ← per-stack starter templates
├── brief-template.md                   ← the canonical project-input template
├── justfile                            ← whitelisted command surface for agents
└── projects/<name>/                    ← GENERATED APPS (independent repos)
    ├── brief.md                        ← canonical specification — read first, always
    ├── .claude/architecture.yaml       ← Architecture-as-Code every agent reads
    ├── docs/{requirements.md, tasks.yaml, asset-inventory.json}
    ├── packages/{tokens, ui, types}    ← design tokens + shared components
    └── pipeline/                       ← stage outputs
```

### The pipeline

```
Mode A (one skill at a time, HITL-gated):
/new-project <name>
/analyze → /mockups → ⛩ gate 2: /pick-style → /stylesheet → /screens
        → /user-flows-generator → ⛩ gate 4: design sign-off
        → /architect → ⛩ gate 5: fill .env + docs/credentials-confirmed.txt
        → /pm --mode=tasks

Mode B (autonomous):
/start-build <name>        # parallel worktrees per feature from docs/tasks.yaml
                           # per feature: builder → security → tester → reviewer → merge
/start-build <name> --dry-run     # preview the feature-DAG wave plan first
/pause-build · /resume-build · /dag-status · /fix-bugs
```

### The agent roster

| Tier | Agents |
|---|---|
| **Planning** | `analyst` (brief validation, requirements, asset scan), `project-manager` (task graph with dependencies + agent assignments), `architect` (Architecture-as-Code — the most critical planning agent) |
| **Building** | `ui-designer` (design tokens, HTML mockups, wireframe-as-blueprint via vision), `web-frontend-builder` (Next.js 15 App Router, Tailwind, shadcn/ui), `mobile-frontend-builder` (Expo, React Native, NativeWind), `backend-builder` |
| **Verification** | `security`, `tester`, `reviewer`, `perceptual-reviewer` (pixel-level visual audit), `walkthrough-reviewer` (end-to-end flow audit) |
| **Repair & ops** | `bug-fixer`, `systemic-fixer` (cross-cutting fix clusters), `git-agent`, `skills-agent` |

### The orchestrator

A TypeScript runtime (`orchestrator/`) drives Mode B: it invokes agents via the Claude Agent SDK, schedules the feature DAG in waves, tracks per-pipeline budgets (exceeding `perPipelineMaxUsd` aborts the run), runs the clustered bug-fix loop, hosts the HITL gate servers, and verifies built output against the spec (`build-to-spec-verify`, `parity-verify`, pixel diffing via Playwright + sharp).

Model selection resolves `ANTHROPIC_MODEL` → project `.claude/models.yaml` → `~/.claude/models.yaml`, with per-agent tier overrides. Auth defaults to `claude-max-subscription` (your logged-in Claude Code session — no per-token API bill); three other provider options are supported.

---

## Skill catalog

44 skills, grouped. Run any of them as a slash command inside Claude Code.

**Project lifecycle** — `/new-project` (scaffold; `--force` refreshes agentic resources without touching user content), `/delete-project` (destructive; `--dry-run` to preview), `/draft-brief`, `/validate-brief`, `/scan-assets`

**Design pipeline (Mode A)** — `/analyze`, `/mockups`, `/pick-style`, `/stylesheet`, `/stylesheet-primitives`, `/screens`, `/user-flows-generator`, `/visual-review`

**Planning & build (Mode B)** — `/architect`, `/pm`, `/start-build`, `/pause-build`, `/resume-build`, `/dag-status`, `/fix-bugs`, `/build-to-spec-verify`, `/parity-verify`, `/quota-status`

**Idea funnel** — `/idea`, `/idea-list`, `/idea-promote`

**Process & memory** — `/plan-feature`, `/plan-bug`, `/plan-refactor`, `/plan-investigation`, `/plan-archive`, `/plan-search`, `/plan-status`, `/check-existing-work`, `/save-context`, `/load-context-chain`, `/skills-audit`, `/register-mcp-servers`

---

## The guardrails

agentflow is built to run agents with high autonomy *safely*:

- **HITL gates.** Three human sign-off points in Mode A (style pick, design sign-off, credentials) before any autonomous building begins.
- **Whitelisted command surface.** The `justfile` defines the universe of shell commands agents may run, making permission-skipping modes safe-ish by construction.
- **Budget enforcement.** The orchestrator aborts any run exceeding its configured per-pipeline USD cap.
- **Plan/archive discipline.** Every piece of work starts from a searchable plan with mandatory rejected alternatives, logs its attempts, and archives lessons that future agents consult.
- **Hard retry caps.** Attempts 1–2 try different approaches, attempt 3 forces an investigation, attempt 5 stops and escalates to a human. Never the same fix twice.
- **No test rot.** A red suite must be fixed before work is done — with an explicit bias toward fixing drifted *tests* rather than chasing green by mutating production code.
- **Worktree isolation.** Each feature builds in its own git worktree; only reviewed, green features merge to main.

---

## Getting started

Prereqs: Node 18+, [pnpm](https://pnpm.io) 9, [just](https://github.com/casey/just), [Claude Code](https://claude.com/claude-code), Playwright (for visual verification).

```bash
git clone https://github.com/dpmorgandev/agentflow.git
cd agentflow
pnpm install
claude                              # open Claude Code at the factory root
# then:
#   /new-project my-app
#   <fill projects/my-app/brief.md from brief-template.md>
#   /analyze … through the Mode A chain …
#   /start-build my-app --dry-run   # preview the build plan
#   /start-build my-app
```

## Documentation map

| Doc | What it is |
|---|---|
| [`multi-agent-app-generation-blueprint.md`](multi-agent-app-generation-blueprint.md) | The full system blueprint — agent roster, orchestration model, memory systems, every design decision |
| [`brief-template.md`](brief-template.md) | The canonical project-input template |
| [`CLAUDE.md`](CLAUDE.md) | Operating rules for the agents working in this factory |
| `docs/` | Runtime references (auth providers, lessons log) |
| `schemas/` | JSON Schemas the validators consume |
