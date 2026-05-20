---
id: investigate-037-reviewer-retry-divergence-empirical-corpus
type: investigation
status: completed
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: investigate-030-builder-retry-feedback-gap
supersedes: null
superseded-by: null
branch: null
affected-files: []
feature-area: orchestrator/reviewer-retry-ladder
priority: P1
attempt-count: 0
max-attempts: 5
time-box-minutes: 120
hypothesis: "The reviewer-retry-divergence class observed in gotribe-tribe-directory feat-tribe-api 2026-05-15 (parent investigate-030) has reproduced in gotribe-auth-signup feat-password-reset + feat-auth-signup on 2026-05-20. Both features had reviewer-attempt-3 cleanly identifying 3 real bugs WITH retryTargets[] populated (e.g. 'retry: web-frontend-builder(signup-screen,verify-email-consume-screen), backend-builder(signup-endpoint)') — but the builder retries either did not apply the fixes OR did not run at all. Cap was exhausted on the REVIEWER counter (signup-review: 2 = 3 attempts) instead of routing through the BUILDER cap, suggesting bug-121-style routing is broken for reviewer-flagged bugs (bug-121 only handles tester-flagged genuineProductBugs, not reviewer-flagged retryTargets). The fix is likely a sibling bug-121-style routing for ReviewerOutput.retryTargets[]."
---

# investigate-037-reviewer-retry-divergence-empirical-corpus

## Question

When the reviewer rejects a feature with `overallVerdict: needs-revision` AND a populated `retryTargets[]` naming specific builders + tasks, does the orchestrator's retry loop actually route those bugs back to the builders, OR does it silently re-dispatch the REVIEWER until cap is hit?

investigate-030 hypothesized routing-drop for SSRF guard fix recipe. This investigation now has 2 fresh empirical data points from gotribe-auth-signup 2026-05-20 to confirm / refine.

## Hypothesis

(See frontmatter `hypothesis` for the one-liner.)

bug-121 ships routing for `tester` → `genuineProductBugs[]` → originating builder. The parallel path for `reviewer` → `retryTargets[]` → named builders **does not exist or is broken**. Symptom: the reviewer's retry-counter exhausts (e.g. `feat-X/X-review: 2`) without ever incrementing the builder's task-retry counter for the same dispatch — confirming the reviewer ran 3× while the builder ran 0× in response to the reviewer's findings.

If confirmed, the fix is structurally identical to bug-121: extend `feature-graph.ts`'s reviewer-output handling to parse `retryTargets[]`, group by builder, and route each group back through the per-task retry ladder.

## Empirical motivator (fresh corpus)

**Project**: `projects/gotribe-auth-signup/` run `2a03d5f5-538f-47d0-9ed6-fcdd744df856`

### Case 1 — feat-password-reset

`dispatches/feat-password-reset/reviewer-attempt-3.json::output.errors`:

```
needs-revision: 3 unresolved fails.
  (1) Arch+Security: no rate-limit plugin on /auth/forgot-password or
      /auth/reset-password; architecture.yaml mandates 3/min per IP →
      backend-builder.
  (2) Maintainability: TS2352 in apps/web/app/reset-password/page.test.tsx:33 —
      bare cast {push:mockPush} as ReturnType<typeof useRouter> must be
      'as unknown as' intermediary → tester.
  (3) Brief-delivery: apps/api/src/routes/auth.password-reset.ts:23 still
      z.string().min(8); brief A193 requires ≥10 chars → backend-builder.
```

Counter `feat-password-reset/password-reset-review: 2` (= 3 attempts). Builder counters for `forgot-password-screen`, `reset-password-screen`, `password-reset-edge-tests` show only 1 retry each — that's the original web-frontend-builder retry from before the reviewer ran, NOT a builder re-dispatch in response to reviewer findings.

### Case 2 — feat-auth-signup

`dispatches/feat-auth-signup/reviewer-attempt-3.json::output.errors`:

```
needs-revision: [A7] signup/page:56-60 calls setSession(undef,undef) —
backend returns {message} not AuthTokenResponse; consume/page:32 ignores
returned {accessToken,user} (verifyEmail typed void); [A2.5] /auth/signup
missing IP rate-limit (arch spec 5/min).
retry: web-frontend-builder(signup-screen, verify-email-consume-screen),
       backend-builder(signup-endpoint)
```

