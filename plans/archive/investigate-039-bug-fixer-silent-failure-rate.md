---
id: investigate-039-bug-fixer-silent-failure-rate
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
feature-area: orchestrator/bug-fixer
priority: P1
attempt-count: 0
max-attempts: 5
time-box-minutes: 120
hypothesis: "bug-fixer's attempt-1 dispatches silently fail (commit nothing → bug-082, OR commit wrong file → bug-093) at ~50% empirical rate. The pre-loaded context envelope (built by orchestrator/src/bug-fix-context.ts per feat-063) is missing 1+ signals the agent needs to land a correct fix on first attempt: probably (a) explicit ROUTE-to-COMPONENT-PATH map for orphan-route bugs, (b) explicit FILE-TO-MODIFY hint distinct from FILE-CONTAINING-THE-BUG, (c) sample-fix recipes for the most common bug classes. With richer context, attempt-1 success rate could plausibly rise from ~50% to 80%+, halving the fix-bugs loop's wall-clock + cost."
---

# investigate-039-bug-fixer-silent-failure-rate

## Question

bug-fixer's attempt-1 dispatch silently-fails (returns `taskOutcomes: completed` but either commits nothing or commits the wrong file) at a ~50% empirical rate. **What context is missing from the pre-loaded dispatch envelope, and what additions would raise the attempt-1 success rate from ~50% to ≥80%?**

## Hypothesis

(See frontmatter `hypothesis` for the one-liner.)

The bug-082 guard catches "agent said success but HEAD didn't move". The bug-093 guard catches "agent committed but to a non-affectsFiles path". Both fire when the agent's understanding of the fix shape diverges from the bug-class semantics. Hypothesis: the pre-loaded context envelope tells the agent WHAT'S BROKEN but doesn't sufficiently tell them WHERE the fix LIVES.

For example, on `reachability-orphan` bugs:

- Current envelope: "Route X is orphan; affectsFiles = [the orphan component]"
- Missing: "To fix this, ADD a `<Link href={X}>` from a nav surface like apps/web/app/layout.tsx OR from a logically-adjacent page"

For `parity-shell-stripping` bugs:

- Current envelope: probably names the screen + the divergence
- Missing: "the divergence is in {kit-primitive vs raw HTML choice}; sample fix: import from @repo/ui-kit instead of <div>"

For `flow-walks-interaction` bugs:

- Current envelope: names the flow + walk + interaction step
- Missing: "the interaction targets selector X; current handler is at file:line Y; sample-fix: wire onClick → handleY"

## Empirical motivator

**Project**: `projects/gotribe-auth-signup/` run `2a03d5f5-538f-47d0-9ed6-fcdd744df856`

**Sample (bug-orphan-route-reset-password)** — 3 attempts, all reported `completed` by bug-fixer:

```
13:34 attempt-1 ($0.47) → bug-082: HEAD didn't advance, agent did nothing
14:02 attempt-2 ($0.45) → bug-093: committed to forgot-password/page.tsx, not reset-password/page.tsx
14:09 attempt-3 ($0.32) → finally landed valid commit
```

Total: $1.24 spend on the bug-fixer + 2 verify cycles × ~$10 each = ~$21 for 1 bug that could plausibly cost $0.47 if attempt-1 had succeeded.

Similar patterns visible in other dispatches (need to enumerate; this investigation does that).

## Investigation Steps

(Time box: 120 min)

### Part A — Empirical census across dispatches

1. **Walk `projects/gotribe-auth-signup/.claude/state/2a03d5f5-.../dispatches/bug-*/`** and tabulate:
   - Per bug: number of bug-fixer attempts to reach first VALID commit
   - Per bug: which guard rejected each failed attempt (bug-082 vs bug-093 vs other)
   - Per attempt: cost
2. **Group by bug source class** (`reachability-orphan`, `parity-shell-stripping`, `parity-layout-regrouping`, `perceptual-*`, `walkthrough-*`, `runtime-tooling-*`, `flow-execution-*`) to see which classes have the worst attempt-1 success rate.
3. **Identify the top-3 worst classes** by `total bug-fixer cost / number of bugs resolved`. Those are the ROI targets.

### Part B — Per-class root cause + envelope-fix sketch

For each of the top-3 worst classes:

1. **Read 2-3 of the bug-fixer dispatch transcripts** (input prompt + retryContext) at attempt-1 — what context did the agent see?
2. **Compare against the eventual successful commit** — what knowledge did attempt-3 use that attempt-1 didn't have?
3. **Sketch the envelope addition**: a single block of text that, if added to attempt-1's preLoadedContext, would have steered the agent toward the correct fix.

Example (for reachability-orphan):

```
ORPHAN-ROUTE FIX RECIPE
This bug is reachability-orphan. The orphan component at <componentPath> is
not referenced by any nav surface. By definition, the fix REQUIRES editing
a file OTHER than the orphan component itself. Common fix locations:
  1. apps/web/app/layout.tsx (global nav)
  2. The logically-adjacent page (e.g. forgot-password → reset-password)
  3. A footer / header component
Add a `<Link href="<route>">` or equivalent navigation entry. Do NOT edit
the orphan component itself unless its props need updating to receive
context from the new caller.
```

### Part C — Recommend the envelope plumbing

1. Identify where `bug-fix-context.ts::buildBugContextEnvelope` builds the envelope (per feat-063 docs).
2. Sketch the class-aware extension: per-class recipe blocks added to the envelope based on `bug.source`.
3. Estimate impact: if top-3 worst classes get recipes, attempt-1 success rate moves from ~50% to (say) ~75% → halves fix-bugs loop cost.

### Part D — Cross-cut

1. **Relationship to bug-142**: bug-142 fixes the bug-093 guard to be class-aware (post-fix). This investigation looks at the OTHER side — preventing the wrong-fix in the first place via better context. The two are complementary.
2. **Relationship to investigate-040**: that investigation looks at verify-loop costs (orthogonal — fewer retries here = fewer verify cycles there).
3. **Decide**: ship a single follow-up bug (bug-NNN-bug-fixer-class-aware-envelope-recipes), OR split per top class. Likely one bug with N recipe blocks is the right shape.

## Findings

<!-- Populated by the executing agent. -->

## Recommendation

<!-- Populated once findings are complete. Likely shape: -->
<!-- 1. File `bug-NNN-bug-fixer-class-aware-envelope-recipes` adding N per-class recipe blocks. -->
<!-- 2. Bake the recipes into bug-fix-context.ts as data tables, not magic strings. -->
<!-- 3. Re-run gotribe-auth-signup fix-bugs loop as empirical validation. -->

## Attempt Log

<!-- Populated as work proceeds. -->

## Cross-references

- `plans/active/bug-142-affectsfiles-guard-too-strict-for-orphan-route-class.md` — complementary fix (post-fix guard relaxation)
- `plans/active/investigate-040-verify-loop-economics-in-fix-bugs.md` — orthogonal cost driver
- `orchestrator/src/bug-fix-context.ts` — where the envelope is built (feat-063)
- `plans/archive/bug-082-unverified-completion-head-didnt-advance.md` — the silent-failure guard
- `plans/archive/bug-093-*.md` — the wrong-file guard
- `projects/gotribe-auth-signup/docs/bugs.yaml` — empirical corpus
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-.../dispatches/bug-*/` — per-attempt transcripts (bug-132 made these available)
