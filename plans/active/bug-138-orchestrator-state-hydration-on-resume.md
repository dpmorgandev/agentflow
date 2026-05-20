---
id: bug-138-orchestrator-state-hydration-on-resume
type: bug
status: draft
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/orchestrator-state-hydration-on-resume
affected-files:
  - orchestrator/src/state-persistence.ts
  - orchestrator/src/retry-counters.ts
  - orchestrator/src/budget-tracker.ts
  - orchestrator/src/cli.ts
  - orchestrator/tests/state-persistence.test.ts
feature-area: orchestrator/state-persistence
priority: P2
attempt-count: 0
max-attempts: 5
error-message: "counters.json / budget cumulativeUsd reset to baseline on /resume-build instead of hydrating from disk"
reproduction-steps: "Run /start-build → spend $X. /pause-build. /resume-build. Observe cumulativeUsd shows fresh-session spend ($Y) instead of cumulative ($X + $Y). Same for retry-counter keys that didn't tick this session."
stack-trace: null
---

# bug-138-orchestrator-state-hydration-on-resume: counters + budget don't hydrate from disk on resume

## Bug Description

When the orchestrator is invoked with `--resume-feature-graph --pipeline-run-id <id>`, the `state-persistence.ts` loader appears to be losing prior-session state for `RetryCounters` + `BudgetTracker`. After a pause + resume:

- `counters.json::budget.cumulativeUsd` resets to ONLY this session's spend (e.g. $1.91) instead of cumulative ($28.54 baseline + $1.91 = $30.45).
- `counters.json::retryCounters.task-retry` only contains keys that ticked THIS session; prior session's counter values are lost.

Empirical case: gotribe-auth-signup run `2a03d5f5-538f-47d0-9ed6-fcdd744df856`. Pre-pause cumulativeUsd was $28.54 + retry-counters had 13 keys (multiple features). After resume + 1 reviewer dispatch, counters.json showed cumulativeUsd: $1.91 + only 1 retry-counter key (`feat-auth-signup/signup-review: 2`). All prior session data was overwritten.

## Reproduction Steps

1. Run `/start-build <project>`. Let it run until cumulativeUsd > $5 + retry-counters has ≥ 3 keys.
2. `/pause-build <project>`.
3. `/resume-build <project>`.
4. After the orchestrator has dispatched ≥ 1 agent in the resumed session, inspect `projects/<project>/.claude/state/<runId>/counters.json`.
5. Observe: cumulativeUsd reflects only the resumed-session spend, NOT cumulative. Retry-counters only contains keys ticked this session.

## Error Output

Not a crash — silent data loss. Observable as the cumulativeUsd / counters.json values being unexpectedly low after resume.

From gotribe-auth-signup 2026-05-20:

- Pre-pause snapshot (`counters.json` lastUpdatedAt `2026-05-20T20:15:22`): `cumulativeUsd: 28.54`, 13 task-retry keys.
- Post-resume snapshot (lastUpdatedAt `2026-05-20T21:27:16`): `cumulativeUsd: 1.91`, 1 task-retry key.
- After path-(a) salvage (final, lastUpdatedAt unchanged at 21:27): still showing $1.91.

## Root Cause Analysis

Unknown without code inspection. Hypotheses (in order of likelihood):

1. **`saveState` writes full snapshot from in-memory state, but in-memory state isn't fully hydrated from disk on resume.** The orchestrator's startup probably calls `loadState` to read the snapshot but doesn't fully populate `RetryCounters.counters` and `BudgetTracker.cumulativeUsd` from it. Each subsequent save then overwrites disk with the partially-populated in-memory state.
2. **Schema validation rejects the loaded snapshot silently and falls back to fresh state.** If the snapshot's structure has drifted (e.g. operator hand-edit produces an unexpected shape), the loader might silently discard it. This wouldn't be the case for the gotribe-auth-signup observation since the original counters.json was orchestrator-written; but possible in other cases.
3. **Race between loadState + first saveState** — the first `saveState` of the resumed session writes BEFORE `loadState` completes (or before the hydration is committed to in-memory state). Less likely if both are synchronous.

Need to read `orchestrator/src/state-persistence.ts` + `retry-counters.ts` + `budget-tracker.ts` + the resume-path wiring in `cli.ts` to confirm.

## Fix Approach

1. **Read the state-persistence layer end-to-end** + identify the actual hydration gap.
2. **Most likely fix**: ensure `RetryCounters.constructor` / `BudgetTracker.constructor` accept a `seed` parameter from a hydrated snapshot, and the resume path in `cli.ts` calls `loadState` BEFORE constructing those objects so the seed is available.
3. **Add a regression test** in `state-persistence.test.ts`: write a snapshot with $X cumulative + N counter keys → reconstruct via `loadState` → assert in-memory state matches snapshot.
4. **Add an integration test** for the resume-path round-trip: simulate a 2-session run (initial spend + counters → snapshot → resumed-session loads → first save preserves prior values + adds new).
5. **Defensive**: if the resume-path detects a snapshot drift (e.g. operator hand-edit), log a clear warning but DO NOT silently fall back to fresh state — surface the schema mismatch to the operator.

## Rejected Fixes

- **Treat resume as cumulative-from-zero** (silently accept the current behavior) — wrong from a budget-cap perspective. The orchestrator's per-pipeline cost cap (`perPipelineMaxUsd` in models.yaml) should apply to TRUE cumulative spend, not per-session. Otherwise an unscrupulous operator could keep pausing + resuming to bypass the cap.
- **Tell operators to NOT trust counters.json post-resume** — gives up observability without solving the underlying load bug.

## Validation Criteria

- Unit test: round-trip a snapshot through `saveState` → `loadState` → assert in-memory state equals the snapshot.
- Unit test: resume scenario — write snapshot A; construct fresh `RetryCounters` + `BudgetTracker` via the resume path; assert their initial state equals snapshot A; tick one counter + record one cost; save; reload; assert the new snapshot is A + the tick + the new cost.
- Empirical: re-run gotribe-auth-signup-style scenario (pause mid-run + resume). After 1 dispatch in resumed session, `cumulativeUsd` should reflect cumulative not per-session.

## Attempt Log

<!-- Populated as implementation proceeds. -->
