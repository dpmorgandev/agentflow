---
id: bug-145-verify-skill-skips-llm-tiers
type: bug
status: in-progress
author-agent: human
created: 2026-05-22
updated: 2026-05-22
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/verify-skill-skips-llm-tiers
affected-files:
  - .claude/skills/build-to-spec-verify/SKILL.md
  - orchestrator/scripts/run-verifier.ts
feature-area: verifier
priority: P1
attempt-count: 2
max-attempts: 5
error-message: null
reproduction-steps: |
  1. From a project worktree (e.g. projects/gotribe-event-calendar/), invoke the slash command `/build-to-spec-verify`.
  2. Claude reads `.claude/skills/build-to-spec-verify/SKILL.md` and follows §Steps.
  3. §Steps directs invocation of `scripts/audit-app-reachability.mjs` + `scripts/synthesize-flow-e2e.mjs` directly — bypassing the orchestrator wrapper that runs Tiers 3 (parity) + 4 (perceptual) + 5 (walkthrough).
  4. Operator sees an "ok" output; assumes a full 6-tier verify ran; downstream `/fix-bugs` cycle proceeds against an incomplete bug surface.
stack-trace: null
---

# bug-145-verify-skill-skips-llm-tiers: `/build-to-spec-verify` SKILL.md silently bypasses orchestrator wrapper and skips Tiers 4+5

## Bug Description

The `.claude/skills/build-to-spec-verify/SKILL.md` markdown describes the **v1 behavior** of the verifier — a deterministic 2-script wrapper around `audit-app-reachability.mjs` + `synthesize-flow-e2e.mjs`, `~$0/run`, "NO LLM dispatch". The orchestrator's `runBuildToSpecVerify` has since grown to **6 tiers**:

| Tier | Name                               | LLM?    |
| ---- | ---------------------------------- | ------- |
| 0    | build-sanity                       | No      |
| 1    | reachability                       | No      |
| 2    | synth-flows                        | No      |
| 3    | parity (DOM-diff + computed-style) | No      |
| 4    | perceptual (vision-LLM, feat-068)  | **Yes** |
| 5    | walkthrough (vision-LLM, feat-069) | **Yes** |

Tiers 4 + 5 dispatch the `perceptual-reviewer` + `walkthrough-reviewer` agents — they need `invokeAgent` wired into the `runBuildToSpecVerify` call. The canonical operator entry point `orchestrator/scripts/run-verifier.ts` wires `invokeAgent` + `BudgetTracker` explicitly so all 6 tiers fire.

