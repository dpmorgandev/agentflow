---
id: bug-121-feature-graph-ignores-tester-genuine-product-bugs
type: bug
status: draft
author-agent: claude-opus-4-7
created: 2026-05-18
updated: 2026-05-18
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/feature-graph-tester-bug-routing
affected-files:
  - orchestrator/src/feature-graph.ts
  - .claude/rules/testing-policy.md
feature-area: factory/orchestrator
priority: P1
attempt-count: 0
max-attempts: 5
error-message: |
  feat-test-seed-routes — feature-graph cascade-failed because tester
  burned its 3 retries on a genuine product bug that should have been
  re-dispatched to the backend-builder per the documented retry ladder.
stack-trace: null
---

# bug-121: feature-graph per-task retry re-dispatches the SAME agent on tester failures, ignoring `genuineProductBugs[]` → builder

## Bug Description

The `.claude/rules/testing-policy.md §Genuine product bug — CONSTRAINT` retry ladder mandates:

> **Tester flags a genuine product bug** → task marked failed; orchestrator re-invokes builder with tester's failing test as context (per-task retry, max 3).

But the actual implementation at `orchestrator/src/feature-graph.ts:1414-1453` re-dispatches `agent: agentName` (the same agent that just ran) on every per-task retry. When the tester's task fails with `taskStatus.<id> = "failed"` due to a genuine product bug (the tester's edge tests pass-by-spec but fail-by-build), the orchestrator re-dispatches the **tester** instead of the **backend-builder**. The tester burns its 3-retry budget trying to "fix" tests that are correctly asserting the spec, and the feature cascade-fails.

The `genuineProductBugs[]` field is defined in `packages/orchestrator-contracts/src/tester.ts:72` and referenced in comments at lines 674 + comments in fix-bugs-loop.ts, but **NOT consumed** by the feature-graph's per-task retry routing.

## Reproduction Steps

This bug fires whenever a backend-builder ships an implementation that violates a spec invariant the tester's edge tests check. Empirical case:

