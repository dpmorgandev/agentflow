---
id: bug-150-systemic-fixer-wall-clock-too-tight-for-parity-layout-regrouping
type: bug
status: draft
author-agent: human
created: 2026-05-22
updated: 2026-05-22
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/systemic-fixer-wall-clock-parity-layout-regrouping
affected-files:
  - orchestrator/src/invoke-agent.ts
  - orchestrator/src/fix-bugs-loop.ts
  - orchestrator/src/bug-fix-context.ts
feature-area: verifier
priority: P2
attempt-count: 0
max-attempts: 5
error-message: "[systemic-fixer] error_stall_timeout: wall-clock-1080000ms"
reproduction-steps: |
  1. Run `/fix-bugs <project>` against a bugs.yaml containing `visual-parity` bugs with `pattern: "layout-regrouping"` on a non-trivial screen (20+ missing elements + 5+ extras + variantDrift + styleDrift).
  2. The systemic-fixer agent is dispatched with the bug-143 PARITY recipe NOT injected (recipe is bug-fixer-only).
  3. Agent works without recipe guidance; turn budget (12) + wall-clock (18 min / 1080000ms) is insufficient for the cross-file analysis + edit pass.
  4. Wall-clock fires before agent produces output → `error_stall_timeout: wall-clock-1080000ms` recorded in errorLog.
  5. Attempt 2 retries with same configuration → same stall.
  6. bug-073 convergence detector escalates to `failed` with `failureClass: "convergence-no-progress"`.
stack-trace: null
---

# bug-150-systemic-fixer-wall-clock-too-tight-for-parity-layout-regrouping: systemic-fixer hits 18-min wall-clock cap on layout-regrouping; bug-143 PARITY recipe doesn't reach it

## Bug Description

The systemic-fixer agent has an 18-minute wall-clock cap (`error_stall_timeout: wall-clock-1080000ms`) when dispatched against `visual-parity` bugs with `pattern: "layout-regrouping"`. The cap is insufficient for the typical fix surface of this pattern — empirically, layout-regrouping bugs have 20-33 missing kit-component instances + 7-14 extras + variantDrift + multiple styleDrift entries PER screen. The systemic-fixer's contract (`.claude/agents/systemic-fixer.md`) explicitly authorizes cross-file analysis with a higher turn budget (12 vs 8) than bug-fixer; the wall-clock cap is the load-bearing limit, not the turn budget.

**Empirical case:** `gotribe-event-calendar` 2026-05-22 `/fix-bugs` run. Two bugs failed with byte-identical traces:

- `bug-parity-calendar-day-layout-regrouping` (21 missing, 14 extra, 1 variantDrift, multiple styleDrift)
- `bug-parity-calendar-month-layout-regrouping` (32 missing, 14 extra, 1 variantDrift, multiple styleDrift)

Each got 2 attempts × 18 min wall-clock = 36 min × 2 bugs ≈ 72 min total wall-clock burned with no progress on either. Both escalated to `failed` via bug-073 convergence detector seeing the identical `error_stall_timeout: wall-clock-1080000ms` message twice.

**Compounding issue:** bug-143 (per-class fix recipes) ships 3 envelope recipes — PARITY, FLOW_EXEC, ORPHAN_ROUTE — injected into the **bug-fixer's** pre-loaded envelope (`orchestrator/src/bug-fix-context.ts`). Layout-regrouping bugs are routed to **systemic-fixer**, not bug-fixer — so the PARITY recipe never reaches the agent that's actually trying to fix the layout-regrouping class. The cross-file dispatcher gets no class-specific guidance, attempts cold-start reasoning, runs out of wall-clock.

**Expected behavior:**

- Systemic-fixer for `visual-parity` + `layout-regrouping` either has a higher wall-clock cap commensurate with the fix surface OR receives a class-specific recipe that scopes the work.
- Larger layout-regrouping fix surfaces are split into smaller per-component-class sub-bugs upstream in parity-verify so each dispatch has a tractable surface.
- bug-143's PARITY recipe propagates to systemic-fixer's envelope, not just bug-fixer's.

