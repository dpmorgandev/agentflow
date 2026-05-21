---
id: bug-141-prompt-placeholder-literal-and-rich-shape-backfill
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-21
updated: 2026-05-21
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/prompt-placeholder-literal-and-rich-shape-backfill
affected-files:
  - orchestrator/src/invoke-agent.ts
  - orchestrator/tests/invoke-agent.test.ts
feature-area: orchestrator/agent-prompt
priority: P1
attempt-count: 1
max-attempts: 5
error-message: "tester/reviewer sentinel example contained literal `<your-X-task-id>` placeholder strings; Sonnet 4.6 copied them verbatim into output; orchestrator couldn't map back to dispatched task-ids → 'agent did not report outcome' → cap exhausted"
reproduction-steps: "Dispatch a tester. Inspect the orchestrator-built prompt — sentineled example contains literal `<your-tester-task-id>` placeholder. Some models (empirically Sonnet 4.6 on gotribe-auth-signup feat-account-settings 2026-05-21) copy the placeholder verbatim into the output JSON's taskOutcomes key. translateOutcomes sees rawOutcomes is truthy + skips bug-140's rich-shape backfill + doesn't find the actual task-id → fall-through to 'agent did not report outcome'."
stack-trace: null
---

# bug-141-prompt-placeholder-literal-and-rich-shape-backfill: bug-140 placeholder strings + missing fallback when rawOutcomes has wrong keys

## Bug Description

Two coupled issues that combined to cascade-fail `feat-account-settings` on gotribe-auth-signup 2026-05-21:

1. **Placeholder literal in prompt example.** bug-140's sentinel example for the tester contained `"taskOutcomes": { "<your-tester-task-id>": "failed" }`. Sonnet 4.6 interpreted the placeholder LITERALLY, emitting the exact string `"<your-tester-task-id>"` as a JSON key. Reviewer's example had the same `<your-review-task-id>` placeholder pattern; happened to work for reviewer dispatches in this run, but the same risk applies.

2. **No fallback when rawOutcomes is present but irrelevant.** bug-140's `translateOutcomes` rich-shape backfill checks `!rawOutcomes` as a guard. When the agent emitted `taskOutcomes: { "<your-tester-task-id>": "failed" }`, rawOutcomes was truthy (non-null object with one key) → bug-140 guard skipped → legacy fallback ran → didn't find the actual task-id → "agent did not report outcome" for all 3 tester attempts → tester counter exhausted → feature failed.

Combined damage: feat-account-settings failed at tester step with 3 wasted ~$0.5 attempts (≈$2 burn), all on a placeholder literal mistake my own bug-140 introduced.

## Reproduction Steps

1. Run any Mode B project to the tester step.
2. Tester emits TesterOutput-shape JSON with `taskOutcomes: { "<your-tester-task-id>": "failed" }` (literal placeholder).
3. translateOutcomes: rawOutcomes truthy → bug-140 backfill skipped → legacy fallback → "agent did not report outcome".
4. Orchestrator retries tester twice more (each potentially producing the same literal-placeholder mistake).
5. Cap exhausted → feature failed.

Empirical case: `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-account-settings/tester-attempt-{1,2,3}.json`. All three had `output.errors[account-settings-edge-tests]: "agent did not report outcome"`.

## Root Cause Analysis

1. **Prompt-side**: bug-140's sentinel example used `<your-tester-task-id>` thinking the agent would substitute. Sonnet 4.6 didn't. The basic-shape example (pre-bug-139) used `"scaffold-next-app"` (a concrete-looking string), which is less ambiguous — agents treat it as an example to mimic, not as a placeholder to substitute.

2. **Parse-side**: bug-140's rich-shape backfill in `translateOutcomes` checks `!rawOutcomes` — meaning it only fires when taskOutcomes is COMPLETELY absent. When taskOutcomes is present-but-irrelevant (placeholder key), the check fails-closed → falls through to legacy fallback → wrong outcome.

## Fix Approach

### Change 1: buildAgentPrompt uses actual task-id (defense at prompt level)

Use `args.tasks[0]?.id` as the JSON key in the sentinel example. The first dispatched task's actual ID is concrete + unambiguous. Applies to reviewer + tester + builder branches (consistency).

Pre-fix (placeholder): `"taskOutcomes": { "<your-tester-task-id>": "failed" }`
Post-fix (concrete): `"taskOutcomes": { "${args.tasks[0].id}": "failed" }`

For builder dispatches that were using the legacy `"scaffold-next-app"` hardcoded example, also switch to args.tasks[0].id for consistency. The pre-existing test that asserted `"scaffold-next-app"` is updated to assert the actual task-id (`"t1"`).

### Change 2: translateOutcomes rich-shape backfill also fires on wrong-key taskOutcomes (defense at parse level)

Extend the backfill condition from `!rawOutcomes` to `!rawOutcomes || rawOutcomesHasNoMatchingTaskId`. When rawOutcomes is present but has zero overlap with the dispatched task-ids, treat the agent's structured rich-shape signals (success / genuineProductBugs[] / overallVerdict) as the source of truth.

Applies to BOTH the bug-139 reviewer branch (overallVerdict-driven) AND the bug-140 tester branch (success + genuineProductBugs-driven).

### Regression tests (3 new)

- buildAgentPrompt uses actual args.tasks[0].id in tester sentinel example
- translateOutcomes rich-shape backfill fires when taskOutcomes has placeholder key + zero overlap with dispatched + genuineProductBugs[] populated → derive failed
- translateOutcomes preserves matching-key behavior (no false-positive backfill when taskOutcomes IS correct)

Existing bug-139/bug-140 test updated: the backend-builder happy-path assertion now expects `"t1"` (the dispatched task's actual ID) instead of the hardcoded `"scaffold-next-app"` literal.

## Rejected Fixes

- **Keep placeholder + add prompt warning** — added complexity; agents-as-string-mimics behavior is well-known + the concrete-task-id fix has zero downside.
- **Throw on wrong-key taskOutcomes** — too harsh; rich-shape backfill is the right response when the agent's structured signals ARE present.
- **Pre-validate the agent's output against expected task-ids before legacy fallback** — fragile; misses the case where rawOutcomes has partial-correct + partial-placeholder keys.

## Validation Criteria

- Unit test: tester dispatch with task-id="account-settings-edge-tests" → prompt contains `"account-settings-edge-tests": "failed"` (NOT `<your-tester-task-id>`).
- Unit test: tester emits placeholder taskOutcomes + genuineProductBugs[] populated → translateOutcomes backfill derives failed + reports the bugs.
- Unit test: tester emits correct taskOutcomes + matching task-id → legacy path used (no false backfill).
- Empirical: re-run gotribe-auth-signup feat-account-settings → tester now sees the concrete task-id in the prompt example → either substitutes correctly OR (defense-in-depth) the rich-shape backfill rescues the dispatch.
- 1127/1127 orchestrator tests pass (was 1124 baseline + 3 new bug-141).

## Attempt Log

### Attempt 1 — 2026-05-21 — shipped

Two-layer fix: prompt-side concrete task-id + parse-side wrong-key fallback. 3 regression tests + 1 existing test update. All 1127 tests green. Ready to merge + verify on gotribe-auth-signup feat-account-settings recovery.
