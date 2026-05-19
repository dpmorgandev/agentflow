---
id: feat-081-partial-failure-escalation-to-verify-and-fix-bugs
type: feature
status: draft
author-agent: null
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: feat/partial-failure-escalation-to-verify-and-fix-bugs
affected-files:
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/cli-runner.ts
  - orchestrator/src/build-to-spec-verify.ts
  - orchestrator/src/fix-bugs-loop.ts
feature-area: orchestration
priority: P0
attempt-count: 0
max-attempts: 5
---

# feat-081-partial-failure-escalation-to-verify-and-fix-bugs: Auto-cascade to /build-to-spec-verify + /fix-bugs on partial failure

## Problem Statement

The user's expectation (and the documented intent of the orchestrator's "ready to run the bug fix pipeline" promise) is that when `/start-build`'s Mode B feature-graph concludes — SUCCESS OR PARTIAL FAILURE — the orchestrator auto-cascades:

```
feature-graph done
  ↓
/build-to-spec-verify (against the merged-features state of master)
  ↓
if verify produces bugs → /fix-bugs loop fires automatically
  ↓
operator inherits a "clean" build OR a populated bugs.yaml ready for review
```

Actual behavior today (per `orchestrator/src/feature-graph.ts:2273-2290`): verify is SKIPPED when `result.failed.length > 0` with the rationale "verification on a half-merged codebase produces noise". The orchestrator just exits with "Features failed: N". No verify runs, no `/fix-bugs` loop fires, no `docs/bugs.yaml` populates.

Empirical evidence (`projects/gotribe-tribe-membership/` 2026-05-18): 3 reviewer rejections at retry-cap exhaustion + 7 cascade-failed dependents → orchestrator exit with no follow-up automation. The operator manually patched the 3 gaps, manually merged, manually re-resumed — exactly the "operator is the only recovery path" anti-pattern the factory is supposed to displace.

The "verification produces noise on half-merged codebase" concern is real but addressable. The merged-features state IS a coherent snapshot — partial verify on what DID land surfaces real downstream gaps + lets `/fix-bugs` action them.

## Approach

1. **Soften the partial-failure gate at `feature-graph.ts:2273-2290`.** Instead of `if failed.length > 0: skip verify`, run verify with a `partialFailureMode: true` context flag. The flag tells the verifier:
   - Only verify routes/screens whose owning feature is in `completed[]`
   - Skip flow-execution synthesizers that depend on un-merged features
   - Emit `partialBuildWarning: true` in `BuildToSpecVerifyOutput`

2. **Wire `/fix-bugs` auto-fire when verify produces bugs.** Already partially done — the loop CAN run from `runFeatureGraph`'s post-step; just remove the gate-on-zero-failures condition. The loop will dispatch `bug-fixer` against each entry; operator gets convergence OR a populated `failed-after-N-attempts` set ready for triage.

3. **Compose with `feat-079`** (reviewer-rejection-to-bugs-yaml-bridge): when reviewer rejections become `docs/bugs.yaml` entries via feat-079, the `/fix-bugs` loop picks them up naturally as part of this auto-cascade.

4. **Emit a clear post-run summary.** Stdout should show:

   ```
   Mode B done: 7/10 features merged.
   3 features failed at reviewer; bridged to docs/bugs.yaml (via feat-079).
   /build-to-spec-verify ran in partial mode: 12 bugs filed.
   /fix-bugs loop dispatched: 15 bugs total (3 reviewer + 12 verifier).
   Loop terminated: 13/15 fixed, 2 escalated to plans/active/.
   Operator next step: review plans/active/bug-* and re-run /fix-bugs or /start-build.
   ```

5. **Operator opt-out flag** `--no-partial-verify` to preserve the old behavior if needed.

## Rejected Alternatives

- **Hard-gate verify on `completed[].length === total`** — current behavior; produces the breakage described in Problem.
- **Require operator to run `/build-to-spec-verify` + `/fix-bugs` manually after a partial /start-build** — defeats autonomy thesis (cf. feat-079 reasoning).
- **Run a "lite" verify (just reachability, no parity)** — half-measure; the parity/perceptual/walkthrough tiers ARE valuable on the merged subset and shouldn't be sacrificed.

## Expected Outcomes

- [ ] `BuildToSpecVerifyOutput` schema extended with `partialBuildWarning: bool`
- [ ] `runFeatureGraph` post-step calls verify with `partialFailureMode: true` when failed.length > 0
- [ ] `/fix-bugs` loop auto-fires post-verify whether the feature-graph was clean or partial
- [ ] Stdout post-run summary distinguishes "feature-graph complete" from "verify complete" from "fix-bugs complete"
- [ ] `--no-partial-verify` escape hatch works
- [ ] Regression: gotribe-tribe-membership build (or equivalent fixture) with 3 reviewer rejections auto-cascades through verify + fix-bugs without operator intervention

## Validation Criteria

- Integration test: synthetic 10-feature graph with 2 reviewer rejections. Assert verify runs with `partialFailureMode: true`; assert /fix-bugs loop dispatches; assert `docs/bugs.yaml` contains both reviewer-bridge + verifier-filed entries.
- Manual: re-run gotribe-tribe-membership build with feat-081+feat-079 shipped; confirm zero operator hand-patches needed (or: the fixes happen via `/fix-bugs` loop within the same `/start-build` invocation).

## Attempt Log

<!-- Populated automatically by agents. -->
