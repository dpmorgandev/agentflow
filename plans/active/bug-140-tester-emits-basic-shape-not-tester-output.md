---
id: bug-140-tester-emits-basic-shape-not-tester-output
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-21
updated: 2026-05-21
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/tester-emits-tester-output
affected-files:
  - orchestrator/src/invoke-agent.ts
  - packages/orchestrator-contracts/src/tester.ts
  - .claude/agents/tester.md
  - orchestrator/tests/invoke-agent.test.ts
feature-area: orchestrator/tester-retry-routing
priority: P0
attempt-count: 1
max-attempts: 5
error-message: "tester.attempt-N.json has no genuineProductBugs[]; bug-121 routing skipped; legacy retry re-dispatches tester; counter exhausts on tester task instead of builder task"
reproduction-steps: "Run any Mode B project. Let the tester find a real product bug. Inspect dispatches/<featureId>/tester-attempt-N.json — output has taskStatus + errors with bug narrative in `errors` but NO populated genuineProductBugs[] structured field. Verify via grep that the tester's emitted JSON matches the basic { taskOutcomes, errors } shape (not TesterOutput)."
stack-trace: null
---

# bug-140-tester-emits-basic-shape-not-tester-output: tester emits TaskOutcome shape, not TesterOutput — bug-121 routing silently skipped

## Bug Description

Sibling of bug-139 for the tester. The same root cause manifests on the tester dispatch path: `buildAgentPrompt`'s universal sentinel template (pre-bug-140) showed `{ "taskOutcomes": ..., "errors": ... }` as the LAST instruction. The tester rationally emitted THAT shape — putting genuine-bug diagnostics in the `errors` field instead of populating the structured `genuineProductBugs[]` array.

The bug-121 tester-driven retry routing (`feature-graph.ts:1495-1611`) only fires when `result.genuineProductBugs && result.genuineProductBugs.length > 0`. With the basic-shape emission, `genuineProductBugs` stayed empty post-parse → routing branch never entered → legacy per-task retry loop fired → orchestrator re-dispatched the TESTER → tester counter exhausted (e.g. `<featureId>/<X-tester-tests>: 2`) → feature marked failed → cascade-aborted downstream.

Empirical case: gotribe-auth-signup 2026-05-21 feat-protected-home. All 3 tester attempts had `output.genuineProductBugs` absent + the bug narrative in `output.errors`. Attempt 3's errors field literally read `"Genuine product bug: apps/web/middleware.ts:23 uses searchParams.set('from', pathname) producing ?from=, but flow-6 spec requires ?next=. 2 tests failing at middleware.test.ts:28,44"` — a perfect 1-line fix recipe that the orchestrator couldn't route because the structured field was empty.

## Root Cause Analysis

Three coupled issues (mirror of bug-139's analysis):

1. **`buildAgentPrompt`'s universal template overrides the tester's contract.** `.claude/agents/tester.md:238-258` instructs the tester to emit TesterOutput. The orchestrator-appended template said "return a final JSON message with shape: { taskOutcomes, errors }" + showed basic-shape in the sentinels. The dispatch-template instruction is LAST + LITERAL.

2. **`TesterOutput` schema lacks `taskOutcomes` + `errors` fields.** `success`, `featureId`, `testsWritten`, `testsRun`, `coverageTotal`, `coverageBuilderOnly`, `policyCheck`, `genuineProductBugs`, `headSha`, `warnings` were required/defaulted. The basic `{ taskOutcomes, errors }` shape couldn't be emitted as-is without restructuring.

3. **`translateOutcomes` didn't recognize TesterOutput shape.** If a tester emitted pure TesterOutput (no taskOutcomes), `translateOutcomes` fell into "no parseable outcome" → marked all tasks failed without routing context.

## Fix Approach

Same three-coordinated-change pattern as bug-139:

1. **`packages/orchestrator-contracts/src/tester.ts`** — Add OPTIONAL `taskOutcomes` + `errors` to `TesterOutput`. Additive; legacy emissions unaffected.

2. **`orchestrator/src/invoke-agent.ts::buildAgentPrompt`** — Extend agent-aware sentinel example to include `agent === "tester"` branch. Show TesterOutput shape with `genuineProductBugs[]` populated (the COMMON case the tester needs to emit when flagging bugs).

3. **`orchestrator/src/invoke-agent.ts::translateOutcomes`** — Defensive TesterOutput-shape detection. If a tester emits pure rich-shape without inline taskOutcomes, derive per-task status from `success === false || genuineProductBugs.length > 0` → all failed; else all completed. Inserted BEFORE the legacy fallback so the new path takes precedence.

4. **`.claude/agents/tester.md`** — Reinforce: the sentineled JSON IS the TesterOutput. Show combined-shape example. Cross-reference bug-140's empirical motivator.

## Validation Criteria

- Unit test: TesterOutput + inline taskOutcomes + genuineProductBugs[] → genuineProductBugs populated on result
- Unit test: pure TesterOutput (no taskOutcomes) + success=false + genuineProductBugs[]>0 → translateOutcomes derives failed
- Unit test: pure TesterOutput with success=true + no bugs → translateOutcomes derives completed
- Unit test: buildAgentPrompt for tester includes TesterOutput example in sentinels
- Unit test: legacy basic-shape still parses via legacy fallback (back-compat)
- Empirical: re-run gotribe-auth-signup feat-protected-home resume → tester emits TesterOutput → bug-121 routes middleware bug to web-frontend-builder → builder applies 1-line fix → tester re-runs → passes → feature merges
- 1124/1124 orchestrator tests pass (was 1119 baseline + 5 new bug-140)

## Cross-references

- `plans/archive/bug-139-reviewer-emits-basic-shape-not-reviewer-output.md` — sibling fix for the reviewer; this bug completes the symmetric pair
- `plans/archive/investigate-037-reviewer-retry-divergence-empirical-corpus.md` — parent investigation whose code-read confirmed bug-139's root cause; bug-140 is the structurally identical analog for the tester path
- `feature-graph.ts:1495-1611` — bug-121 routing path the structured-field-emission unblocks

## Attempt Log

### Attempt 1 — 2026-05-21 — shipped

Followed bug-139's pattern exactly. Schema bump + buildAgentPrompt agent-aware example + translateOutcomes rich-shape detection + tester.md reinforcement + 5 regression tests. 1124/1124 orchestrator tests + 18/18 tester contract tests pass. Ready to merge + verify on gotribe-auth-signup feat-protected-home resume.
