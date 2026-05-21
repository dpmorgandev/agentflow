---
id: bug-143-per-class-envelope-recipes-for-bug-fixer
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-21
updated: 2026-05-21
parent-plan: investigate-039-bug-fixer-silent-failure-rate
supersedes: null
superseded-by: null
branch: fix/per-class-envelope-recipes-for-bug-fixer
affected-files:
  - orchestrator/src/bug-fix-context.ts
  - orchestrator/tests/bug-fix-context.test.ts
feature-area: orchestrator/bug-fix-context
priority: P1
attempt-count: 1
max-attempts: 5
error-message: "bug-fixer attempt-1 silent-failure rate ~50% (bug-082 or bug-093) because the pre-loaded envelope tells WHAT'S BROKEN but not WHERE the fix LIVES + what the correct fix shape looks like"
reproduction-steps: "Run any Mode B project to /fix-bugs. Inspect the first bug-fixer attempt's transcript per bug. Empirical (gotribe-auth-signup 2026-05-21): 30/34 attempt-1 dispatches silent-failed; the agent didn't know about class-specific fix patterns (e.g. orphan-route fix lives in a DIFFERENT file; flow-execution-failure means the dev-server is broken upstream)."
stack-trace: null
---

# bug-143-per-class-envelope-recipes-for-bug-fixer: inject class-specific fix recipes into bug-fixer pre-loaded envelope

## Bug Description

investigate-039's empirical census of gotribe-auth-signup 2026-05-21 fix-bugs loop showed bug-fixer's attempt-1 silent-failure rate at ~50%, dominated by 3 bug-classes accounting for 94% of wasted spend:

| class                                               | bugs | attempt-1 success | $ wasted |
| --------------------------------------------------- | ---- | ----------------- | -------- |
| visual-parity (shell-stripping + layout-regrouping) | 10   | 10%               | $6.81    |
| flow-execution-failure                              | 7    | 14%               | $5.20    |
| reachability-orphan                                 | 2    | 0%                | $0.77    |

Root cause: the pre-loaded envelope (built by `bug-fix-context.ts::buildBugContextEnvelope` per feat-063) tells the agent WHAT'S BROKEN but not WHERE the fix LIVES. For example:

- **reachability-orphan**: `affectsFiles=[orphan-component]` but the fix lives in a DIFFERENT file (a nav surface). Agent doesn't know that.
- **visual-parity / shell-stripping**: screen-id like `account-settings` doesn't map to `apps/web/app/account-settings/page.tsx` — actual route is `apps/web/app/settings/page.tsx`. Agent spends 5-8 Read/Grep turns hunting.
- **flow-execution-failure**: all 7 flows in gotribe-auth-signup share ONE root cause (`bug-runtime-tooling-pre-flight` upstream — dev-server didn't boot). Agent doesn't know that "fix" means returning `blocked-on:<bug-id>` instead of trying to edit the spec.

## Fix Approach

1. **Three pure-data recipe constants** in `orchestrator/src/bug-fix-context.ts`:
   - `PARITY_FIX_RECIPE` — screen-id → route-slug drift map + sample shell-stripping fix + DO-NOT-edit-kit warning
   - `FLOW_EXEC_FIX_RECIPE` — "this is upstream tooling, return blocked-on:<bug-id>" pattern + DO-NOT-edit-synthesized-spec warning
   - `ORPHAN_ROUTE_FIX_RECIPE` — email-template + Link-from-referring-page patterns + DO-NOT-edit-orphan-itself warning

2. **`recipeBlockForBug(bug)` helper** — switch on `bug.source`, returns the matching recipe (or `""` for classes without one — caller skips the section).

3. **Inject in `buildBugContextEnvelope`** — between the file sections and the diagnostic block. Recipe lives ABOVE the diagnostic so the agent reads class-specific guidance before learning what files were missing.

4. **Tests** — 5 new in `bug-fix-context.test.ts`: one per recipe class + one negative (perceptual-divergence has no recipe → no recipe block) + one ordering test (header < recipe < diagnostic).

## Validation Criteria

- Unit test: each of the 3 covered bug classes produces an envelope containing its recipe.
- Unit test: perceptual-divergence (no recipe yet) produces envelope WITHOUT the recipe section.
- Unit test: recipe positioned BETWEEN header and diagnostic (correct ordering for agent attention).
- 22/22 bug-fix-context tests pass (was 17 + 5 new).
- 1136/1136 orchestrator tests pass.
- Empirical: on next gotribe-auth-signup fix-bugs resume, attempt-1 success rate on the 3 covered classes should rise from ~10% to ~80%.

## Cross-references

- `plans/active/investigate-039-bug-fixer-silent-failure-rate.md` — parent investigation
- `plans/archive/bug-142-affectsfiles-guard-too-strict-for-orphan-route-class.md` — complementary fix (post-fix guard relaxation)
- `plans/active/investigate-040-verify-loop-economics-in-fix-bugs.md` — orthogonal cost driver
- `orchestrator/src/bug-fix-context.ts::buildBugContextEnvelope` — injection site
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-.../dispatches/bug-*/` — empirical corpus
- `projects/gotribe-auth-signup/docs/bugs.yaml` — bug ledger with errorLog evidence

## Attempt Log

### Attempt 1 — 2026-05-21 — shipped

3 recipe constants + helper + injection wired in. 5 regression tests + 17 pre-existing pass. Ready to merge + verify on gotribe-auth-signup resume.
