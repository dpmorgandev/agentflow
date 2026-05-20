---
id: investigate-038-cascade-recovery-ergonomics
type: investigation
status: draft
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: null
supersedes: null
superseded-by: null
branch: null
affected-files: []
feature-area: orchestrator/skills
priority: P2
attempt-count: 0
max-attempts: 5
time-box-minutes: 60
hypothesis: "Recovering a cascade-aborted feature after fixing the upstream failure currently requires multi-step manual operator surgery: (1) edit progress.json to clear features from `failed[]` + `aborted[]`, (2) reset retry-counters for the affected features, (3) for features whose worktree was cleaned but branch survived, manually `git worktree add <path> <branch>` AND seed the worktree's .claude/hooks/, (4) re-resume. Each step is error-prone (JSON validity, worktree-vs-branch state, hook seeding). A purpose-built `/recover-cascade <project> [--features <csv>]` skill would package this into one auditable preview+execute flow — mirroring the /pause-build + /resume-build precedent."
---

# investigate-038-cascade-recovery-ergonomics

## Question

Is a `/recover-cascade <project> [--features <csv>]` skill warranted, OR can the orchestrator's existing resume path be made smart enough to handle cascade-recovery declaratively (operator just edits progress.json, orchestrator figures the rest out)?

## Hypothesis

(See frontmatter `hypothesis` for the one-liner.)

Recovery is currently 4-7 manual steps depending on the specifics (worktree present? branch present? hooks seeded? retry counters reset?). Each step is error-prone (JSON validity, worktree-vs-branch state mismatch, hook seeding). A purpose-built skill would package this as one preview+execute flow with the same discipline as /pause-build + /resume-build (preview-by-default, --yes to commit, --dry-run to inspect).

Alternative hypothesis: bug-137 (git-agent missing-worktree-existing-branch fix) + bug-138 (state hydration) might collectively eliminate enough of the manual surgery that a dedicated skill isn't worth it — operator just clears entries from progress.json + resumes, and the orchestrator handles the rest. Need to think through which classes still require operator intervention after those bugs ship.

## Empirical motivator

**Project**: `projects/gotribe-auth-signup/` run `2a03d5f5-538f-47d0-9ed6-fcdd744df856`

The 2026-05-20 path-(a) salvage for `feat-auth-signin` required ALL of:

1. **`git worktree add .claude/worktrees/feat-auth-signin feat/auth-signin`** (manual; without `-b` — the bug-137 issue).
2. **`cp -r .claude/hooks projects/.../.claude/worktrees/feat-auth-signin/.claude/`** (manual; the orchestrator's `seedWorktree` doesn't run when we skip checkout-feature).
3. **Hand-write `feat-auth-signin.lock.json`** with the worktree path + branch metadata.
4. **Hand-edit `feature-graph-progress.json`** to:
   - Move `feat-auth-signin` from `failed[]` → `inFlight[]` with `lastAgent: tester, nextAgent: reviewer`
   - Set `lastProgressAt` + `dispatchedAt` to a sensible timestamp
