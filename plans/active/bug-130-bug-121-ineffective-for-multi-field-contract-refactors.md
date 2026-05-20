---
id: bug-130-bug-121-ineffective-for-multi-field-contract-refactors
type: bug
status: draft
author-agent: human
created: 2026-05-19
updated: 2026-05-19
parent-plan: bug-121-builder-prompt-reviewer-feedback-handling
supersedes: null
superseded-by: null
branch: null
affected-files:
  - .claude/agents/backend-builder.md
  - .claude/agents/web-frontend-builder.md
  - .claude/agents/mobile-frontend-builder.md
  - orchestrator/src/invoke-agent.ts
feature-area: orchestrator/retry-feedback-loop
priority: P1
attempt-count: 0
max-attempts: 5
error-message: |
  bug-121 (shipped 2026-05-18) added §"Reviewer feedback handling" to 3 builder system prompts instructing
  builders to apply HARD CONSTRAINT fixes verbatim on reviewer-driven retries. Empirically validated on
  single-attribute fixes (e.g., the data-screen-id Sunday case would have been fixed). EMPIRICALLY FAILED
  on multi-field contract refactors: gotribe-member-profile 2026-05-19 — reviewer flagged a 4-field rename +
  response-shape change between backend route + api-client (`stage→journey_stage`, `page→offset`,
  `perPage→limit`, `{items,...}→{data,...}`). bug-109 routed retry to backend-builder twice. ZERO new backend
  commits on either retry. Same "no new commits since original builder run — fix was never applied"
  fingerprint as Sunday.
reproduction-steps: |
  1. Project where two features (one earlier, one later) define a shared HTTP contract — one feature
     authors the client, another authors the server.
  2. PM doesn't replicate the contract specification in both tasks' notes (bug-131 — sibling root cause).
  3. Each builder honors its own task spec, choosing different conventions.
  4. Reviewer correctly diagnoses the drift + names 4-6 field renames as the fix.
  5. bug-109 routes to one of the builders. Builder dispatches but produces no diff.
hypothesis: |
  bug-121's §Reviewer feedback handling instruction is effective for single-line surgical changes (one
  attribute, one line, one file). It does NOT effectively elevate multi-file / multi-field refactors above
  the builder's "re-implement task spec" default framing — the work is large enough that the agent treats
  the HARD CONSTRAINT as advisory + defaults to producing the same code as the original task spec.

  Two falsifiable sub-hypotheses:
  H1 — Prompt framing: the HARD CONSTRAINT block is in `retryContext.errorMessage`, which the builder's
       system prompt names as "advisory context." Promoting it to a top-of-prompt section (above the
       task block) would force the agent to read + act on it before reading the task spec.
  H2 — Agent verification: the agent applies the fix but its self-verify (run tests, run lint) fails on
       a tangential issue, so the agent decides not to commit. The orchestrator's "no new commits"
       check then fails the dispatch.
---

# bug-130: bug-121's §Reviewer feedback handling instruction is insufficient for multi-field contract refactors

## Empirical case

gotribe-member-profile feat-member-read, 2026-05-19 (pipeline-run-id `804c0550-9f3b-41a2-b1a6-652e16fd41e6`):

- backend authored `apps/api/src/routes/members.ts` parsing `stage/page/perPage` + returning `{items,total,page,perPage}`
- api-client (in feat-scaffold) sent `journey_stage/limit/offset` + expected `{data,total,limit,offset}`
- Reviewer flagged: 4-field rename + response-shape change. Named backend-builder as retryTarget.
- bug-109 routed 2 retries to backend-builder.
- After 2 attempts: zero new backend commits. Same "no new commits since original builder run" diagnostic as the Sunday bug-121 case.

## Investigation hypotheses (to run next session)

- H1: promote HARD CONSTRAINT block from `retryContext.errorMessage` to a top-of-prompt section in `buildAgentPrompt`. Currently it's prefixed onto a message labeled "Retry context — prior attempt failed" which the agent's system prompt treats as advisory. A dedicated `## REVIEWER-DRIVEN RETRY (apply BEFORE reading task spec)` block at the TOP of the prompt body may elevate it sufficiently.
- H2: check the worktree for partial-commit attempts. If the agent applied the fix but failed self-verify (typecheck / test), the orchestrator's commit-count check would still fail. Add a "agent intent" log entry that records whether the agent ATTEMPTED the fix vs. silently skipped it.
- H3: per-bug-121-fix complexity threshold — instruct builders that multi-field refactors are STILL within the HARD CONSTRAINT scope; they should ship even a partial commit (with TODOs) rather than zero commits.

## Cross-references

- **Parent**: bug-121 (shipped 2026-05-18) — system prompt §Reviewer feedback handling. Validated on single-attribute fixes; insufficient for multi-field refactors.
- **Sibling**: bug-131 (filed 2026-05-19) — PM should replicate cross-feature API contract in both tasks' notes. The two together form the root cause of the gotribe-member-profile failure.

## Attempt Log

### 2026-05-20 — Instrumentation patch (pre-fix)

Shipped a tiny instrumentation patch in `orchestrator/src/feature-graph.ts`
around the bug-109 reviewer-driven retry dispatch site (line ~1400):
captures HEAD + porcelain byte-count before and after each retry, computes
diffShape ∈ {no-attempt, attempted-uncommitted, committed}, logs to stderr:

```
[bug-130-trace] reviewer-driven retry → backend-builder on feat-foo:
  diffShape=<X> (HEAD aaaa1111 → aaaa1111, uncommittedDelta=<N>b)
```

Falsifies between the three hypotheses on the next empirical case:

- `no-attempt` → H1 (HARD CONSTRAINT framing weakness — agent silently skipped)
- `attempted-uncommitted` → H2 (agent applied fix but self-verify failed)
- `committed` (with reviewer STILL flagging same drift on re-review) → H3
  (agent committed partial work; instructions need to mandate ship-anyway)

No behavior change; trace is unconditional + cheap (~2 git invocations per
retry). When N=2 lands, pick the fix shape per the diffShape observed.
