---
id: investigate-040-verify-loop-economics-in-fix-bugs
type: investigation
status: completed
author-agent: claude-opus-4-7
created: 2026-05-21
updated: 2026-05-21
parent-plan: null
supersedes: null
superseded-by: null
branch: null
affected-files: []
feature-area: orchestrator/fix-bugs-loop/verify
priority: P1
attempt-count: 0
max-attempts: 5
time-box-minutes: 90
hypothesis: "The fix-bugs loop re-runs the FULL verify pipeline (parity + perceptual + walkthrough Tiers 3+4+5) between EVERY bug-fixer retry within the same bug, not just at end-of-loop. Each full re-verify costs ~25min + ~$5-10. For a bug needing 3 bug-fixer attempts, that's 2 intermediate re-verifies × $5-10 = $10-20 of verify cost on a single bug. Across 27 bugs in gotribe-auth-signup, total verify cost is plausibly $200-400 (vs $40-100 if intermediate retries skipped Tier 4+5). Recommendation: intermediate re-verifies should ONLY re-run the tier that produced the bug (e.g. parity-only for parity-* bugs); full verify runs only at end-of-loop OR when a tier's findings have all-cleared and we want to confirm no new findings."
---

# investigate-040-verify-loop-economics-in-fix-bugs

## Question

Between bug-fixer retries within the same bug, does the orchestrator's verify-loop re-run the FULL verify pipeline (all Tiers 3-5) or just the tier that produced the bug? **If full, can we make it tier-targeted to dramatically reduce per-bug cost?**

## Hypothesis

(See frontmatter `hypothesis` for the one-liner.)

Full re-verify between every retry is wasteful when:

1. The bug-fixer is fixing a parity-tier bug → only parity needs to re-run; perceptual and walkthrough findings on OTHER screens/flows haven't changed.
2. The bug-fixer is fixing a perceptual bug on one screen → only that screen's perceptual review needs to re-run; parity + other screens + walkthrough are unaffected.
3. The bug-fixer is fixing a walkthrough-interaction bug → only that flow's walkthrough needs to re-run.

The dispatched bug-fixer typically touches 1-3 files. The blast radius of those changes is bounded; the full verify pipeline assumes worst-case (everything-could-be-broken) which is the right call at end-of-loop but expensive between intermediate retries.

## Empirical motivator

**Project**: `projects/gotribe-auth-signup/` run `2a03d5f5-538f-47d0-9ed6-fcdd744df856`

**Sample (bug-orphan-route-reset-password)** — 3 bug-fixer attempts, 2 intermediate re-verifies:

```
13:34 — attempt-1 dispatch (3min, $0.47)
13:37 — intermediate verify (25min, ~$5-10)
14:02 — attempt-2 dispatch (3min, $0.45)
14:05 — intermediate verify (~4min, lighter — maybe partial verify?)
14:09 — attempt-3 dispatch (3min, $0.32)
14:11 — eventual cleared
```

The 25-min intermediate verify is the dominant cost of this bug. At a guess: 8 perceptual-reviewer dispatches (one per screen) + 7 walkthrough-reviewer dispatches (one per flow) + parity-verify (cheap, no LLM) = ~15 LLM dispatches at ~$0.30-0.50 each = ~$5-10 per intermediate verify.

Cross 27 bugs × ~2 intermediate verifies each = 54 intermediate verifies × $5-10 = $270-540 of verify cost.

## Investigation Steps

(Time box: 90 min)

### Part A — Confirm the hypothesis empirically

1. **Read `orchestrator/src/fix-bugs-loop.ts`** end-to-end. Identify where intermediate verify is dispatched between bug-fixer retries. Quote the relevant code.
2. **Confirm**: is the intermediate verify FULL (all tiers) or TIER-TARGETED (only the tier that produced the bug)?
3. **Measure**: across the 20+ bug dispatch transcripts from gotribe-auth-signup, what's the average intermediate-verify cost per bug? Aggregate.

### Part B — Sketch the fix

If hypothesis confirmed:

1. **Per-bug tier-tag** — every bug in bugs.yaml has a `source` field (e.g. `reachability-orphan`, `parity-shell-stripping`, `perceptual-divergence`, `walkthrough-interaction`). Map each source to the producing tier:
   ```
   reachability-orphan      → reachability (Tier 2; very cheap)
   parity-*                 → parity (Tier 3; deterministic, cheap)
   perceptual-*             → perceptual (Tier 4; LLM, expensive)
   walkthrough-*            → walkthrough (Tier 5; LLM, expensive)
   runtime-tooling-*        → pre-flight (cheap)
   flow-execution-failure   → flow synthesizer (cheap)
   ```
2. **Intermediate verify only re-runs the producing tier** for the bug currently being fixed. End-of-loop runs the full verify (catches regressions introduced by fixes).
3. **Per-screen / per-flow targeting**: perceptual + walkthrough can be further targeted to only the specific screen/flow named in the bug, dropping the cost from "all 8 screens" to "1 screen".

### Part C — Estimate impact

1. Pre-fix: 27 bugs × 2 intermediate verifies × $5-10 = $270-540
2. Post-fix (tier+screen targeted): 27 bugs × 2 intermediate verifies × $0.50-1 (one screen's perceptual) = $27-54
3. **Net saving: ~$240-490 per typical fix-bugs run.** Plus wall-clock: maybe 20-30 min saved per bug × 27 bugs = 9-13 HOURS saved.
4. Risk: fewer intermediate verifies = fewer chances to catch a fix-induced regression on a DIFFERENT screen/flow. End-of-loop full verify is the safety net.

### Part D — Decide bundling

1. **Ship as one bug** (`bug-NNN-fix-bugs-tier-targeted-intermediate-verify`) OR split per tier?
2. Likely one bug with a class-source-to-tier map is the cleanest shape.

### Part E — Cross-cut

1. **Relationship to investigate-039 + bug-142**: those reduce the NUMBER of intermediate verifies (fewer retries needed). This investigation reduces the COST PER intermediate verify. The two compound multiplicatively — fix both → fix-bugs loop is 5-10× cheaper.

## Findings

<!-- Populated by the executing agent. -->

## Recommendation

<!-- Populated once findings are complete. Likely shape: -->
<!-- File `bug-NNN-fix-bugs-tier-targeted-intermediate-verify` with the per-source-to-tier map + perceptual/walkthrough per-screen targeting. -->

## Attempt Log

<!-- Populated as work proceeds. -->

## Cross-references

- `plans/active/bug-142-affectsfiles-guard-too-strict-for-orphan-route-class.md` — reduces retries (orphan class)
- `plans/active/investigate-039-bug-fixer-silent-failure-rate.md` — reduces retries (all classes via better context)
- `orchestrator/src/fix-bugs-loop.ts` — the loop the fix lands in
- `orchestrator/src/build-to-spec-verify.ts` — the verify-stage primitive that intermediate verifies invoke
- `projects/gotribe-auth-signup/docs/bugs.yaml` — empirical corpus
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-.../dispatches/bug-*/` — per-attempt transcripts
- `plans/archive/bug-132-orchestrator-dispatch-transcripts.md` — the transcripts that made this investigation tractable
