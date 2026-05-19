---
id: bug-135-keepalive-abort-still-too-tight-for-heaviest-tester-workloads
type: bug
status: approved
author-agent: human
created: 2026-05-19
updated: 2026-05-19
approved-at: 2026-05-19
parent-plan: bug-123-keepalive-abort-too-tight-for-cold-pnpm-install
supersedes: null
superseded-by: null
branch: fix/keepalive-extension-tester-workload
affected-files:
  - orchestrator/src/invoke-agent.ts
  - orchestrator/src/model-config.ts
  - orchestrator/tests/invoke-agent-liveness.test.ts
feature-area: orchestrator/keepalive-abort
priority: P0
attempt-count: 0
max-attempts: 5
error-message: |
  bug-123 (shipped 2026-05-18) bumped the default keepaliveAbortMs from 300_000 (5min) to
  600_000 (10min). Empirically still too tight for tester's heaviest workloads.
  gotribe-member-profile feat-member-delete tester 2026-05-19 hit
  abortReason: keepalive-gap-623150ms (10min 23s). The tester had already shipped 5
  commits (DELETE endpoint tests + dialog tests + Flow 4 + Flow 5 + agent_history)
  before the long-running tool call (likely full-suite coverage run) tripped the
  10min threshold.
reproduction-steps: |
  1. Strategy-C web project where the final feature's tester runs:
     - Multiple Playwright E2E specs (heavy)
     - Edge-case unit tests across 3+ files
     - Full coverage run with --coverage
     - agent_history append step
  2. The coverage run + agent_history step takes >10min on a cold-ish worktree.
  3. Keepalive abort fires.
  Empirical: gotribe-member-profile feat-member-delete 2026-05-19 — 5 tester commits
  shipped (legitimate work, all 4 test files + agent_history) then abort at
  keepalive-gap-623150ms during what was likely the final coverage/wrap-up step.
hypothesis: |
  Two paths to fix:

  Path A — Bump global default further (600_000 → 900_000 = 15min). Trivial; same
  shape as bug-123. Catches the empirical case (623s well within 900s). Risk: 15min
  for a TRULY hung agent is wasteful but not catastrophic. 15min still catches the
  empirical worst case (network hang, infinite tool-use loop) at minimal cost.

  Path B — Class-discriminate keepalive cap by agent + workload, similar to bug-107 +
  bug-122's wall-clock class discriminator. Tester on Strategy-C-web gets 15-20min;
  other agents stay at 10min. More principled but more code.

  Recommendation: ship Path A first (it's 1 line + a test) and observe. If 15min still
  hits, escalate to Path B.
---

# bug-135: Keepalive abort still too tight for heaviest tester workloads after bug-123

## Empirical case

gotribe-member-profile Mode B 2026-05-19 (pipeline-run-id `804c0550-9f3b-41a2-b1a6-652e16fd41e6`):

- **Wave 5**: `feat-member-delete` tester step dispatched at 21:02 UTC.
- Tester shipped 5 commits over the run:
  - `949c5f4` DELETE /members/:id edge-case tests (404, idempotency, boundary IDs)
  - `7a5b04d` DeletionConfirmDialog edge-case tests (disabled state, callbacks, a11y)
  - `8b182df` Playwright Flow 4 (delete-with-confirmation, serial mutation tier)
  - `551fe1f` Playwright Flow 5 (cancel-delete, read-only tier)
  - `59bb520` agent_history append to .feature-context.json
- After the 5th commit, a subsequent dispatch tick (likely `pnpm test --coverage` or pre-exit verification) ran past the 10min keepalive abort threshold.
- `stall-log.json`: `abortReason: "keepalive-gap-623150ms"` at wall-time 720148ms (12 min).

The tester's actual work was complete + committed. The abort fired on a final verification or coverage step that didn't produce intermediate SDK messages.

## Fix Approach

### Phase A — Simple default bump (chosen)

`orchestrator/src/invoke-agent.ts:1353`:

```ts
// Before (bug-123 default)
const abortMs = cfg.keepaliveAbortMs ?? 600_000;

// After (bug-135)
// bug-135 (2026-05-19): bumped from 600_000 (10min) → 900_000 (15min).
// bug-123's 10min default was still too tight for the heaviest tester
// workloads — heavy E2E coverage + agent_history wrap-up + final
// verification can push past 10min without SDK messages. Empirical
// anchor: gotribe-member-profile feat-member-delete tester
// 2026-05-19 — 5 commits shipped, abort at keepalive-gap-623150ms
// (10min 23s) on subsequent tick. 15min still catches truly hung agents.
const abortMs = cfg.keepaliveAbortMs ?? 900_000;
```

Update the JSDoc on lines 100-106 to reflect the new default.

### Phase B — Regression test

Add a test in `orchestrator/tests/invoke-agent-liveness.test.ts`:

```ts
it("default keepaliveAbortMs is 900_000 (bug-135) — allows for heavy tester workload", () => {
  // ... assert default unchanged when not explicitly overridden
});
```

### Phase C — Empirical re-test (deferred)

Re-run a Strategy-C-web project's final-wave tester and confirm completion within the new 15min window.

## Rejected Fixes

- **Path B (class discriminator) as the immediate fix** — over-engineered. Path A is 1 line; if 15min still hits, escalate.
- **Bump to 30min** — too loose. 15min margin is enough for the empirical worst case (10min 23s) with reasonable safety.
- **Dynamic adjustment based on agent workload** — too complex; defer until we have a real distribution of agent-workload measurements.

## Validation Criteria

- [ ] `orchestrator/src/invoke-agent.ts:1353` default bumped to `900_000`.
- [ ] JSDoc updated to reflect bug-135.
- [ ] Regression test added.
- [ ] Full orchestrator test suite passes (1061/1061 — all existing keepalive tests use explicit `keepaliveAbortMs` overrides).
- [ ] (Deferred — Phase C) Empirical re-run of a Strategy-C-web project's final-wave tester succeeds.

## Cross-references

- **Parent**: bug-123 (archived 2026-05-18) — original 5min→10min bump. Empirical motivator was cold pnpm install. bug-135 extends the threshold for tester's heaviest end-of-feature workload.
- **Empirical**: gotribe-member-profile Mode B 2026-05-19. Worktree state preserved at `.claude/state/804c0550-9f3b-41a2-b1a6-652e16fd41e6/stall-log.json`.

## Attempt Log

<!-- populated as the fix is made -->
