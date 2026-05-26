---
id: bug-148-entry-verify-bypasses-round-gate
type: bug
status: draft
author-agent: human
created: 2026-05-22
updated: 2026-05-22
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/entry-verify-bypasses-round-gate
affected-files:
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/build-to-spec-verify.ts
feature-area: verifier
priority: P1
attempt-count: 0
max-attempts: 5
error-message: null
reproduction-steps: |
  1. On a project with all features merged + `docs/bugs.yaml` populated with only Round 1+2 bugs (e.g. via `run-verifier.ts --round=1`).
  2. Dispatch `pnpm --filter orchestrator start generate <project> --resume-feature-graph --bugs-yaml-mode=append --max-concurrent 3`.
  3. Observe `feature-graph.ts` runs through wave loop (no work; pre-merged) + reviewer-bridge, then fires `runBuildToSpecVerify` at line 2660-2668 with NO `enabledTiers` field.
  4. The verifier runs ALL 6 tiers (perceptual + walkthrough dispatch the LLM agents, pay $1-3) BEFORE `runRoundsOrchestrator` is invoked at line 2770.
  5. By the time rounds-orchestration takes over, `docs/bugs.yaml` is amplified with Tier 4 + 5 findings that should have been deferred to their proper rounds.
stack-trace: null
---

# bug-148-entry-verify-bypasses-round-gate: feat-022 entry verify ignores feat-073 enabledTiers

## Bug Description

`orchestrator/src/feature-graph.ts:2656-2671` — the post-merge build-to-spec verification stage (feat-022) fires unconditionally when `completed.size > 0` AND `!ctx.skipBuildToSpecVerify`. The call to `runBuildToSpecVerify(verifyArgs)` at line 2660-2668 passes:

- `iteration: 1` (hardcoded)
- `invokeAgent: ctx.invokeAgent` (enables Tier 4 + Tier 5 LLM dispatch)
- **NO `enabledTiers` field** → per `build-to-spec-verify.ts:1031-1098`, undefined `enabledTiers` is the back-compat path that fires all 6 tiers

This verify executes BEFORE `runRoundsOrchestrator` is invoked at line 2770. By the time the rounds-orchestration's round-derivation logic reads `bugs.yaml`, the file has already been amplified with Tier 4 + Tier 5 findings that should have been deferred to Rounds 3 and 4 respectively per feat-073's `enabledTiers` table.

**Three concrete issues in one call site:**

1. **Entry-verify bypasses Round 1 gate** — when bugs.yaml's lowest pending round is Round 1 (only structural tooling + reachability bugs), the entry verify should fire only Tiers 0+1+2. Instead it fires all 6. Effect: $1-3 of LLM cost on perceptual + walkthrough dispatches that would otherwise have waited for Round 3+4.
2. **`iteration: 1` is hardcoded** — every bug filed by the entry verify carries `iteration: 1`, even if the project's bugs.yaml is at iteration 4 because of a prior `/fix-bugs` run + new findings. Telemetry-distorting; bugs filed across runs lose their iteration provenance.
3. **Tier 3 parity-verify gate is independent of `enabledTiers`** (related class) — `build-to-spec-verify.ts:891` gates parity on `ctx.runParity !== false`, never consulting `enabledTiers.has(3)`. Even if Issue #1 is fixed by passing the right `enabledTiers`, parity will still fire on Round 1 verifies. Empirical: this was observed on `run-verifier.ts --round=1` standalone before the loop dispatch.

**Why it slipped past:** feat-022 (build-to-spec-verification, 2026-04-27) shipped before feat-073 (rounds-orchestration, 2026-05-08 onwards). When feat-073 wired `enabledTiers` plumbing through `runFixBugsLoop` + `runBuildToSpecVerify` + `runPerceptualReview` + `runWalkthroughReview`, the feat-022 call site in `feature-graph.ts` was not in the update surface. The bug-144 intermediate-verify tier-toggle ALSO assumes the round gate is already applied upstream — its skip messages we see in logs are correct but they're downstream of the bypass.