5. **Hand-edit `counters.json`** to clear retry-counters for the recovered feature (so it doesn't start at the cap).
6. **(Skipped — would have been step 6)**: clear cascade-aborts from `aborted[]` if recovering the chain too.
7. **`/resume-build`**.

That's 7 steps for ONE feature. Recovering the 3 cascade-aborts (auth-refresh, protected-home, account-settings) would add steps 4+5 for each (since each needs its own progress entry + counter reset). The risk of operator error (typo in JSON, wrong path, forgotten hook seed) is meaningful.

## Investigation Steps

(Time box: 60 min — scoped to "decide skill vs. orchestrator-handles-it" + sketch.)

### Part A — Enumerate the recovery state matrix

For each combination of (worktree-present, branch-present, retry-counter-state, dependency-state), what does the operator need to do? Build the table.

The 4 worktree×branch states alone:

| Worktree | Branch  | Recovery action                                                                    |
| -------- | ------- | ---------------------------------------------------------------------------------- |
| present  | present | Already inFlight handling covers this — no work needed.                            |
| present  | absent  | Edge case — operator manually deleted branch? Rare; documented.                    |
| absent   | present | The bug-137 class — git-agent should auto-fallback; once fixed, no manual surgery. |
| absent   | absent  | Fresh checkout — git-agent's current path works.                                   |

After bug-137 ships, only the manual surgery for steps 4+5 (progress.json + counters reset) remains. That's already 2 manual edits per feature.

### Part B — Bug-137 + bug-138 coverage analysis

1. After bug-137 ships: does the operator still need to hand-edit progress.json + counters.json to recover? YES — the orchestrator's resume path treats `failed[]` and `aborted[]` as terminal. Clearing entries from those arrays IS the operator's recovery signal.
2. After bug-138 ships: does hydration improve enough to eliminate counter resets? NO — bug-138 is about loading prior state correctly; the operator still has to actively clear retry counters for the recovered feature (otherwise the feature starts at the cap).
3. So the 2 manual edits (progress.json + counters.json) per recovered feature are intrinsic to the recovery flow. A skill PACKAGES them; doesn't eliminate them.

### Part C — Decide skill vs. no-skill

**Pro-skill arguments:**

- Multi-step JSON surgery is error-prone (typos break the run).
- Preview-by-default + --yes mirrors the established pattern from /pause-build + /resume-build.
- Cascade-recovery often touches 3-5 features at once (the entire downstream chain); doing this by hand is tedious.
- An operator who hasn't been in the codebase recently won't remember all 7 steps.

**Anti-skill arguments:**

- Adds another skill to the factory's surface area (maintenance cost).
- The 7-step recovery flow is RARE — only fires after a Mode B run where features cascade-aborted AND the operator decided to manually un-abort.
- Once bug-137 + bug-138 ship, the 7-step recovery reduces to ~3 steps. Maybe documenting the 3-step recipe in resume-build's SKILL.md is sufficient.

**Decision criteria**: if recovery is needed more than ~2× per month across all projects, ship the skill. If it's a once-a-quarter operator workflow, document the recipe in resume-build instead.

### Part D — Sketch the skill (if recommended)

```
/recover-cascade <project> [--features <csv>] [--yes|--dry-run]

Arguments:
- <project>: project slug (same regex as /new-project)
- --features <csv>: optional list of feature IDs to recover. Default: all
  features currently in failed[] or aborted[] in the latest paused run.
- --yes / --dry-run: same preview-by-default discipline as /pause-build.

Steps:
1. Resolve the run-id (same as /resume-build).
2. Parse progress.json + counters.json.
3. For each feature in <features>:
   a. If in `failed[]`: remove from failed[].
   b. If in `aborted[]`: remove from aborted[].
   c. Reset task-retry counters matching `<featureId>/*`.
   d. If the feature's worktree dir is missing but branch exists:
      - Run `git worktree add .claude/worktrees/<id> <branch>` (NO -b).
      - Copy .claude/hooks/ + amend .claude/settings.json allow-list.
      - Write the lockfile.
      - Add to inFlight[] with lastAgent + nextAgent derived from the
        agent_sequence[] (best-effort: last commit's agent prefix).
4. Print preview.
5. --yes → execute; --dry-run → exit.
6. NOTE: doesn't invoke /resume-build — operator runs that separately.
   This skill is preparation; /resume-build is dispatch.
```

## Findings

<!-- Populated by the executing agent. -->

## Recommendation

<!-- Populated once findings are complete. Likely shape: -->
<!-- - IF cascade-recovery > 2×/month: ship `/recover-cascade` skill -->
<!-- - IF cascade-recovery is rare: document the 3-step recipe in resume-build SKILL.md + close this investigation -->

## Attempt Log

<!-- Populated as work proceeds. -->

## Cross-references

- `.claude/skills/pause-build/SKILL.md` + `.claude/skills/resume-build/SKILL.md` — precedent for paired-skill discipline.
- `plans/active/bug-137-git-agent-missing-worktree-existing-branch.md` — eliminates step 1+2 of the manual recovery.
- `plans/active/bug-138-orchestrator-state-hydration-on-resume.md` — orthogonal but related to state-edit ergonomics.
- `projects/gotribe-auth-signup/` 2026-05-20 path-(a) salvage — the empirical case (7-step manual recovery).
