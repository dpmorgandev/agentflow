---
id: bug-144-fix-bugs-tier-targeted-intermediate-verify
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-21
updated: 2026-05-21
parent-plan: investigate-040-verify-loop-economics-in-fix-bugs
supersedes: null
superseded-by: null
branch: fix/fix-bugs-tier-targeted-intermediate-verify
affected-files:
  - orchestrator/src/fix-bugs-loop.ts
  - orchestrator/tests/fix-bugs-loop.test.ts
feature-area: orchestrator/fix-bugs-loop
priority: P1
attempt-count: 1
max-attempts: 5
error-message: "fix-bugs loop runs FULL verify (Tiers 3+4+5) every iteration regardless of which bug-classes are pending — wastes $5-10 per intermediate verify on Tier 4 (perceptual) + Tier 5 (walkthrough) when no bug in those tiers needs re-checking"
reproduction-steps: "Run /fix-bugs on any project. Inspect the verify dispatches in rate-limit-events.ndjson between iterations: every iteration triggers a full perceptual-reviewer block (1 dispatch per screen) + walkthrough-reviewer block (1 dispatch per flow), even when the pending bugs in that iteration are all reachability-orphan (no parity/perceptual/flow tier touched)."
stack-trace: null
---

# bug-144-fix-bugs-tier-targeted-intermediate-verify: skip expensive verify tiers between iterations when no pending bug needs them

## Bug Description

investigate-040 confirmed fix-bugs-loop runs the FULL verify pipeline (Tiers 3+4+5) between every iteration via `runBuildToSpecVerify(verifyArgs)` at `fix-bugs-loop.ts:2999`. The pre-bug-144 code only gated tiers via `enabledTiers` from `ctx.roundConfig` (a round-wide setting, unused on the common single-round `/fix-bugs` path). Every iteration: ~$5-7 of LLM dispatches (perceptual × N screens + walkthrough × N flows). Across 5 iterations: ~$25-50 of verify cost on a single fix-bugs run.

For iterations whose pending bugs are all `reachability-orphan` (no Tier 4 or Tier 5 findings could have changed), running perceptual + walkthrough is pure waste.

## Fix Approach

**Two coordinated changes** in `orchestrator/src/fix-bugs-loop.ts`:

### 1. Per-source tier-toggling at intermediate verify (line 2975)

Pre-flight the iteration's pending bug source set:

```ts
const sources = new Set(pendingThisIter.map((b) => b.source));
const intermediateRunPerceptual =
  sources.has("visual-parity") || sources.has("perceptual-divergence");
const intermediateRunWalkthrough =
  sources.has("walkthrough-divergence") ||
  sources.has("flow-execution-failure");
```

Pass `runPerceptual: false` / `runWalkthrough: false` to opt out of those tiers in the intermediate verify when no source in the iteration could have produced findings there. Existing `runPerceptual` / `runWalkthrough` opts on `BuildToSpecVerifyContext` already support this — bug-144 just wires the conditional.

Log the skipped tiers to stderr so operators can confirm the optimization fired.

### 2. End-of-loop safety-net full verify (after iteration loop)

When `status === "clean"` after the iteration loop exits, dispatch ONE additional `runBuildToSpecVerify` call with NO tier opt-outs. This is the safety net for cross-tier regressions the intermediate verifies' toggling may have missed (e.g. a parity fix on screen A that silently broke perceptual on screen B).

If the safety-net catches new bugs, append them to bugs.yaml (via existing `autoFileBugPlans`) + flip status from "clean" to "iteration-cap-hit" so the operator sees the regression. Next `/fix-bugs` run picks them up.

Best-effort: safety-net failure (throw, timeout) doesn't block close-out; the intermediate-verify path already declared clean.

## Validation Criteria

- Unit test: orphan-only iteration → intermediate verify called with `runPerceptual:false` + `runWalkthrough:false`.
- Unit test: visual-parity bug pending → intermediate verify called with `runPerceptual` undefined (default true).
- Unit test: flow-execution-failure bug pending → intermediate verify called with `runWalkthrough` undefined (default true).
- Unit test: status="clean" → safety-net verify fires with NO opt-outs.
- Pre-existing "invokes runBuildToSpecVerify after each iteration with iteration+1" test updated to expect 2 calls (intermediate + safety-net) instead of 1.
- 1145/1145 orchestrator tests pass (was 1136 baseline + 4 new bug-144 + 1 updated).

## Expected Impact

Per investigate-040 estimate:

- Pre-fix: ~$15-30 verify cost per run (5 iterations × $3-6 each, full tiers)
- Post-fix: ~$7-15 per run (intermediate verifies opt out untouched tiers; safety-net runs ONCE at end)
- Net saving: **~$8-15 + ~12 min wall-clock per typical fix-bugs run**

Compound with bug-142 (orphan guard exemption) + bug-143 (per-class envelope recipes): **5-10× cheaper fix-bugs loop overall** when all three ship together.

## Cross-references

- `plans/active/investigate-040-verify-loop-economics-in-fix-bugs.md` — parent investigation
- `plans/archive/bug-142-affectsfiles-guard-too-strict-for-orphan-route-class.md` — sibling fix (reduces retries)
- `plans/active/bug-143-per-class-envelope-recipes-for-bug-fixer.md` — sibling fix (improves attempt-1 success)
- `orchestrator/src/fix-bugs-loop.ts:2975` — intermediate-verify dispatch site
- `orchestrator/src/build-to-spec-verify.ts:117-165` — pre-existing `runParity` / `runPerceptual` / `runWalkthrough` opt-out schema
- `orchestrator/src/fix-bugs-loop.ts:3107+` — end-of-loop safety-net site

## Attempt Log

### Attempt 1 — 2026-05-21 — shipped

Per-source tier-toggling + end-of-loop safety-net + 4 regression tests + 1 pre-existing test updated. 1145/1145 orchestrator tests pass. Ready to merge + verify on gotribe-auth-signup resume.