**Empirical case:** gotribe-event-calendar 2026-05-22. After wiping bugs.yaml to 21 entries (1 orphan + 5 flow + 15 parity, none Tier 4+5), dispatched `/fix-bugs gotribe-event-calendar --max-concurrent 3`. bugs.yaml grew to 66 entries within minutes (added 38 perceptual-divergence + 6 walkthrough-divergence + 1 dev-server-compile, all `iteration: 1`). Rounds-orchestrator then correctly derived Round 1 from the still-pending Round 1 bugs and started dispatching — but the upfront $1.30+ for Tiers 4+5 was already spent. The loop progressed normally afterward, so this bug is COST-leaking, not LOGIC-breaking.

## Reproduction Steps

1. Project with all features merged + `docs/bugs.yaml` deliberately populated with Round 1+2 bugs only (e.g. `pnpm --filter orchestrator exec tsx scripts/run-verifier.ts <projectAbs> --round=1`).
2. `pnpm --filter orchestrator start generate <project> --resume-feature-graph --bugs-yaml-mode=append --max-concurrent 3`.
3. Observe within ~5 min: bugs.yaml grew with Tier 4 + Tier 5 entries despite the explicit `--round=1` upstream + Round 1 rounds-orchestrator selection downstream.
4. Equivalent direct repro (faster): run `runBuildToSpecVerify` without `enabledTiers` against a build that has mockups + perceptual rubric; observe perceptual + walkthrough dispatches fire.

## Error Output

No runtime error. The cost-leak manifests as:

- `iteration: 1` stamped on every entry-verify-filed bug
- `bugs.yaml` includes `perceptual-divergence` / `walkthrough-divergence` entries before any iteration's Round 3 was supposed to begin
- Orchestrator cost telemetry shows $1-3 spent on Tier 4+5 dispatches at orchestrator start, before any `rounds-orchestrator` log line appears

## Root Cause Analysis

**Primary:** `orchestrator/src/feature-graph.ts:2660-2668` constructs `verifyArgs` without `enabledTiers`:

```ts
const verifyArgs = {
  projectDir: ctx.projectDir,
  factoryRoot: ctx.factoryRoot,
  autoFileBugPlans: true,
  pipelineRunId: ctx.pipelineRunId,
  iteration: 1,
  invokeAgent: ctx.invokeAgent,
  // NO enabledTiers — falls through to undefined → all 6 tiers fire
};
const verify = await runBuildToSpecVerify(verifyArgs);
```

`build-to-spec-verify.ts:1031-1098`: when `enabledTiers === undefined`, the perceptual + walkthrough conditional path uses `true` (run) instead of `false` (skip). Documented as "back-compat for non-rounds callers" but the entry verify in `feature-graph.ts` IS a rounds-orchestration caller via the downstream `runRoundsOrchestrator` at line 2770 — the design intent contradicts the implementation.

**Secondary:** `iteration: 1` hardcoded at line 2664. Telemetry distortion; cosmetic but obscures provenance.

**Tertiary (related class):** `build-to-spec-verify.ts:891-918` — Tier 3 (parity) gate is `ctx.runParity !== false`, not `enabledTiers.has(3)`. Independent of this bug but same conceptual gap. The parity tier ignores `enabledTiers` whether called from feature-graph entry, from runFixBugsLoop intermediate verify, or from `run-verifier.ts --round=1` standalone.

## Fix Approach

**Three changes, single PR:**

1. **Pass `enabledTiers` to the entry verify** at `feature-graph.ts:2660-2668`:
   - Read the current `bugs.yaml` BEFORE the entry verify fires.
   - Derive the current round via `deriveRoundState(bugs)` from `rounds-orchestrator.ts` (or import the helper).
   - Pass `enabledTiers: ROUND_CONFIGS[round].enabledTiers` into `verifyArgs`.
   - When bugs.yaml is empty/missing, derive Round 5 → all tiers (matches the original behavior in that case).

2. **De-hardcode `iteration`** at line 2664:
   - Read `bugs.yaml`'s top-level `iteration` counter (or derive max iteration across entries) and pass that value.
   - When the file is missing, default to 1.

3. **Wire `enabledTiers` through to parity-verify** at `build-to-spec-verify.ts:891`:
   - Update the parity gate from `if (ctx.runParity !== false)` to `if (ctx.runParity !== false && (ctx.enabledTiers === undefined || ctx.enabledTiers.has(3)))`.
   - Matches the pattern already used at lines 1035 + 1091 for Tiers 4 + 5.
   - Same warning shape: `"parity-verify skipped: Tier 3 not in enabledTiers (round-state gate; feat-073)"` (mirror the Tier 4 + 5 messages).