Notice the explicit `retry: <agent>(<task>...)` line — this is exactly the shape bug-121-style routing would consume. Counter `feat-auth-signup/signup-review: 2` exhausted; builder counters for the named tasks show only 1 retry each.

Both cases have:

- Reviewer correctly identifies real bugs in production code
- Reviewer populates explicit retry targets (agent + task names)
- Reviewer's retry counter exhausts BEFORE the builder gets a chance to fix
- Feature lands in `failed[]`
- Downstream features cascade-abort

This is the same shape investigate-030 saw on gotribe-tribe-directory, now with 2 more independent reproductions.

## Investigation Steps

(Time box: 120 min — bundles confirmation + fix-shape recommendation.)

### Part A — Confirm bug-121 doesn't handle reviewer output

1. Read `orchestrator/src/feature-graph.ts` reviewer-output handling. Confirm bug-121 routing only fires for `agent === "tester"` and `genuineProductBugs[]`. There should be NO sibling check for `agent === "reviewer"` and `retryTargets[]`.
2. Grep `feature-graph.ts` for `reviewerOutput` + `retryTargets` to confirm what (if anything) consumes them.
3. Cross-ref with `bug-109` (reviewer-output schema landing) — did bug-109 ship the SCHEMA without the ROUTING? Likely yes.

### Part B — Triangulate against investigate-030

1. Re-read investigate-030 in full. Its 4 hypotheses (H1 dispatch drops verdict / H2 verdict de-prioritized / H3 builder framing prefers redo-from-scratch / H4 task summary misaligned).
2. The 2 fresh cases here ELIMINATE H3 + H4: the issue is upstream — the BUILDER NEVER RUNS in response to reviewer findings. So H1 (dispatch drops verdict) or H2 (verdict de-prioritized) — and the bug-121-comparison suggests H1 ("dispatch drops verdict" = "orchestrator routing layer doesn't exist").
3. investigate-030 should be SUPERSEDED by this investigation when the fix ships, since the 2 fresh cases give a much sharper diagnosis.

### Part C — Sketch the fix

1. Add `ReviewerOutput.retryTargets[]` parsing in `feature-graph.ts` (sibling to the bug-121 `genuineProductBugs[]` parsing).
2. Group retryTargets by builder agent + task ID.
3. For each (builder, task) pair, dispatch the builder with the reviewer's verdict + retry context (same shape as bug-121's `retryMessage`).
4. Increment the BUILDER's task-retry counter (not the reviewer's), preserving the 3-retry per-task budget for the builder.
5. After all builder re-dispatches complete, re-run the reviewer ONCE to verify (same bug-121 pattern).
6. Soft constraint: if any retryTarget references a builder/task that DOESN'T exist in this feature's `agent_sequence[]`, log a warning + skip that target. Don't fail the feature.

### Part D — Estimate impact

1. Count features in shipped projects' run histories that hit reviewer retry-cap WITH retryTargets[] populated. (Use the dispatch transcripts from bug-132 if available — older runs may not have transcripts.)
2. Conservatively: every Mode B run that reached reviewer in 2+ features likely hit this class at least once. The fix should significantly improve Mode B's feature-completion rate.

## Findings

<!-- Populated by the executing agent. -->

## Recommendation

<!-- Populated once findings are complete. Likely shape: -->
<!-- 1. Ship `bug-NNN-feature-graph-reviewer-retry-routing` — the bug-121-sibling routing for ReviewerOutput.retryTargets[]. -->
<!-- 2. Supersede investigate-030 with this investigation's diagnosis. -->
<!-- 3. Re-attempt gotribe-auth-signup feat-password-reset + feat-auth-signup recovery once the routing fix lands. Both have committed work + their reviewers' fix-recipes are documented in dispatch transcripts. -->

## Attempt Log

<!-- Populated as work proceeds. -->

## Cross-references

- `plans/active/investigate-030-builder-retry-feedback-gap.md` — parent investigation; this one supersedes (gives sharper diagnosis from 2 fresh data points).
- `plans/archive/bug-121-feature-graph-ignores-tester-genuine-product-bugs.md` — the parallel routing fix for tester output; this investigation proposes the reviewer-side sibling.
- `plans/archive/bug-132-orchestrator-dispatch-transcripts.md` — the observability layer that made this diagnosis tractable from production data instead of re-running.
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-password-reset/reviewer-attempt-3.json` — Case 1 smoking gun.
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-auth-signup/reviewer-attempt-3.json` — Case 2 smoking gun.
