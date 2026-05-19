---
id: bug-128-stale-feat-worktrees-and-branches-block-resume
type: bug
status: draft
author-agent: null
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/stale-feat-worktrees-and-branches-block-resume
affected-files:
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/git-agent-checkout-feature.ts
feature-area: orchestration
priority: P0
attempt-count: 0
max-attempts: 5
error-message: |
  {"op":"checkout-feature","success":false,"reason":"stale-worktree","existingWorktree":"...feat-data-layer"}
  AND
  {"op":"checkout-feature","success":false,"reason":"branch-conflict"}
reproduction-steps: |
  1. Run /start-build <project> — let the first wave of features attempt and partially succeed.
  2. The orchestrator exits (rate limit, error, operator-pause, etc.) leaving:
     - .claude/worktrees/feat-*/ directories from in-flight/completed attempts
     - feat/* branch refs from the same
  3. Manually delete or modify the feat-*/ worktree dirs OR delete feat/* branches via operator action.
  4. Re-invoke /start-build <project> (without --pipeline-run-id, fresh dispatch).
  5. Observe: every feature reports either "stale-worktree" (dir exists) OR "branch-conflict" (branch exists),
     and the entire feature-graph cascade-fails with "Features failed: 10".
---

# bug-128-stale-feat-worktrees-and-branches-block-resume: Symmetric to bug-117 (fix/bug-_ class) but for feat/_ class

## Bug Description

bug-117 added unconditional pre-delete of stale `fix/bug-*` branches in `openPerBugWorktree` so a `/fix-bugs` loop's per-bug worktree could always open from a clean base. The symmetric class — `feat/*` branches + `.claude/worktrees/feat-*/` directories accumulated by `runCheckoutFeature` in the Mode B feature-graph — is NOT addressed.

Result: re-invoking `/start-build` after any partial-failure run hits a wall. checkout-feature reports either `stale-worktree` (worktree dir survives from prior run; lock file says feature_id mismatches OR matches but dir is dirty) or `branch-conflict` (feat/<id> branch already exists from the prior attempt). Every feature in the graph fails this pre-check in parallel; the orchestrator emits "Features failed: N" and exits.

bug-061 documents the spirit ("unconditional teardown-on-next-open recreates the worktree from a clean base on the next attempt") but the implementation doesn't extend to the feature-graph lane. The git-agent's `checkout-feature` op returns the error without attempting cleanup.

## Reproduction Steps

(see frontmatter `reproduction-steps`)

## Error Output

```
✗ feat-data-layer — checkout-feature failed: {"op":"checkout-feature","success":false,"reason":"stale-worktree","existingWorktree":"C:\\...\\feat-data-layer"}
✗ feat-auth-session — dependency feat-data-layer failed
✗ feat-test-seed-endpoints — dependency feat-data-layer failed
...(7 more cascade-failures)...
Run status: incomplete
```

AND (after `git worktree prune`):

```
✗ feat-data-layer — checkout-feature failed: {"op":"checkout-feature","success":false,"reason":"branch-conflict"}
...
```

## Root Cause Analysis

`orchestrator/src/feature-graph.ts` `checkout-feature` flow:

1. Reads lockfile at `.claude/worktrees/<wt>.lock.json`. If exists + feature_id mismatches → `stale-worktree` HARD FAIL.
2. Calls `git worktree add <path> <branch>`. If branch already exists → git errors with `branch-conflict`.

Both paths are non-recoverable in the current code. bug-061's "unconditional teardown" lives only in `/fix-bugs` loop's `openPerBugWorktree` (`fix-bugs-loop.ts:821-850`), where bug-117 added the symmetric pre-delete for `fix/bug-*` branches.

The feature-graph lane has no equivalent. Pre-checks fail; nothing cleans up; operator must hand-`git worktree remove --force` + `git branch -D` + `rm -rf` directory before re-running.

## Fix Approach

1. **Extract bug-061+bug-117 teardown logic into a shared helper** at `orchestrator/src/git-agent-checkout-feature.ts` (or new `git-cleanup.ts`):
   - `tryCleanupStaleWorktree(projectRoot, worktreePath, branchName)` that runs (in order, swallowing per-step failures):
     a. `git worktree remove --force <path>` (best-effort)
     b. `git worktree prune` (sweeps any orphan refs)
     c. `rm -rf <path>` (Windows long-path fallback via PowerShell `Remove-Item -LiteralPath -Recurse -Force` on win32)
     d. `git branch -D <branch>` (if branch exists)
2. **Invoke from `checkout-feature` BEFORE the stale-worktree + branch-conflict checks.** Cleanup is best-effort; if it succeeds, the original checkout proceeds normally.
3. **Idempotent + safe.** The helper only acts on `feat/*` / `feat-*/` paths that match `projectRoot/.claude/worktrees/feat-*` and `feat/*` branch refs. NEVER touches master, NEVER touches non-feat branches.
4. **Respect the safety condition: only clean up if the branch is reachable from master (i.e. already merged) OR the branch is older than `staleWorktreeReapDays` from project config.** Unmerged + recent branches are preserved + reported as a hard fail (operator-intervention required for genuinely-in-progress work).
5. **Cross-reference bug-117**: the `fix/bug-*` symmetric implementation is the model.

## Rejected Fixes

- **Force-cleanup on every checkout-feature regardless of branch reachability** — too destructive; would wipe operator's manual in-progress work.
- **Skip the check entirely; let git report errors naturally** — uglier UX; doesn't recover.
- **Operator-side cleanup skill (`/cleanup-stale-worktrees`)** — already documented; not always invoked + creates a manual gating step that defeats autonomous recovery.

## Validation Criteria

- Unit test: synthetic worktree dir + branch ref → cleanup helper removes both
- Integration test: simulate the gotribe-tribe-membership re-run scenario; assert checkout-feature succeeds on the 2nd `/start-build` without operator intervention
- Manual: blow away `feature-graph-progress.json`, run `/start-build` on a project with merged feat/\* branches + lingering worktree dirs; confirm clean run
- Safety: introduce a `feat/never-merged` branch + worktree; confirm cleanup REFUSES + reports operator-needed

## Attempt Log

<!-- Populated automatically by agents. -->