The SKILL.md was never updated when feat-068 / feat-069 landed. The result: when an operator (or Claude, on operator's behalf) invokes `/build-to-spec-verify`, the slash skill follows the stale §Steps which shell out to the two raw deterministic scripts. Tier 3 (parity) and Tiers 4 + 5 are entirely bypassed. The operator sees what looks like a successful verify pass with a sparse-but-clean report; the `docs/bugs.yaml` written downstream is missing all perceptual + walkthrough findings AND all parity findings.

**Expected:** `/build-to-spec-verify <project>` invokes the canonical wrapper, runs all 6 tiers, emits a full `BuildToSpecVerifyOutput` with parity + perceptual + walkthrough findings, and writes a complete `docs/bugs.yaml` for the downstream `/fix-bugs` cycle.

**Actual:** SKILL.md §Steps run only Tiers 1 + 2; produced "ok" report omits Tiers 3-5 entirely. Easy to misread as "no bugs found" when really the bug-detection tiers never ran.

## Reproduction Steps

1. From a project worktree (e.g. `projects/gotribe-event-calendar/`) where Mode B has merged all features but no verify has run, invoke `/build-to-spec-verify <project>`.
2. Claude reads `.claude/skills/build-to-spec-verify/SKILL.md` and follows §Steps as written.
3. §Steps directs invocation of `node scripts/audit-app-reachability.mjs <project-dir>` + `node scripts/synthesize-flow-e2e.mjs <project-dir>` directly — bypassing `orchestrator/src/build-to-spec-verify.ts::runBuildToSpecVerify`.
4. No parity-verify, no perceptual-reviewer dispatch, no walkthrough-reviewer dispatch.
5. Operator sees an "ok" output; assumes full 6-tier verify ran.

## Error Output

No runtime error — that's the bug. The skill silently produces an under-coverage report that looks successful.

Compare:

```
# What the skill currently runs (per stale §Steps)
node scripts/audit-app-reachability.mjs <project>
node scripts/synthesize-flow-e2e.mjs <project>
# → reachability + synth-flows only, $0, ~10s
```

```
# What the orchestrator + fix-bugs loop runs (correct behavior)
pnpm --filter orchestrator exec tsx scripts/run-verifier.ts <project>
# → all 6 tiers including perceptual + walkthrough, $1-2, ~15min
```

## Root Cause Analysis

Documentation drift between an evolving orchestrator-side wrapper and its operator-facing SKILL.md.

- **2026-04-27** — `feat-022-build-to-spec-verification.md` shipped: deterministic 2-script wrapper, ~$0/run, no LLM dispatch. SKILL.md authored to match.
- **2026-05-08** — `feat-068-vision-llm-perceptual-review.md` added Tier 4 (perceptual). Orchestrator wrapper grew an `invokeAgent` parameter + conditional dispatch; SKILL.md not updated.
- **2026-05-08 → 2026-05-13** — `feat-069-ai-walkthrough.md` added Tier 5 (walkthrough). Same shape: orchestrator wrapper extended; SKILL.md not updated.
- **2026-05-13** — `orchestrator/scripts/run-verifier.ts` shipped as the canonical operator wrapper that wires `invokeAgent` + `BudgetTracker`. Empirically validated at $1.50 + 15.6min for a 5-screen project. SKILL.md not updated to point at it.
- **2026-05-14** — empirical incident: operator invocation skipped Tiers 4+5 silently; captured in memory `feedback_verifier_invokeAgent_plumbing.md` ("runBuildToSpecVerify silently skips Tiers 4+5 when invokeAgent is unset"). Memory documented the gotcha; SKILL.md still not updated.
- **2026-05-22** — surfaced today when preparing `/build-to-spec-verify gotribe-event-calendar` for a fresh fix-bugs cycle.

Why this kept slipping: the orchestrator wrapper is the production path (Mode B + fix-bugs loop both wire `invokeAgent` automatically), so each feature landing only validated those paths. The standalone operator invocation through SKILL.md isn't covered by orchestrator tests + isn't exercised on every Mode B run.

## Fix Approach

1. **Rewrite SKILL.md frontmatter `description`** — drop "NO LLM dispatch" / "Wraps two scripts" claim; reflect the 6-tier reality + `invokeAgent` wiring requirement. ✅ **DONE this session** (attempt 1).
2. **Rewrite §Tier table + opening paragraph** — add the 6-tier table; explain Tiers 4+5 LLM-dispatch. ✅ **DONE this session** (attempt 1).
3. **Rewrite §Arguments** — match `run-verifier.ts` CLI shape (positional `<project-dir>`, no flags). ✅ **DONE this session** (attempt 1).
4. **Rewrite §Steps** — replace "shell out to the two pure-Node scripts in parallel" with "invoke `pnpm --filter orchestrator exec tsx scripts/run-verifier.ts <project-dir>` from the factory root". Document what the wrapper does internally (boots dev server → runs Tiers 0-5 → writes bugs.yaml + `_tmp-verify-output.json`).
5. **Update §Cost + runtime** — from "$0/<10s" to empirical "$1-2 + 10-20min" with the per-tier breakdown.
6. **Update §Integration points** — drop stale "Task 035" / "feat-022 only" references; add feat-068 / 069 / `run-verifier.ts`.
7. **Update §Acceptance criteria** — add Tiers 4 + 5 firing on the standalone operator invocation as a checkbox.
8. **Verify** — read the rewritten SKILL.md end-to-end; confirm no remaining "deterministic only" / "no LLM" / "$0" claims; confirm §Steps points at `run-verifier.ts` exclusively.

No code change required — this is documentation-only. The orchestrator code path is correct; only the operator-facing skill markdown is stale.

## Rejected Fixes

- **Add a `pnpm verify:project` npm script as the single entry point** — Rejected because: doesn't fix the drift problem (SKILL.md would still need to reference it); adds an indirection without removing the canonical `run-verifier.ts` invocation. Lower-cost fix is just to point the skill at the existing wrapper.
- **Make `runBuildToSpecVerify` hard-error when `invokeAgent` is missing** — Rejected because: breaks legitimate consumers (the orchestrator's `runFeatureGraph` deliberately passes `invokeAgent` only when reaching the verify stage; tests + early-stage callers don't have it). The silent-skip-with-warning behavior is correct for those; the gap is the operator-facing entry point.
- **Inline `run-verifier.ts`'s wiring directly into SKILL.md §Steps** — Rejected because: duplicates the canonical script; would drift again the next time `run-verifier.ts` is updated. Point the skill AT the script, don't reimplement it.

## Validation Criteria

1. SKILL.md §Steps directs invocation of `orchestrator/scripts/run-verifier.ts` as the canonical operator entry point — no remaining mentions of "shell out to the two pure-Node scripts".
2. SKILL.md frontmatter `description` mentions all 6 tiers + the `invokeAgent` wiring requirement.
3. SKILL.md no longer claims "NO LLM dispatch" / "~$0/run" / "Wraps two scripts".
4. Running `/build-to-spec-verify <project>` on a project with at least one mockup screen produces non-zero `perceptualReview` + `walkthroughReview` blocks in the output JSON (empirical: gotribe-event-calendar's first verify run after the fix should show 4-6 perceptual dispatches + 1 walkthrough dispatch, matching the reading-log-02 reference shape).
5. Output JSON contains no `"invokeAgent not provided"` warning.
6. `docs/bugs.yaml` after the verify includes entries with `source: parity-verify` AND/OR `source: perceptual-review` AND/OR `source: walkthrough-review` when divergences exist.

## Attempt Log

### Attempt 1 — 2026-05-22 — partial documentation rewrite

Edited `.claude/skills/build-to-spec-verify/SKILL.md`:

- Frontmatter `description`: rewritten to mention all 6 tiers + `run-verifier.ts` as canonical operator entry point + invokeAgent wiring requirement.
- Opening paragraph + 6-tier table added immediately under the H1.
- §Arguments rewritten to match `run-verifier.ts` positional CLI.

**Remaining (next attempt continues):** §Steps rewrite (point at `run-verifier.ts` invocation); §Cost + runtime update (~$0 → ~$1-2); §Integration points refresh; §Acceptance criteria additions.

**Why partial:** session paused mid-edit so the work can be traced under a bug plan before continuing. User explicitly requested the traceability handle before completing the SKILL.md rewrite.

### Attempt 2 — 2026-05-22 — full documentation rewrite complete

Completed the remaining edits to `.claude/skills/build-to-spec-verify/SKILL.md`:

- **§Steps** — collapsed the stale 5-step "run two analyzers" flow into a 6-step structure that points operators at `pnpm --filter orchestrator exec tsx scripts/run-verifier.ts <project-dir>` as the canonical (and only sanctioned) standalone entry point. Added an explicit warning about silent Tier 4+5 skip when `invokeAgent` is not wired, cross-referenced to the memory feedback note. Added a new §Step 3 tier-by-tier table with per-tier triggers + outputs + empirical cost.
- **§Cost + runtime** — replaced "~$0/<10s" with empirical anchor from reading-log-02 ($1.50 + 15.6min for 5-screen project) and per-tier cost ranges. Bumped stage cap from $0.50 → $10 (the value `run-verifier.ts` actually sets).
- **§Integration points** — dropped the stale "Task 035 / 034b / 037" task-id references; replaced with `runFeatureGraph` + `runFixBugsLoop` + `run-verifier.ts` + output schema + per-agent dispatch targets.
- **§Cross-references** — dropped `visual-review-preflight.mjs` (no longer the dev-server lifecycle source); added feat-068 / 069 / 073 / bug-145 / memory feedback link / per-tier scripts with tier annotations.
- **§Acceptance criteria** — replaced the v1 checklist (which all asserted "no LLM dispatch" / "wraps two scripts") with 9 fresh criteria that anchor to the 6-tier reality + empirical reading-log-02 numbers.
- **§"What this skill does NOT do"** — removed the "Run the synthesized specs" exclusion (Tier 2 DOES run them now via Playwright) and the "Screenshot-diff against mockups" exclusion (Tier 4 IS that). Kept brief §11/§12 / LLM-brief-synthesis / cross-platform / reviewer-replacement exclusions which are still accurate. Added the reviewer-distinction exclusion explicitly.
- **§Failure modes + retry routing** — extended the table from 5 → 10 rows: added parity, perceptual, walkthrough, dev-server-boot-failure, invokeAgent-not-wired (operator-bug routing).

Verified clean post-edit:

- `grep -nE "no LLM dispatch|~\$0|< 10s|v1 does NOT|Wraps two scripts|deterministic script wrapper"` → 1 hit at line 148, which is the per-tier cost "$0.20–$1 per screen" — a true number, not a stale claim.
- `find projects -path "*/.claude/skills/build-to-spec-verify/SKILL.md"` → 0 matches; no project-side copies need re-sync.

**Status after attempt 2:** doc work complete (validation criteria 1, 2, 3 satisfied). Validation criteria 4, 5, 6 require empirical run of `/build-to-spec-verify gotribe-event-calendar` — pending next session step. Plan stays `in-progress` until empirical confirmation; will close + archive after the gotribe-event-calendar verify produces the expected perceptual + walkthrough blocks.

## Cross-references

- `feat-068-vision-llm-perceptual-review` (`plans/active/`) — parent feature that added Tier 4
- `feat-069-ai-walkthrough` (`plans/active/`) — parent feature that added Tier 5
- `feat-022-build-to-spec-verification` (`plans/archive/`) — original v1 deterministic wrapper this SKILL.md was authored against
- `orchestrator/scripts/run-verifier.ts` — canonical operator wrapper this skill should invoke
- `orchestrator/src/build-to-spec-verify.ts::runBuildToSpecVerify` — the 6-tier orchestrator entry point
- Memory `feedback_verifier_invokeAgent_plumbing.md` — 2026-05-14 empirical incident that captured the gotcha but never closed it via a doc update