**No test churn expected:**

- Existing tests of `feature-graph.ts` that don't populate bugs.yaml will get Round 5 derivation → all tiers fire → same observable behavior.
- Tests of `runBuildToSpecVerify` with `enabledTiers === undefined` continue to fire all tiers per the back-compat path.
- New tests cover (a) entry-verify-honors-round-gate, (b) iteration-counter-propagation, (c) parity-respects-enabledTiers.

## Rejected Fixes

- **Move the entry verify INSIDE `runRoundsOrchestrator`** — Rejected because: the entry verify also serves as `feature-graph`'s "did the build actually produce something verifiable" gate before rounds-orchestration enters; refactoring it inside rounds-orchestrator would couple two stages that shipped separately. Smaller surface-area fix is to pass the gate parameter at the call boundary.
- **Default `iteration: 0` instead of 1** — Rejected because: `iteration: 1` is meaningful when this IS the first iteration of a fresh run. The fix is to make it dynamic, not change the default.
- **Make `runBuildToSpecVerify` hard-error when `enabledTiers === undefined`** — Rejected because: breaks the documented back-compat path for non-rounds callers (e.g. tests, future direct invocations). The gap is at the call site, not the receiver.
- **Add Tier 3 to round 1's enabledTiers** — Rejected because: changes the feat-073 contract globally. The fix is to make parity respect the gate, not change the gate's contents.

## Validation Criteria

1. **Entry-verify honors round gate** — On a project where bugs.yaml has only Round 1 pending bugs, the entry verify fires only Tiers 0+1+2 (with the tertiary fix, also skips Tier 3). Verified via: dispatch `/fix-bugs <project>`, observe `bugs.yaml` post-entry-verify has no NEW perceptual-divergence / walkthrough-divergence / visual-parity entries. The 38+6+15 amplification observed in the empirical case is gone.
2. **Iteration counter propagates** — Bug entries filed by the entry verify on a re-run carry `iteration: N` matching the project's current iteration counter, not hardcoded `1`. Verified by inspecting bugs.yaml after a second `/fix-bugs` run.
3. **Parity honors enabledTiers** — Standalone `run-verifier.ts --round=1` produces zero `visual-parity` entries in bugs.yaml (currently produces 15 on gotribe-event-calendar). The "parity-verify skipped" warning fires in `result.warnings[]` matching the Tier 4 + 5 message shape.
4. **Existing tests pass** — All existing tests of `feature-graph.ts`, `rounds-orchestrator.ts`, `fix-bugs-loop.ts`, `build-to-spec-verify.ts` still pass with no test-content changes (the fix is additive at the entry call site + a single gate addition).
5. **New regression tests** — Add three: (a) entry-verify-with-round-1-bugs-yaml fires only Tiers 0+1+2; (b) entry-verify-with-empty-bugs-yaml falls through to all-tiers per back-compat; (c) parity-verify-skipped-when-tier-3-excluded.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `plans/active/feat-073-rounds-orchestration.md` — parent feature whose `enabledTiers` plumbing this gap bypasses.
- `plans/archive/feat-022-build-to-spec-verification.md` — original entry-verify; predates feat-073.
- `plans/archive/bug-144-fix-bugs-tier-targeted-intermediate-verify.md` — sibling bug. Downstream intermediate-verify tier-toggle works correctly; this entry-verify bypass is upstream of it.
- `plans/active/bug-145-verify-skill-skips-llm-tiers.md` — the doc-rewrite bug that added the `--round` / `--enabled-tiers` flags to `run-verifier.ts`. This bug-148 closes the gap so the flags actually work end-to-end (operator side AND loop side).
- `plans/active/bug-146-playwright-global-setup-esm-dirname.md` + `bug-147-seed-db-helper-url-and-empty-payload.md` — cascade-root bugs found earlier in the same session. bug-148 is structural (orchestrator), they are template (scaffolds).
- `orchestrator/src/feature-graph.ts:2656-2671` — primary fix site.
- `orchestrator/src/build-to-spec-verify.ts:891-918` — tertiary fix site (parity gate).
- `orchestrator/src/rounds-orchestrator.ts:101-131` — `deriveRoundState` helper to import.
- `packages/orchestrator-contracts/src/round-state.ts:101-122` — `ROUND_CONFIGS` table.
