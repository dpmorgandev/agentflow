---
id: bug-142-affectsfiles-guard-too-strict-for-orphan-route-class
type: bug
status: draft
author-agent: claude-opus-4-7
created: 2026-05-21
updated: 2026-05-21
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/affectsfiles-guard-orphan-route-class
affected-files:
  - orchestrator/src/fix-bugs-loop.ts
  - orchestrator/tests/fix-bugs-loop.test.ts
feature-area: orchestrator/fix-bugs-loop/guards
priority: P1
attempt-count: 0
max-attempts: 5
error-message: "[unverified-completion] agent(s) [bug-fixer] committed source changes but NONE overlap with bug.affectsFiles (expected one of: apps/web/app/reset-password/page.tsx; actually touched: apps/web/app/forgot-password/page.tsx); rejecting as silent-failure (bug-093)"
reproduction-steps: "Trigger orphan-route bug in any project (e.g. brief specifies a /foo route + the orphan-detector classifies its component as orphan). fix-bugs dispatches bug-fixer with affectsFiles=[the orphan component itself]. bug-fixer correctly adds a Link from another nav surface pointing at /foo. bug-093 guard rejects because the touched file isn't in affectsFiles → forces retry → wastes ~28min per cycle."
stack-trace: null
---

# bug-142-affectsfiles-guard-too-strict-for-orphan-route-class: bug-093 rejects valid orphan-route fixes that add references from non-affectsFiles surfaces

## Bug Description

bug-093's `affectsFiles` guard in `orchestrator/src/fix-bugs-loop.ts` rejects a bug-fixer dispatch when the agent's committed changes don't OVERLAP with `bug.affectsFiles`. This works for most bug classes — the bug-fixer SHOULD touch the named files. But for the **`reachability-orphan`** bug class specifically, the semantically-correct fix LIVES IN A DIFFERENT FILE than the orphan component itself.

Empirical case: gotribe-auth-signup 2026-05-21 fix-bugs loop. `bug-orphan-route-reset-password` has `affectsFiles: [apps/web/app/reset-password/page.tsx]` (the orphan component). The fix is to add a `<Link href="/reset-password">` from some other nav surface (footer, forgot-password page, layout, etc.). When bug-fixer correctly added the link in `apps/web/app/forgot-password/page.tsx`, the bug-093 guard rejected it as silent-failure → forced retry. Same pattern probable on all `bug-orphan-route-*` bugs in any project.

Cost: ~28min wasted per affected bug (1 retry cycle = bug-fixer dispatch + full verify re-run). At ~7 orphan-route bugs per typical Mode B run, that's ~3hr + ~$30-50 burned per project.

## Reproduction Steps

1. Run any Mode B project where the verifier produces a `reachability-orphan` bug.
2. The bug's `affectsFiles` will list only the orphan component itself (e.g. `apps/web/app/<route>/page.tsx`).
3. fix-bugs dispatches bug-fixer with the pre-loaded context naming the orphan.
4. bug-fixer correctly identifies that the fix requires adding a navigation entry from some OTHER file (the orphan can't link to itself).
5. bug-fixer commits the change to that other file.
6. bug-093 guard inspects the commit diff vs `bug.affectsFiles` → no overlap → marks as unverified-completion + forces retry.
7. After 3 retries (or until the bug-fixer eventually figures out it ALSO needs to touch the orphan file to satisfy the guard), the cycle clears.

## Error Output

From `bugs.yaml::bug-orphan-route-reset-password::errorLog`:

```
[unverified-completion] agent(s) [bug-fixer] committed source changes but NONE
overlap with bug.affectsFiles (expected one of:
apps/web/app/reset-password/page.tsx; actually touched:
apps/web/app/forgot-password/page.tsx); rejecting as silent-failure (bug-093)
```

The agent's fix was likely correct. The guard was wrong to reject.

## Root Cause Analysis

bug-093 was authored to catch the empirical pattern where bug-fixer commits changes to unrelated files (e.g. fixing the wrong feature's code) — a real safety net that has saved many runs. But the guard is **uniformly strict across all bug classes**, and the `reachability-orphan` class has the structural property that **the fix-location is BY DEFINITION different from the affected-file**.

The bug-093 guard logic should be class-aware:

- For most bug classes (parity, perceptual, walkthrough, etc.): require commit-overlap with `affectsFiles` (current behavior).
- For `reachability-orphan` class specifically: ACCEPT any commit that:
  - References the orphan path (e.g. `import` or `href="/<route>"` or `<Link href="/<route>">`) in ANY file
  - OR modifies a "nav surface" file (layout.tsx, footer.tsx, nav-related files)
  - OR (fallback) any commit that creates a relationship from a non-orphan file to the orphan

## Fix Approach

1. **Identify the `bug-093` guard call site** in `orchestrator/src/fix-bugs-loop.ts`.
2. **Branch on `bug.source`** (the bug class field already exists in bugs.yaml):
   ```ts
   if (bug.source === "reachability-orphan") {
     // bug-142: orphan fix MUST live elsewhere. Accept any commit that
     // references the orphan path or modifies a nav surface.
     const orphanPath = bug.orphan?.componentPath ?? bug.affectsFiles[0];
     const orphanRoute = orphanPath ? routeFromComponentPath(orphanPath) : null;
     if (
       orphanRoute &&
       commits.some((c) => commitReferencesRoute(c, orphanRoute))
     ) {
       return { ok: true }; // valid fix
     }
     // fall through to legacy strict-overlap check as last-resort
   }
   ```
3. **Add helper `commitReferencesRoute(commit, route): boolean`** — greps the commit's diff for `href="<route>"`, `to="<route>"`, `import.*<route>`, `Link href={["']<route>` patterns. Best-effort regex; false-positives are tolerable here since the alternative is wasted retries.
4. **Regression test** in `orchestrator/tests/fix-bugs-loop.test.ts`: synthetic orphan-route bug + commit touching ONLY a non-affectsFiles file that adds a `<Link href="/<route>">` → assert bug-093 guard accepts.

## Rejected Fixes

- **Expand `affectsFiles` at bug-creation time** to include candidate nav surfaces — too much guesswork at the verifier side; orphan-detector doesn't know which file SHOULD link to the orphan.
- **Make bug-fixer ALSO touch the orphan file (no-op edit)** to satisfy the guard — hacky; would pollute the diff with meaningless changes; defeats the purpose of the guard.
- **Drop bug-093 guard entirely for orphan-route class** — too permissive; would re-open the silent-failure class. Reference-detection is the right middle ground.

## Validation Criteria

- Unit test: synthetic orphan-route bug + valid reference-adding commit → guard accepts.
- Unit test: synthetic orphan-route bug + bug-fixer commits unrelated file (no reference) → guard rejects (preserves bug-093's intent).
- Unit test: non-orphan bug + commit-touches-wrong-file → guard still rejects (back-compat).
- Empirical: re-run gotribe-auth-signup fix-bugs loop after fix → orphan-route bugs should resolve in 1 attempt instead of 3.
- 1127/1127 orchestrator tests stay green.

## Cross-references

- `plans/archive/bug-093-unverified-completion-affectsfiles-overlap.md` — original bug-093 plan
- `plans/active/investigate-039-bug-fixer-silent-failure-rate.md` — broader investigation
- `plans/active/investigate-040-verify-loop-economics-in-fix-bugs.md` — orthogonal concern (per-retry verify cost)
- `projects/gotribe-auth-signup/docs/bugs.yaml::bug-orphan-route-reset-password::errorLog` — empirical motivator

## Attempt Log

<!-- Populated as work proceeds. -->
