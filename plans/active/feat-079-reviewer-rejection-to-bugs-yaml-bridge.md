---
id: feat-079-reviewer-rejection-to-bugs-yaml-bridge
type: feature
status: draft
author-agent: null
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: feat/reviewer-rejection-to-bugs-yaml-bridge
affected-files:
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/cli-runner.ts
  - orchestrator/src/build-to-spec-verify.ts
  - packages/orchestrator-contracts/src/reviewer-output.ts
feature-area: orchestration
priority: P0
attempt-count: 0
max-attempts: 5
---

# feat-079-reviewer-rejection-to-bugs-yaml-bridge: Bridge reviewer-rejected features to docs/bugs.yaml so /fix-bugs auto-recovers

## Problem Statement

When Mode B's per-feature `agent_sequence` ends with reviewer rejection after the retry cap (2-3 attempts), the orchestrator records the failure in `progress.json.failed[]` + logs the reviewer's diagnostic to stdout — but does NOT translate that diagnostic into a `docs/bugs.yaml` entry that the `/fix-bugs` loop can dispatch a `bug-fixer` agent against. The result: clear, mechanically-fixable gaps that the reviewer named with file:line precision and `retryTargets[]` get dropped on the floor; the operator has to hand-patch + hand-merge + hand-edit `progress.json` + re-resume.

Empirical evidence — `projects/gotribe-tribe-membership/` build (2026-05-18 to 2026-05-19, single session): 3 features rejected at reviewer with crystal-clear retryTarget feedback, 7 downstream features cascade-failed on the dependencies, full build halted. Reviewer messages:

1. **feat-test-seed-endpoints** — "ENABLE_TEST_SEED registration-time guard STILL ABSENT: testSeedRoutes plugin (test-seed.ts:31-74) registers all three app.post() routes unconditionally. Spec requires plugin itself to return early when `process.env.ENABLE_TEST_SEED !== '1'`. retryTarget: backend-builder (task: test-seed-routes)"
2. **feat-auth-session** — "GET /auth/me still missing from apps/api/src/routes/auth/index.ts (only POST /signin + POST /signout exist); requireAuth still not wired as preHandler on any route. retryTarget: backend-builder must add GET /auth/me with preHandler:[requireAuth]"
3. **feat-approval-decision** — "UPDATE at admin.ts:198 still uses only WHERE id=?; missing AND status='pending' guard. Fix: `.where(and(eq(applications.id, id), eq(applications.status, 'pending'))) + check rowCount===0 post-UPDATE`. retryTarget: backend-builder"

All three are word-for-word `bug-fixer` dispatch targets. The factory already has the `/fix-bugs` loop + `bug-fixer` agent + per-bug-worktree machinery (`orchestrator/src/fix-bugs-loop.ts`). What's missing: the BRIDGE that converts the reviewer's structured `ReviewerOutput.retryTargets[]` + `issuesFound[]` into a `docs/bugs.yaml` entry the loop can pick up.

## Approach

1. **Extend `ReviewerOutput` contract** at `packages/orchestrator-contracts/src/reviewer-output.ts` so each entry in `retryTargets[]` carries enough context to synthesize a bug: `{ targetAgent, taskId, file?, lineHint?, expectedBehavior, observedBehavior, fixHint }`. Reviewer agents (`.claude/agents/reviewer.md` + skill) already emit this prose; we formalize the shape.

2. **Add post-`runFeatureGraph` hook in `orchestrator/src/feature-graph.ts`** (currently exits at line ~1432-1448 when feature fails at reviewer cap). After all features are attempted, walk `result.failed[]`. For each failure whose `abortReason` indicates reviewer rejection AND whose last `ReviewerOutput` carries `retryTargets[]`, synthesize one `docs/bugs.yaml` entry per target. Reuse `build-to-spec-verify.ts:705-880`'s `fileBugPlan()` helper pattern.

3. **Wire `/fix-bugs` auto-cascade.** After `runFeatureGraph` returns with `failed[].length > 0` AND `bugs.yaml` was populated by step 2, dispatch the existing `/fix-bugs` loop automatically (the loop is already standalone via `orchestrator/src/fix-bugs-loop.ts`).

4. **Author per-bug-fix plans in `plans/active/`** mirroring the `build-to-spec-verify` auto-file pattern. Each plan ID `bug-NNN-reviewer-rejection-<slug>` with `parent-plan: feat-079`. Operator sees them; loop dispatches them.

5. **Idempotency.** If a reviewer-rejection plan already exists for the same `targetAgent + taskId + file`, update its attempt-count rather than authoring a duplicate.

## Rejected Alternatives

- **Bump the reviewer retry cap to 5** — Doesn't help. The empirical pattern is "builder ignores feedback even when retryTarget is explicit"; more retries waste budget without changing outcome.
- **Hand-write the bridge in each project's `.claude/agents/reviewer.md`** — Reviewer agents already emit the prose; the gap is consumer-side, not author-side. Lifting it to orchestrator-core is the right altitude.
- **Skip the bridge; rely on operator to manually invoke `/fix-bugs`** — Defeats the autonomous-recovery thesis. The operator just had to manually hand-patch 3 files; if they're invoking commands anyway, the factory hasn't earned its keep.

## Expected Outcomes

- [ ] `ReviewerOutput.retryTargets[]` schema extended with file/line/expected/observed/hint fields
- [ ] `runFeatureGraph` post-hook synthesizes `docs/bugs.yaml` entries from reviewer-rejected features
- [ ] `/fix-bugs` loop auto-dispatches against the synthesized bugs after `runFeatureGraph` returns
- [ ] Per-bug-fix plans authored to `plans/active/` with `parent-plan: feat-079`
- [ ] Regression: the 3 gotribe-tribe-membership reviewer rejections (or equivalent fixtures) auto-recover end-to-end without operator intervention

## Validation Criteria

- Regression test in `orchestrator/tests/` constructs a synthetic feature-graph that fails at reviewer with `retryTargets[]`. Asserts:
  - `docs/bugs.yaml` populated with N entries (one per retryTarget)
  - `plans/active/bug-*-reviewer-rejection-*.md` files exist
  - `/fix-bugs` loop runs against the entries
- Re-run the gotribe-tribe-membership build with this feature shipped — confirm `feat-test-seed-endpoints` + `feat-auth-session` + `feat-approval-decision` auto-recover instead of cascade-failing.

## Attempt Log

<!-- Populated automatically by agents. -->