**Actual behavior:**

- Systemic-fixer hits 18-min cap before producing useful output.
- 2 identical stalls → bug-073 marks failed.
- bug-143 recipe absent.
- ~72 wall-clock min wasted per session per project.

This sits in the same class as `bug-135` ("keepalive-abort still too tight for heaviest tester workloads") — the failure shape is wall-clock-stall under a heavy workload — but for a different agent (systemic-fixer vs tester). bug-135's fix likely needs symmetric treatment here.

**Extension to perceptual-reviewer (added 2026-05-26 post-empirical evidence).** The same gotribe-event-calendar 2026-05-22 `/fix-bugs` run produced 2 additional `wall-clock-timeout` failures on the `perceptual-reviewer` agent (not systemic-fixer):

- `bug-perceptual-calendar-day-today-navigation-button-absent`
- `bug-perceptual-calendar-week-all-events-absent-calendar-ren`

The pattern is identical — vision-LLM dispatch takes longer than the default 18-min cap when the screen's perceptual surface is large (calendar week-view + calendar day-view each have multiple high-detail elements requiring per-element LLM reasoning). Phase B should parameterize wall-clock per (agent, bug-source) including the `perceptual-reviewer` row for `perceptual-divergence` bugs. Recommended cap: 25min for perceptual-reviewer on perceptual-divergence (vs default 18min). The wall-clock-mismatch class now spans 3 agents: tester (bug-135), systemic-fixer (this bug, primary), perceptual-reviewer (this bug, extension).

## Reproduction Steps

1. Project with `docs/bugs.yaml` containing `visual-parity` bugs with `pattern: "layout-regrouping"` on screens with 20+ missing kit-component instances (any gotribe-\* project after first verifier pass typically satisfies this).
2. Dispatch `pnpm --filter orchestrator start generate <project> --resume-feature-graph --bugs-yaml-mode=append --max-concurrent 3`.
3. Wait ~36 minutes per affected bug (2 attempts × 18min cap).
4. Inspect `docs/bugs.yaml` — failed bug entries have `errorLog: ["[systemic-fixer] error_stall_timeout: wall-clock-1080000ms", "[systemic-fixer] error_stall_timeout: wall-clock-1080000ms", "[bug-073-convergence-detector] ..."]`.

## Error Output

```yaml
- id: bug-parity-calendar-day-layout-regrouping
  status: failed
  failureClass: convergence-no-progress
  attempts: 2
  maxAttempts: 3
  errorLog:
    - "[systemic-fixer] error_stall_timeout: wall-clock-1080000ms"
    - "[systemic-fixer] error_stall_timeout: wall-clock-1080000ms"
    - "[bug-073-convergence-detector] last 2 errorLog entries byte-identical: [systemic-fixer] error_stall_timeout: wall-clock-1080000ms — escalating to failed without exhausting maxAttempts cap (saved 1 retry slot)"
```

## Root Cause Analysis

Three contributing gaps:

1. **Wall-clock cap mismatch.** `orchestrator/src/invoke-agent.ts` configures the systemic-fixer's wall-clock at 18min (matching bug-fixer's 8-turn × ~2-min/turn budget × headroom). Layout-regrouping requires 12 turns × longer-per-turn analysis (because cross-file scanning is per-turn) + edit pass. Empirically the agent needs ~25-30min for the largest layout-regrouping surface.

2. **bug-143 recipe routing gap.** `orchestrator/src/bug-fix-context.ts` injects per-class recipes into the **bug-fixer's** envelope only. The dispatch routing logic (in `fix-bugs-loop.ts`) routes `visual-parity` + `layout-regrouping` to `systemic-fixer` per bug-088 (clustered-systemic-divergence class). The systemic-fixer envelope never sees the PARITY recipe → no class-specific guidance.

