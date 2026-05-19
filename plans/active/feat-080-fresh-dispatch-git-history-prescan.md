---
id: feat-080-fresh-dispatch-git-history-prescan
type: feature
status: draft
author-agent: null
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: feat/fresh-dispatch-git-history-prescan
affected-files:
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/cli-runner.ts
feature-area: orchestration
priority: P0
attempt-count: 0
max-attempts: 5
---

# feat-080-fresh-dispatch-git-history-prescan: Skip already-merged features in fresh-dispatch by consulting git log

## Problem Statement

When `/start-build` is re-invoked WITHOUT `--pipeline-run-id` (fresh dispatch), the orchestrator's feature-graph walker treats EVERY feature as never-attempted. It calls `checkout-feature` for each, hits `stale-worktree` (because the previous run's worktree dir still exists on disk) or `branch-conflict` (because `feat/<id>` already exists in refs), and cascade-fails the whole graph in seconds.

Empirical hit (`projects/gotribe-tribe-membership/` 2026-05-18 session): after the first `/start-build` partially-failed and the operator manually fixed + merged 2 features into master, the second `/start-build` invocation reported `Features failed: 10` because all 10 features triggered `checkout-feature` and all 10 hit the existing-worktree check from the prior run. Only by passing `--pipeline-run-id <prior-id>` AND clearing worktree dirs + stale branches manually could progress resume.

The orchestrator already has a fast-skip path at `feature-graph.ts:1014-1031` for features whose `tasks.yaml` entries are `status: completed`. That works for the orchestrator's own internal-state-driven idempotency. The gap: it doesn't consult git history. Master at the time of re-dispatch carried `merge feat/<id>` commits proving the feature was already shipped, but the orchestrator never looked.

## Approach

1. **Add `findMergedFeaturesInGit(projectRoot, featureIds)`** helper in `orchestrator/src/feature-graph.ts` (or a new `git-state-prescan.ts` module). Runs `git log --first-parent master --pretty=%s --since="2 months ago"`, regexes for the merge-commit pattern (`^merge feat/<id>$` or `^merge feat/feat-<id>$`), returns the set of merged feature-ids.

2. **Plug into pre-flight** at the start of `runFeatureGraph` (line ~2140-2160). After scaffold-feature-bootstrap, before the topological walk: call `findMergedFeaturesInGit()` and add merged feature-ids to the progress snapshot's `completed[]`. Emit a stderr log: `[feature-graph] git-prescan: N features already merged in master; skipping`.

3. **Respect operator override.** A `--rebuild-merged` flag (default off) opts INTO re-running already-merged features (e.g. for verifying re-buildability). Without it, the prescan's mark-complete is durable.

4. **Idempotent with resume.** When `--pipeline-run-id` IS passed AND `feature-graph-progress.json` exists, the prescan still runs — but only ADDS to `completed[]`, never DOWNGRADES existing entries. progress.json + git-history both contributing is a UNION, not a conflict.

5. **Cross-references** `bug-061` (worktree teardown contract). The prescan + bug-061 together resolve "what happens when operator re-runs /start-build after partial-fail" — prescan says "skip the merged ones"; bug-061 says "for the rest, re-create the worktree from clean base".

## Rejected Alternatives

- **Refuse to run /start-build twice without --pipeline-run-id** — too restrictive; loses the "just run it again, factory will recover" expectation.
- **Always require operator to pass --pipeline-run-id on re-invoke** — same problem; cognitive load on operator.
- **Compute merge state from the actual file diffs (file-checksum vs feature's expected outputs)** — fragile; relies on per-feature output manifests that may not exist.

## Expected Outcomes

- [ ] `findMergedFeaturesInGit()` helper exists with a `git log --first-parent` implementation
- [ ] `runFeatureGraph` calls it pre-walk; merged feature-ids land in `completed[]`
- [ ] Stderr log emits the prescan summary line
- [ ] `--rebuild-merged` operator flag works as escape hatch
- [ ] Regression test: synthetic master at HEAD with `merge feat/A` + `merge feat/B`; re-running `runFeatureGraph` skips A + B; attempts only C, D, E

## Validation Criteria

- Unit test for `findMergedFeaturesInGit()` against a fixture repo with known merge commits
- Integration test: re-run `gotribe-tribe-membership`'s feature-graph after master has the 5 wave-1+2 features manually merged; assert only the 5 unmerged features dispatch
- Manual: re-invoke `/start-build gotribe-tribe-membership` mid-build (no --pipeline-run-id) — confirm zero `stale-worktree` errors against already-merged features

## Attempt Log

<!-- Populated automatically by agents. -->