1. `feat-test-seed-routes` task spec: "Strategy-C `/test/seed` endpoint MUST bulk-insert in a single transaction" (per testing-policy.md §Strategy-C-test-seed-contract).
2. Backend-builder (gotribe-tribe-wizard 2026-05-18) authored `apps/api/src/routes/test-seed.ts` POST /seed handler doing `await app.db.execute(sql\`INSERT...\`)`in a loop — NO`app.db.transaction(...)` wrapper.
3. Tester authored `test-seed.edge.test.ts` line 142: `expect(mockTransaction).toHaveBeenCalledOnce()` — correctly asserting the contract.
4. Test failed: `AssertionError: expected "spy" to be called once, but got 0 times`.
5. Tester returned `taskStatus.test-seed-routes-tests = "failed"` (presumably with `genuineProductBugs[]` populated — the contract supports it, but we can't verify without preserved tester output).
6. Feature-graph per-task retry block (line 1419) re-dispatched the tester (agentName = "tester") with retry counter += 1.
7. Repeated 3× until retry cap hit → feature marked failed → cascade-aborted `feat-e2e-suite`.

The backend-builder was NEVER re-dispatched. The product bug stays in master IF the feature merges (it didn't here, but if a different tester had less rigorous edge tests, this kind of bug could land).

## Error Output

```
[from gotribe-tribe-wizard 2026-05-18 Mode B run e48ecbda-60de-4b0b-9cf8-d37a037fcc70:]
counters.json:
  feat-test-seed-routes/test-seed-routes-tests: 2 (== TASK_RETRY_CAP exhausted)

worktree feat-test-seed-routes/.claude/state/recent-attempts.json:
  3 tester dispatches at 14:07, 14:15, 14:17

feature-graph-progress.json:
  failed: ["feat-test-seed-routes"]
  aborted: ["feat-e2e-suite"]   ← cascade
```

## Root Cause Analysis

`orchestrator/src/feature-graph.ts:1419-1453` per-task retry:

```typescript
while (!ctx.retryCounters.isExhausted("task-retry", counterKey)) {
  const counterValue = ctx.retryCounters.increment("task-retry", counterKey);
  // ...
  const retryResult = await ctx.invokeAgent({
    agent: agentName, // ← BUG: always re-dispatches the agent that just failed
    cwd: worktreeCwd,
    featureContext,
    tasks: [t],
    retryContext: {
      taskId: t.id,
      errorMessage: result.errors[t.id] ?? "unknown error",
    },
  });
  // ...
}
```

When `agentName === "tester"` and the tester's failure mode is `genuineProductBugs[]` non-empty (the spec-consistent failure path), the retry MUST re-dispatch the builder that authored the buggy production code. The current code unconditionally re-dispatches the tester.

The `TesterOutput` contract supports the routing — `genuineProductBugs: GenuineProductBug[]` each have `task: string` (the originating builder-task id) and `file: string` + `expected: string` + `actual: string` + `failingTest: string`. The retry routing should:

1. Read `result.genuineProductBugs[]` from the tester's return JSON.
2. If non-empty AND `agentName === "tester"`, group bugs by their `task` field, look up each task's `agent` in `feature.tasks[]`, re-dispatch that builder with the bugs as retryContext.
3. ELSE (tester-authoring failure), retry tester as today.

The post-build `fix-bugs-loop` already has comparable logic for `genuineProductBugs[]` → builder routing (`orchestrator/src/fix-bugs-loop.ts:1755 + 1927`). The feature-graph just needs to mirror it.

## Fix Approach

1. **Schema check.** Confirm `TesterOutputSchema` (`packages/orchestrator-contracts/src/tester.ts`) exposes `genuineProductBugs: GenuineProductBug[]` and that the tester agent actually populates it on production-bug failures.

2. **Route by failure class.** In `orchestrator/src/feature-graph.ts:1419-1453`, before incrementing the retry counter for a tester task, inspect the tester's return JSON:

   ```typescript
   if (agentName === "tester" && (result.genuineProductBugs?.length ?? 0) > 0) {
     // Re-dispatch each bug to its originating builder
     for (const bug of result.genuineProductBugs) {
       const originatingTask = feature.tasks.find((t) => t.id === bug.task);
       if (!originatingTask) continue; // log warning + skip
       const originatingAgent = originatingTask.agent; // e.g. "backend-builder"
       const builderCounterKey = `${feature.id}/${originatingTask.id}`;
       // increment that builder-task's retry counter, dispatch builder
       const retryResult = await ctx.invokeAgent({
         agent: originatingAgent,
         cwd: worktreeCwd,
         featureContext,
         tasks: [originatingTask],
         retryContext: {
           taskId: originatingTask.id,
           errorMessage: formatGenuineProductBugAsRetryContext(bug),
         },
       });
       // ... track outcome
     }
     // After all bug-redispatches, re-run the tester ONCE to verify
     // (don't loop here — caller will if needed).
   } else {
     // Existing tester-authoring retry path
   }
   ```

3. **Cap arithmetic.** Bug-redispatches consume the BUILDER's per-task retry counter, not the tester's. If the builder's counter hits the cap on a re-dispatch, that signals "the builder can't fix what the tester is asking for" — escalate via `/plan-investigation` per the canonical retry ladder.

4. **Audit existing tester retries.** Backfill tests confirming `genuineProductBugs[]` non-empty triggers builder re-dispatch + empty triggers tester re-dispatch.

5. **Cross-reference**: update `.claude/rules/testing-policy.md` to point at the actual code path implementing the ladder (currently the doc is aspirational; the code is missing the half).

## Attempt Log

(none yet — plan not approved)

## Acceptance Criteria

- [ ] `orchestrator/src/feature-graph.ts` per-task retry branches on `agentName === "tester" && genuineProductBugs?.length > 0`
- [ ] Builder re-dispatch consumes the BUILDER's per-task retry counter (not the tester's)
- [ ] After all bug-redispatches, tester re-runs once to verify the bugs are fixed
- [ ] Unit / integration test in orchestrator covering: tester returns `genuineProductBugs: [{task: "tribes-create-endpoint", ...}]` → backend-builder re-dispatched
- [ ] Regression test: tester returns `genuineProductBugs: []` and `taskStatus.X: "failed"` → tester re-dispatched (today's path)
- [ ] `.claude/rules/testing-policy.md` updated with the actual code-path reference

## Cross-references

- Empirical motivator: `projects/gotribe-tribe-wizard` 2026-05-18 Mode B run — `feat-test-seed-routes` cascade-failed because the tester's single-transaction edge test correctly flagged the backend's loop-of-execute bug, but the orchestrator burned the tester's retry budget instead of re-dispatching the backend-builder.
- bug-118 / bug-119 / bug-120 — sibling factory bugs from the same Mode B run.
- `orchestrator/src/fix-bugs-loop.ts:1755 + 1927` — the comparable already-working routing logic for `genuineProductBugs[]` in the post-build fix-loop. Use as reference implementation.
- `.claude/rules/testing-policy.md §Retry ladder` — the documented ladder this bug breaks.
- `investigate-023` — the "tester prefers spec-fixes over flagging product bugs" investigation. Once bug-121 ships, investigate-023's mechanical detector becomes the second line of defense; bug-121 closes the routing gap that motivated the deeper investigation.

## Severity rationale

P1 (not P0) because:

- The bug surfaces when a builder ships a spec-violating implementation. That's the failure mode `genuineProductBugs[]` was designed for — and the tester is correctly flagging it. Without bug-121's fix, the bad code does NOT land in master (the feature cascade-fails instead) — so the bug is "expensive false-negative" rather than "silent landing of bad code". The post-build `fix-bugs-loop` would also catch it after merge (because IT consumes genuineProductBugs).
- P0 would be the latter case: silent landing of bad code. We don't have that here.
- Promote to P0 if a future audit shows feature-graph EVER merging a feature whose tester returned non-empty `genuineProductBugs[]`.