3. **Pre-dispatch surface-splitting absent.** Parity-verify emits ONE bug per (screen, pattern) tuple — so a screen with 30+ missing elements becomes one bug with 30+ items in its detail block. A per-component-class split (e.g. "all CategoryBadge missing in calendar-day" vs "all EventBlock missing in calendar-day") would shrink each dispatch's surface to a tractable size.

## Fix Approach

**Three-phase fix, can be split per-phase:**

### Phase A — propagate PARITY recipe to systemic-fixer envelope ✅ ALREADY SHIPPED (verified 2026-05-26)

**Empirical finding (2026-05-26):** Phase A was _already implemented_ in bug-143's original ship. The recipe selection in `orchestrator/src/bug-fix-context.ts::recipeBlockForBug` is keyed by `bug.source` (line 402-411), not by the dispatched agent. `buildBugContextEnvelope` is called once per bug (in `fix-bugs-loop.ts:1888`) + the same envelope is threaded to every agent in the bug's `agentSequence` — including `systemic-fixer`. Empirical verification: `grep -l "Per-class fix recipe" projects/gotribe-event-calendar/.claude/state/<runId>/dispatches/bug-parity-calendar-day-copy-sizing-drift/systemic-fixer-attempt-*.json` returns the file path — the recipe IS in the systemic-fixer's prompt envelope.

The fact that the 3 layout-regrouping bugs still failed despite receiving the recipe means the recipe alone isn't sufficient — Phase B (wall-clock) + Phase C (surface-splitting) are the real load-bearing fixes. Phase A is closed as a no-op; no code change needed.

### Phase A (LEGACY description — kept for historical context) — propagate PARITY recipe to systemic-fixer envelope

In `orchestrator/src/bug-fix-context.ts`, the per-class recipe selection logic should fire for BOTH `bug-fixer` and `systemic-fixer` dispatches when the bug's source/pattern matches the recipe's class. Specifically: for `source: "visual-parity"` bugs (regardless of routed agent), inject the PARITY recipe block above the diagnostic.

**Validation:** systemic-fixer dispatch logs include the PARITY recipe in its pre-loaded envelope; agent's first turn references the recipe explicitly.

### Phase B — raise per-class wall-clock caps (immediate; medium-risk)

In `orchestrator/src/invoke-agent.ts`, parameterize the wall-clock cap per (agent, bug-source, bug-pattern). Default stays 18min for most classes. Specific overrides:

- `systemic-fixer` + `visual-parity` + `layout-regrouping` → **30 min** (empirical hypothesis: covers the typical 30-element surface). Cap stays at 30min — beyond that, Phase C should fire.
- `perceptual-reviewer` + `perceptual-divergence` → **25 min** (empirical: 2 vision-LLM dispatches hit 18-min cap on calendar-day + calendar-week perceptual reviews; large-surface screens need more vision-LLM reasoning time).

**Validation:** re-dispatch the 2 failed layout-regrouping bugs + the 2 perceptual wall-clock-timeout bugs in `gotribe-event-calendar` after Phase B + a manual `status: pending` reset → confirm either (a) bugs resolve within new caps, or (b) failure mode shifts from wall-clock to something more actionable (turn-budget exhaustion, no-tools-used).

### Phase C — pre-dispatch surface-splitting in parity-verify (structural; defer)

In `scripts/audit-computed-styles.mjs` (or wherever parity-verify-merges-by-screen-pattern fires), split `layout-regrouping` bugs by component-class when missing/extra counts exceed a threshold (e.g. 15). Result: instead of "bug-parity-calendar-day-layout-regrouping" with 21 missing items, get "bug-parity-calendar-day-layout-regrouping-eventblock" + "bug-parity-calendar-day-layout-regrouping-categorybadge" + "bug-parity-calendar-day-layout-regrouping-datenav" — each with a tractable per-bug fix surface.

**Validation:** post-Phase-C parity-verify output on a fresh build → each layout-regrouping bug's `missing.length + extra.length < 15`. Empirical re-test confirms systemic-fixer's 18min default cap is sufficient for each split bug.

