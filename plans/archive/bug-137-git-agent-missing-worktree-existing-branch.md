---
id: bug-137-git-agent-missing-worktree-existing-branch
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/git-agent-missing-worktree-existing-branch
affected-files:
  - orchestrator/src/invoke-agent.ts
  - orchestrator/tests/invoke-agent.test.ts
feature-area: orchestrator/git-agent
priority: P1
attempt-count: 0
max-attempts: 5
error-message: "checkout-feature returns reason=branch-conflict when worktree dir is missing but branch survives"
reproduction-steps: "Mark a feature failed in progress.json + clean its worktree dir (but not its branch). Clear that feature from `failed[]` in progress.json. Resume orchestrator. git-agent's checkout-feature runs `git worktree add <path> -b <branch>` which fails because branch already exists → feature immediately re-fails + cascades to downstream features."
stack-trace: null
---

# bug-137-git-agent-missing-worktree-existing-branch: git-agent should reuse existing branch when worktree is missing

## Bug Description

`runCheckoutFeature` in `orchestrator/src/invoke-agent.ts` unconditionally calls `git worktree add <path> -b <branch>` (with the `-b` flag that REQUIRES a NEW branch). When the worktree directory was previously cleaned up but the feature's branch survived (the empirically common post-failure state on Mode B runs), the `-b` flag errors with "branch already exists" → `runCheckoutFeature` returns `branch-conflict` → the feature is marked failed → downstream features cascade-abort.

This blocks the path-(a) recovery class entirely on the orchestrator side. The operator currently has to manually `git worktree add <path> <existing-branch>` (no `-b`) + hand-edit progress.json + re-resume. With this fix, clearing the feature from `failed[]` + resuming would just work.

## Reproduction Steps

1. Run Mode B; let a feature reach the audit-reject path that leaves the branch committed but the dispatch failed.
2. Original failure → close-feature cleanup deletes the worktree directory but PRESERVES the branch (this is the existing behavior — there are commits on the branch worth keeping for forensics + potential salvage).
3. Operator clears the feature from `failed[]` in progress.json (intending to retry).
4. Operator runs `/resume-build`.
5. git-agent's `checkout-feature` runs `git worktree add <worktree-path> -b <branch>`.
6. Observe: the command errors with `"fatal: a branch named '<branch>' already exists"` → checkout-feature returns `{ success: false, reason: "branch-conflict" }` → orchestrator marks the feature failed → cascade-aborts downstream.

Empirical case: `gotribe-auth-signup` 2026-05-20 resume after bug-136 ship. Run `2a03d5f5-538f-47d0-9ed6-fcdd744df856`. `feat/auth-signin` branch survived original audit-cascade failure; recreate-and-resume hand-edit failed with this exact symptom; manual `git worktree add .claude/worktrees/feat-auth-signin feat/auth-signin` (no -b) succeeded + the reviewer approved on first attempt (~$1.83) → confirms the WORK was good, only the orchestrator's checkout path is broken.

## Error Output

From git-agent's failure capture at `orchestrator/src/invoke-agent.ts:816-823`:

```
if (/already exists|already checked out/i.test(msg)) {
  return {
    op: "checkout-feature",
    success: false,
    reason: "branch-conflict",
  };
}
```

The regex matches on `"fatal: a branch named 'feat/auth-signin' already exists"` and returns `branch-conflict`. The orchestrator surfaces this as a feature failure. There's no try-fallback to reuse the existing branch.

## Root Cause Analysis

`runCheckoutFeature` (`orchestrator/src/invoke-agent.ts:731+`) was designed for the fresh-checkout case: feature is new, branch doesn't exist, worktree doesn't exist. The `-b` flag creates the branch from current HEAD (master). When BOTH worktree + branch are absent, this is exactly right.

But the post-failure cleanup pattern creates an asymmetric state:

- Worktree dir: REMOVED (via `git worktree remove` + dir cleanup at close-feature time)
- Branch: PRESERVED (deliberately — the branch holds the agent commits, useful for forensics + salvage)

When the operator wants to retry, the current code path fails because of the asymmetry. The `branch-conflict` reason is misleading too — there's no actual conflict, just a "branch exists, decide whether to reuse or recreate".

## Fix Approach

1. **Pre-flight branch-existence check** in `runCheckoutFeature` (after the existing `tryCleanupStaleFeatWorktree` + `existsSync(worktreePath)` checks, before `git worktree add`):
   ```ts
   const branchExists = await checkBranchExists(
     execGit,
     projectRoot,
     gitOp.branch,
   );
   ```
2. **Conditional `git worktree add`** based on branch existence:
   - **Branch absent** (the fresh-checkout case): use `git worktree add <path> -b <branch>` as today.
   - **Branch present** (the salvage case): use `git worktree add <path> <branch>` (no -b), which checks out the existing branch into the new worktree.
3. **`checkBranchExists` helper** — simple wrapper around `git rev-parse --verify <branch>` (exit 0 = exists, exit 1 = absent). Mirror the defensive pattern used by `detectDefaultBranch`.
4. **Regression test** in `orchestrator/tests/invoke-agent.test.ts`: synthesize a worktree-missing-but-branch-present fixture; assert checkout-feature succeeds + the worktree HEAD matches the existing branch's commit; assert the second-form `git worktree add <path> <branch>` is invoked (no `-b`).
5. **Telemetry note** — log the path-taken (`branch-reused` vs `branch-created`) so operators can see in transcripts which case fired.

## Rejected Fixes

- **Auto-delete the existing branch** — destroys the salvage data. The whole reason to preserve branches at failure-cleanup time is to be able to come back and inspect / resume. Deleting on retry defeats the purpose.
- **Require operator opt-in via flag** (e.g. `--reuse-branch`) — operator already cleared the feature from `failed[]`, which IS the opt-in signal. Adding another flag is unnecessary ceremony.
- **Conditional based on whether the feature is `inFlight` in progress.json** — the inFlight path is already special-cased (skips checkout-feature entirely). The bug only fires on `remaining`-path features (cleared-from-failed). So scoping the fix to `remaining` doesn't add safety, just complexity.
- **Force-delete-then-create** (`git branch -D <branch>` then `git worktree add -b`) — equivalent to the auto-delete option above; same drawback.

## Validation Criteria

- Unit test: synthetic worktree+branch fixture where worktree dir is missing but branch exists → `runCheckoutFeature` succeeds, worktree created at the existing branch's HEAD.
- Unit test: fresh checkout (no branch, no worktree) → `runCheckoutFeature` uses `-b` form as today, succeeds.
- Unit test: `branch-conflict` still surfaces correctly when BOTH worktree dir AND branch exist (the actual conflict case).
- Empirical regression: replay the gotribe-auth-signup feat-auth-signin scenario (branch present, worktree absent, cleared from failed[]). Pre-fix: feature immediately fails. Post-fix: feature successfully resumes at `nextAgent`.
- Full `pnpm --filter orchestrator test` stays green.

## Attempt Log

<!-- Populated as implementation proceeds. -->
