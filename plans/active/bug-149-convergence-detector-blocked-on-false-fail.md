---
id: bug-149-convergence-detector-blocked-on-false-fail
type: bug
status: draft
author-agent: human
created: 2026-05-22
updated: 2026-05-22
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/convergence-detector-blocked-on-false-fail
affected-files:
  - orchestrator/src/fix-bugs-loop.ts
feature-area: verifier
priority: P2
attempt-count: 0
max-attempts: 5
error-message: null
reproduction-steps: |
  1. Run `/fix-bugs <project>` against a bugs.yaml containing both (a) a cascade-root bug (e.g. dev-server-compile class) and (b) at least one downstream bug whose fix-attempt diagnostic returns `blocked-on:<cascade-root-bug-id>`.
  2. The downstream bug gets dispatched in the same iteration (or before the cascade-root resolves).
  3. Attempt 1: bug-fixer returns "blocked-on:bug-X" diagnostic.
  4. Attempt 2: bug-fixer dispatched again (same iteration's retry OR next iteration before cascade-root cleared) — returns byte-identical "blocked-on:bug-X" diagnostic.
  5. bug-073 convergence detector compares the last 2 errorLog entries → byte-identical match → marks bug as `failed` with `failureClass: convergence-no-progress`.
  6. The downstream bug is never retried even though the cascade-root bug subsequently resolves later in the same run.
stack-trace: null
---

# bug-149-convergence-detector-blocked-on-false-fail: bug-073 convergence detector ignores cross-bug `blocked-on:` sequencing → false-fails attempts that are waiting on a cascade-root

## Bug Description

The bug-073 convergence detector in `orchestrator/src/fix-bugs-loop.ts` compares the last 2 entries in `bug.errorLog`; when they're byte-identical, it marks the bug `failed` with `failureClass: "convergence-no-progress"` and saves a retry slot. The premise: if the same error reappears verbatim, the agent isn't making progress and retrying again would burn more budget for no signal.

This premise holds for genuine convergence — e.g. "syntax error at line 42" reappearing means the agent is stuck. It does NOT hold when the error message describes a **cross-bug sequencing wait**: e.g. `"blocked-on:bug-compile-tooling-pre-flight; synthesized spec + failure HTML both missing — dev-server never came up (dev-server-compile class)"`. In that case the agent is correctly reporting "I can't make progress on this bug until bug-X is fixed". If bug-X is still pending or in-progress in the same run, the right answer is to wait + retry later, not to mark failed.

**Empirical case:** `gotribe-event-calendar` 2026-05-22 `/fix-bugs` run. The bug `bug-flow-flow-5-walks-11-interaction` returned a `blocked-on:bug-compile-tooling-pre-flight` diagnostic on attempts 1 and 2 (byte-identical). The convergence detector escalated to `failed` on attempt 2. But `bug-compile-tooling-pre-flight` was successfully resolved later in the same loop run. The downstream flow-5 bug is now stuck at `failed` and won't auto-retry — it'd need a manual `/fix-bugs` re-dispatch after the cascade root clears (which it has).

Net effect: legitimate cross-bug sequencing produces false-failures. Operator has to manually re-enable retries on these bugs to reclaim them.

**Expected:** Convergence detector skips its byte-identical-rule when the message matches a cross-bug `blocked-on:bug-<id>` pattern AND the referenced bug is still pending or in-progress. The dispatch is held + retried in a subsequent iteration after the referenced bug resolves.

**Actual:** Convergence detector treats `blocked-on:` repetition as ordinary convergence. Marks failed prematurely.

## Reproduction Steps

1. Project with `docs/bugs.yaml` containing a cascade-root bug (e.g. `bug-compile-tooling-pre-flight` with source `dev-server-compile`) AND at least one downstream flow-execution-failure bug.
2. Dispatch `pnpm --filter orchestrator start generate <project> --resume-feature-graph --bugs-yaml-mode=append --max-concurrent 3`.
3. Inspect `docs/bugs.yaml` after the run — look for downstream bug entries with `failureClass: "convergence-no-progress"` AND `errorLog` containing the `blocked-on:bug-X` pattern.
4. Confirm the referenced cascade-root bug now has `status: "completed"` later in the same bugs.yaml — proves the wait was legitimate + the false-fail wasted a slot.

## Error Output

From the empirical case:

```yaml
- id: bug-flow-flow-5-walks-11-interaction
  status: failed
  failureClass: convergence-no-progress
  attempts: 2
  maxAttempts: 3
  errorLog:
    - "[bug-fixer] blocked-on:bug-compile-tooling-pre-flight; synthesized spec + failure HTML both missing — dev-server never came up (dev-server-compile class)"
    - "[bug-fixer] blocked-on:bug-compile-tooling-pre-flight; synthesized spec + failure HTML both missing — dev-server never came up (dev-server-compile class)"
    - "[bug-073-convergence-detector] last 2 errorLog entries byte-identical: [bug-fixer] blocked-on:bug-compile-tooling-pre-flight; synthesized spec + failur... — escalating to failed without exhausting maxAttempts cap (saved 1 retry slot)"

# elsewhere in the same bugs.yaml:
- id: bug-compile-tooling-pre-flight
  status: completed # ← was resolved AFTER flow-5 was already marked failed
```

## Root Cause Analysis

`orchestrator/src/fix-bugs-loop.ts` — `bug-073` convergence detection logic. The byte-identical-last-2-errors check is too aggressive when the error is a cross-bug-sequencing diagnostic. The pattern is recognizable by:

- Message prefix containing `blocked-on:bug-<id>` (canonical shape: `[<agent>] blocked-on:bug-<slug>; ...`)
- The referenced bug-id matches another bug entry in the same `bugs.yaml` whose `status` is `pending` or `in-progress`

When both conditions hold, the dispatch should be held / deferred to the next outer iteration rather than marked failed. Once the referenced bug's status flips to `completed`, the downstream bug becomes retry-eligible.

This is a **convergence-detector false-positive class**. The detector itself is correct logic for ordinary errors; the gap is that it lacks a carve-out for cross-bug-sequencing diagnostics.

## Fix Approach

1. **Add a `blocked-on:` parser to the convergence detector** — extract the referenced bug-id from messages matching `/blocked-on:(bug-\S+)/`.
2. **Skip convergence escalation** when:
   - Both last-2 errorLog entries match `blocked-on:bug-<id>` (any id), AND
   - At least one referenced bug-id has `status === "pending" || status === "in-progress"` in the current bugs.yaml snapshot.
3. **Add a new errorLog entry** when convergence is skipped:
   ```
   [bug-073-convergence-detector] last 2 errorLog entries byte-identical but match blocked-on:<bug-id> pattern + referenced bug is still pending; holding retry until next iteration (per bug-149).
   ```
4. **Treatment in the dispatch loop**: when convergence-skip fires, the bug remains at its current attempt count but doesn't get re-dispatched in the same iteration. The outer rounds-orchestrator iteration re-derives + re-dispatches naturally.

**No schema changes.** Pure logic-tweak in the convergence detector.

## Rejected Fixes

- **Always retry on `blocked-on:` regardless of cascade-root status** — Rejected because: if the cascade-root bug ALSO fails (e.g. exhausted retries on the dev-server-compile fix), the downstream bug's repeated retries would burn budget on the same blocked diagnostic forever. The fix needs to honor "blocked-on:X completed" → retry AND "blocked-on:X failed" → cascade-fail (or operator-routed).
- **Move convergence detection AFTER cascade-root resolution** — Rejected because: dispatches happen in parallel within an iteration; cascade-root may resolve in the same iteration as the downstream attempt. The fix needs to be a per-attempt check, not a per-iteration ordering change.
- **Add a `dependsOn` field to bugs.yaml schema + use the dependency graph** — Rejected because: the current bug-filing path doesn't have visibility into cross-bug dependencies at filing-time. The `blocked-on:` diagnostic is the agent's runtime-discovered dependency signal — works without schema churn.

## Validation Criteria

1. **Regression test #1** — dispatch a bugs.yaml with 1 cascade-root bug + 1 downstream bug whose bug-fixer mock returns `blocked-on:<cascade-root-id>` on attempts 1 and 2 → confirm the downstream bug stays `pending`, not `failed`, after attempt 2.
2. **Regression test #2** — same setup, but cascade-root bug ALSO fails → confirm the downstream bug eventually marks `failed` (with a `failureClass` that signals cascade-root-failed, not `convergence-no-progress`).
3. **Regression test #3** — dispatch a bug whose attempts both return byte-identical NON-`blocked-on` errors → confirm convergence detector still fires correctly (no regression to existing path).
4. **Empirical re-test on `gotribe-event-calendar`** — manually clear `bug-flow-flow-5-walks-11-interaction`'s `status: failed` flag back to `pending` → re-run `/fix-bugs` → confirm the bug now resolves (or fails for a non-convergence reason) since the cascade-root is already completed.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `plans/active/bug-148-entry-verify-bypasses-round-gate.md` — sibling structural bug filed in the same session. Both surfaced during the gotribe-event-calendar 2026-05-22 `/fix-bugs` empirical run.
- `plans/active/bug-150-systemic-fixer-wall-clock-too-tight-for-parity-layout-regrouping.md` — sibling failure-class bug from the same empirical run. Different failure mode (wall-clock-stall vs convergence-on-blocked-on); also `failureClass: convergence-no-progress` but the convergence is on the stall-timeout message, not on `blocked-on:`.
- `orchestrator/src/fix-bugs-loop.ts` (search for `convergence-no-progress` + `bug-073`) — primary fix site.
- `packages/orchestrator-contracts/src/bugs-yaml.ts` — `errorLog[]` shape + `failureClass` enum; no schema changes needed for this fix.
- bug-073 (convergence detector) — the upstream feature this bug refines, not contradicts.