**Phases A + B are immediate / low-risk and can ship together. Phase C is a larger refactor and benefits from waiting on empirical signal from A + B.**

## Rejected Fixes

- **Globally raise systemic-fixer wall-clock to 30min** — Rejected because: most non-layout-regrouping systemic-fixer dispatches (token-drift, identity-contract-broken, shell-strip) complete well under 18min. Globally raising would just slow down detection of stalls in those classes. Per-class parameterization is better.
- **Remove systemic-fixer entirely for layout-regrouping; route to bug-fixer with PARITY recipe** — Rejected because: layout-regrouping IS the cross-file dispatch class bug-088 documented; the systemic-fixer's per-class authorization to look across files + suspect scaffold + use higher turn budget is correct for this pattern. The gap is wall-clock + recipe injection, not the routing choice.
- **Add `--max-systemic-wall-clock=Nmin` operator flag** — Rejected because: ergonomics. Operators shouldn't have to know to set this on a per-project basis. Per-class default in the dispatch logic is the right shape.
- **Mark `convergence-no-progress` on stall as soft-failed (auto-retry next outer iteration with higher cap)** — Rejected because: hides the underlying mismatch behind a retry escalation. The fix should be to set the right cap up front. Auto-escalation hides cost.

## Validation Criteria

1. **Phase A check:** systemic-fixer dispatch transcript for a `visual-parity` + `layout-regrouping` bug contains the PARITY recipe in its pre-loaded envelope (verify via `.claude/state/<runId>/dispatches/<bug>/systemic-fixer-attempt-1.json`).
2. **Phase B check:** the 2 `gotribe-event-calendar` failed bugs (`bug-parity-calendar-day-layout-regrouping` + `bug-parity-calendar-month-layout-regrouping`), manually reset to `status: pending`, dispatched against post-Phase-A+B orchestrator, complete within 30min wall-clock each (or fail for a non-wall-clock reason).
3. **Phase C check:** post-Phase-C parity-verify output on `gotribe-event-calendar` produces layout-regrouping bugs whose detail blocks have ≤ 15 (missing+extra) total → each fits comfortably within systemic-fixer's default 18min cap.
4. **No regression:** existing systemic-fixer test fixtures continue to pass; the per-class wall-clock override doesn't fire for non-parity-layout-regrouping cases.
5. **Empirical close-out:** re-run `/fix-bugs gotribe-event-calendar` after the 2 layout-regrouping bugs are reset to pending → both resolve OR fail for a reason other than wall-clock.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `plans/active/bug-135-keepalive-abort-still-too-tight-for-heaviest-tester-workloads.md` — sibling class for tester. Same wall-clock-vs-workload mismatch shape, different agent. bug-150's Phase B should match bug-135's approach.
- `plans/active/bug-149-convergence-detector-blocked-on-false-fail.md` — sibling failure-class bug filed in the same empirical session. Different failure mode; both `failureClass: convergence-no-progress` but bug-149's convergence is on `blocked-on:` and bug-150's is on `error_stall_timeout`.
- `plans/active/bug-148-entry-verify-bypasses-round-gate.md` — sibling structural bug from the same empirical run.
- `plans/archive/bug-143-per-class-envelope-recipes-for-bug-fixer.md` — the recipe-injection feature whose routing gap Phase A closes.
- `plans/archive/bug-088-perceptual-divergence-routes-to-systemic-fixer.md` — the routing decision that places layout-regrouping bugs on systemic-fixer.
- `.claude/agents/systemic-fixer.md` — agent contract (12 turn budget; cross-file authorization).
- `orchestrator/src/invoke-agent.ts` — wall-clock cap configuration (Phase B fix site).
- `orchestrator/src/bug-fix-context.ts` — recipe injection (Phase A fix site).
- `scripts/audit-computed-styles.mjs` / `orchestrator/src/parity-verify.ts` — parity-verify merging logic (Phase C fix site).
