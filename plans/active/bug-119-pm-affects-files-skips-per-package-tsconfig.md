---
id: bug-119-pm-affects-files-skips-per-package-tsconfig
type: bug
status: draft
author-agent: claude-opus-4-7
created: 2026-05-18
updated: 2026-05-18
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/pm-affects-files-completeness
affected-files:
  - .claude/skills/pm/SKILL.md
  - .claude/agents/project-manager.md
feature-area: factory/pm
priority: P2
attempt-count: 0
max-attempts: 5
error-message: |
  packages/utils/tsconfig.json absent → tsc falls back to root (no jsx),
  TS17004 cascade on all .tsx files in the workspace
stack-trace: null
---

# bug-119: PM affects_files heuristic silently drops per-package tsconfig.json from feat-bootstrap scope

## Bug Description

`/pm --mode=tasks` step 4b authors `feature.affects_files[]` for each feature. For `feat-bootstrap` (the monorepo scaffolding feature), the field lists tsconfig.json paths for apps/api, apps/web, packages/types, packages/api-client — but **silently omits packages/utils/tsconfig.json** even when packages/utils has code (`src/index.ts`).

When the backend-builder authors a 2-line `packages/utils/src/index.ts` to satisfy the workspace skeleton, `pnpm -r typecheck` walks every package, finds packages/utils has TS files but no tsconfig, falls back to the **root** tsconfig (which has no `jsx: "react-jsx"` because it doesn't target React), and emits TS17004 errors against every `.tsx` reachable through workspace cross-refs.

## Reproduction Steps

1. `/new-project sample` + complete Mode A through `/pm --mode=tasks`
2. Open `docs/tasks.yaml`, find `feat-bootstrap.affects_files[]`
3. Search for `packages/utils/tsconfig.json` — not present
4. Run `/start-build sample`; on wave 1 reviewer typecheck:

```
packages/utils/src/index.ts(1,1): error TS17004: Cannot use JSX unless the
'--jsx' flag is provided.
[…cascades across every .tsx file…]
```

## Error Output

```
[from gotribe-tribe-wizard 2026-05-17 reviewer dispatch on bootstrap-review:]
(2) packages/utils/tsconfig.json absent → tsc falls back to root (no jsx),
TS17004 cascade on all .tsx files
```

## Root Cause Analysis

`.claude/skills/pm/SKILL.md` step 4b says (verbatim):

> Walk each task's `summary` for file/module hints (e.g., "render empty-no-board"
> → `apps/web/src/components/board/**`).
> Walk each task's `screens[]` and map to component paths
> Walk the feature's `integration_ref` for backend-side paths.

The heuristic is summary-driven. PM's summary for feat-bootstrap mentioned `apps/web`, `apps/api`, `@repo/types`, `@repo/api-client` explicitly — these landed in affects_files with their tsconfig.json siblings. It did NOT mention `@repo/utils` (because the PM's brief reference doesn't either — utils is implicit factory skeleton from /new-project). So utils landed in `pnpm-workspace.yaml` via the workspace declaration but never got its tsconfig.json listed.

The builder dutifully authored `packages/utils/src/index.ts` (2 lines of placeholder exports), satisfying the workspace contract, but didn't author a tsconfig.json because it's "not in affects_files".

Sibling projects (gotribe-member-profile, gotribe-tribe-directory) escaped this trap because:

- Their bootstrap features didn't touch packages/utils at all
- The packages/utils directory shipped with ONLY package.json + README.md (no src/)
- `pnpm -r typecheck` therefore skipped utils

The hole opens whenever the bootstrap builder decides to ship a stub `src/index.ts` (a reasonable thing to do for a package skeleton).

## Fix Approach

PM step 4b is the right surface. Extend the affects_files completeness check with a per-package invariant:

```
For every directory matching packages/<name>/ in pnpm-workspace.yaml, if
ANY task in the feature mentions the package (via @repo/<name> in summary,
or via affects_files entries under packages/<name>/), then:
  - REQUIRE packages/<name>/tsconfig.json in affects_files[]
  - REQUIRE packages/<name>/package.json in affects_files[]
  - WARN if packages/<name>/src/ is in affects_files but packages/<name>/tsconfig.json is not
```

Concretely:

1. Update `.claude/skills/pm/SKILL.md` step 4b to add the per-package tsconfig invariant after the 3-step heuristic.
2. Update step 6 self-verify to grep affects_files for every distinct `packages/<name>/` prefix and assert tsconfig.json is listed.
3. Update `.claude/agents/project-manager.md` to mirror the rule so the agent's system prompt carries it.

Optional defense-in-depth: add a builder-side §gotcha to react-next + node-fastify SKILL.md noting "every workspace package that ships src/\*.ts MUST also ship tsconfig.json — pnpm-recursive typecheck has no per-package fallback".

## Attempt Log

(none yet — plan not approved)

## Acceptance Criteria

- [ ] `.claude/skills/pm/SKILL.md` step 4b extended with per-package tsconfig invariant
- [ ] `.claude/skills/pm/SKILL.md` step 6 self-verify asserts the invariant
- [ ] Regression test: rerun PM against gotribe-tribe-wizard fixtures — affects_files[] for feat-bootstrap includes packages/utils/tsconfig.json
- [ ] Smoke: brand-new project with the same shape clears typecheck on first reviewer pass

## Cross-references

- Empirical motivator: `projects/gotribe-tribe-wizard` 2026-05-17 — reviewer blocker 2 of 3
- bug-018 (affects_files mandatory) — same field; this extends the completeness check
- bug-023 (scaffold-owned files) — touches the same "per-package skeleton" surface; coordinate the rules so they don't conflict
