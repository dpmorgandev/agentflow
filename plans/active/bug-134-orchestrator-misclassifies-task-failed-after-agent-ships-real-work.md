---
id: bug-134-orchestrator-misclassifies-task-failed-after-agent-ships-real-work
type: bug
status: shipped
author-agent: human
created: 2026-05-19
updated: 2026-05-19
approved-at: 2026-05-19
shipped-at: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/orchestrator-task-failed-misclassification
affected-files:
  - orchestrator/src/invoke-agent.ts
  - orchestrator/tests/tester-diff-audit.test.ts
feature-area: orchestrator/per-task-retry-loop
priority: P0
attempt-count: 0
max-attempts: 5
error-message: |
  Orchestrator emits "task <X> failed after 2 attempts: retry failed" with no specific
  diagnostic when the agent has actually shipped real work to the worktree. Empirical:
  gotribe-member-profile feat-member-create + feat-member-edit 2026-05-19 — tester
  agents shipped 651 LoC + 746 LoC respectively (with claimed 89-91% coverage), then
  orchestrator marked task failed. The "retry failed: retry failed" message implies
  orchestrator's task-status check has a false-positive class where the agent's
  return JSON or post-dispatch self-verify hook produces "failed" status even though
  the agent's actual commits represent valid completion.
reproduction-steps: |
  1. Project with a tester step that authors substantial test code (650+ LoC across multiple files).
  2. Dispatch tester via orchestrator Mode B.
  3. Observe: tester writes files, commits them in the worktree, returns.
  4. Orchestrator marks task failed; retries twice (no new commits per retry); emits
     "task <id> failed after 2 attempts: retry failed".
  5. Inspect the worktree git log — tester's commits ARE present + the code IS valid.
hypothesis: |
  Three sub-hypotheses to test:

  H1 — Tester's return JSON says `taskStatus: failed` despite shipping commits.
       The orchestrator trusts the return JSON; misses the commit evidence. The
       agent's self-assessment fires "fail" because (a) coverage threshold not
       reached on tester's own metric, (b) self-verify (lint/typecheck) failed, or
       (c) the agent emitted `genuineProductBugs[]` flagging a real bug it found.
       In each case the commits are legitimate work but orchestrator should treat
       them as a "partial success" with retry routing, not "abject failure".

  H2 — Orchestrator's task-status check parses the agent's output incorrectly,
       defaulting to "failed" when the structured TASK_OUTCOME JSON is missing
       or malformed (similar to the empty-result case from 2026-05-18 cold-pnpm
       run that bug-123 fixed via keepalive extension).

  H3 — The "retry failed" message is from the orchestrator's retry loop AFTER
       the first attempt already failed. The first attempt's failure is real
       (something the agent did wrong), but the retry produces no new diff
       because the agent has nothing new to do — the worktree is already in
       the state the agent intended. The orchestrator misinterprets "no diff
       on retry" as "retry failed" when it actually means "previous attempt
       was sufficient; nothing to retry".
---

# bug-134: Orchestrator misclassifies task as failed after agent ships real work

## Empirical case

gotribe-member-profile Mode B 2026-05-19 (pipeline-run-id `804c0550-9f3b-41a2-b1a6-652e16fd41e6`):

**feat-member-create**:

- Tester dispatched (18:32:25Z), shipped commit `9bc9d2a` ("tester: member-create edge-case tests + E2E flow 2"):
  - 313 LoC `apps/api/src/routes/members.post.edge-cases.test.ts` (17 Zod validation edge cases)
  - 162 LoC `apps/api/src/services/members.edge-cases.test.ts` (6 slug collision tests)
  - 175 LoC `apps/web/e2e/flow-2-create-member.spec.ts` (12 Playwright tests)
  - 1 LoC `apps/web/vitest.config.ts` (exclude e2e/ from unit runner)
  - Tester self-reported: "Coverage: API 89.78% | Web 91.04% — both exceed 80% threshold"
- Orchestrator dispatched tester twice more (18:43 + 18:46) per its retry loop.
- Final outcome: "task member-create-tests failed after 2 attempts: retry failed".
- Worktree git log shows the legitimate commit at HEAD with no follow-up commits on retries.

**feat-member-edit**:

- Tester dispatched, wrote 746 LoC across 3 test files (`members.patch.edge-cases.test.ts` 342 LoC, `members.update.edge-cases.test.ts` 194 LoC, `flow-3-edit-member.spec.ts` 210 LoC) + 1 modification to `page.test.tsx`.
- Tester DID NOT commit (worktree was dirty at orchestrator exit).
- Orchestrator dispatched tester twice more; no new diff on retries.
- Final outcome: "task member-edit-tests failed after 2 attempts: retry failed".

The two sub-classes (committed vs uncommitted but written) suggest the same root cause expressed at different points in the agent's lifecycle.

## Investigation Steps (next session)

1. **Find the "retry failed" message emission point** in `orchestrator/src/`. Grep for the literal string. Trace what triggers it.

2. **Read feature-graph.ts's per-task retry loop** (lines ~1100-1200 region). Determine:
   - What signal marks a task as failed on first attempt?
   - What's the retry-dispatch logic?
   - Why does "retry produced no diff" map to "retry failed" vs "task already completed; advance"?

3. **Inspect tester's actual return JSON for feat-member-create**. If captured anywhere (`.feature-context.json.agent_history[]`? counters.json?), look at the `taskStatus` and `errors` fields. Confirm whether tester self-reported "failed" or "completed".

4. **Cross-check with the agent's system prompt**. Tester's spec might require it to return `failed` on certain self-verify conditions even when the work is legitimate (e.g., flagging a `genuineProductBug` would mark the task failed but the work is still valid). If true, the orchestrator should distinguish "task failed because agent flagged product bug" from "task failed because agent didn't do the work".

5. **Test the bug-082 / bug-093 commit-evidence guard pattern**. bug-082 added a check that an agent claiming success but committing nothing gets marked failed. The inverse case (agent claiming failure but committing real work) doesn't have an equivalent guard. Worth designing the symmetric check.

## Fix Approach (preliminary, refine after investigation)

### Phase A — Refine task-status detection

When the agent's return JSON says `taskStatus: failed` for a task BUT the worktree has new commits relative to the dispatch's baseline, classify the task as `partial-success` rather than `failed`. Route the partial-success result to the orchestrator's downstream logic:

- If the agent flagged `genuineProductBugs[]`, route to the builder per bug-024 + bug-109 patterns.
- Otherwise (the agent failed silently without flagging a bug), treat as a soft failure: mark task `needs-review`, advance the agent_sequence, let the next agent (typically reviewer) inspect.

### Phase B — Improve "retry failed" diagnostic

The literal "retry failed" string is a non-diagnostic. Replace with:

- "tester self-reported failed; commits present but agent didn't flag genuine product bug — needs human review at gate 4"
- "tester dispatched 3× with no new commits on retries — work is in initial commit; advancing to reviewer"
- "tester's initial dispatch shipped no commits AND retries shipped no commits — genuine no-work failure"

Three different diagnostic strings for three different cases lets the operator triage without inspecting the worktree.

### Phase C — Regression test

Author a test in `feature-graph.test.ts` that:

- Stubs an invokeAgent that "ships a commit" on first attempt + returns `taskStatus: failed`.
- Asserts the orchestrator advances the agent_sequence (NOT cascade-fails).
- Stubs another invokeAgent that ships no commit + returns `taskStatus: failed`.
- Asserts the orchestrator routes the failure correctly per bug-082.

## Cross-references

- **Sibling**: bug-130 (filed 2026-05-19) — reviewer-retry feedback gap; bug-134 may be related (both involve orchestrator's task-status detection on retry).
- **Sibling**: bug-082 (archived) — unverified-completion guard for agent claiming success without commits. bug-134 is the INVERSE case.
- **Sibling**: bug-093 (archived) — extended bug-082 to affectsFiles validation.
- **Empirical**: gotribe-member-profile 2026-05-19 pipeline-run-id `804c0550-9f3b-41a2-b1a6-652e16fd41e6`. Two distinct empirical cases (feat-member-create + feat-member-edit) within 90 minutes. Hand-recovered both via merge-without-orchestrator.

## Attempt Log

### 2026-05-19 — Investigation + ship (claude-opus-4-7)

**Root cause confirmed.** The "retry failed" sentinel at
`orchestrator/src/feature-graph.ts:1697` fires when BOTH
`retryResult.errors[t.id]` AND `result.errors[t.id]` are undefined for a
task whose `taskStatus` is `"failed"`. Tracing the flow:

- `translateOutcomes` (invoke-agent.ts:2748) always populates
  `errors[t.id]` whenever it sets `taskStatus[t.id] = "failed"`. Three
  paths: zod BuilderOutput shape, legacy flat-map shape, fallback. All
  three populate per-task errors. So `translated` always satisfies
  "if status=failed then errors[t.id] is set".
- The ONLY post-translate mutation of `taskStatus` is at invoke-agent.ts
  line 2106, in the tester-diff-audit (investigate-023 M-D + bug-127)
  audit-flip path. When audit detected blocking violations AND the
  tester didn't flag genuineProductBugs[], every task's status was
  flipped to "failed".
- `injectAuditViolations` (line 2168) stamps the audit summary onto
  pre-existing keys in `errors` + writes `errors["_audit"]` ONLY when
  `Object.keys(errors).length === 0`. When the tester reported all
  tasks as `tasksCompleted`, `errors` was `{}` pre-audit and the
  sentinel landed correctly. But when the tester reported a mix of
  completed + failed tasks, the for-loop hit only the failed keys + the
  sentinel was NOT set — leaving the just-flipped completed task IDs
  with `errors[t.id] = undefined`.

Empirical signature matched: gotribe-member-profile feat-member-create
+ feat-member-edit shipped legitimate test code, tester reported
tasksCompleted, audit fired, status flipped silently, retry loop
emitted the opaque "retry failed" sentinel.

**Fix shipped** (commit pending):

1. `injectAuditViolations` (invoke-agent.ts) — extracted the pure
   error-stamping logic into `stampAuditViolations(violations, errors)`
   for unit-test isolation. The new helper ALWAYS writes
   `errors["_audit"]` when violations > 0, regardless of pre-existing
   keys.
2. Caller (line 2103-2132) — when flipping every task to failed,
   reads `translated.errors["_audit"]` (the canonical audit summary)
   and backfills any per-task `errors[t.id]` that's still undefined.
3. Regression tests (tester-diff-audit.test.ts) — 5 new tests
   covering: empty-array path, sentinel-set-when-empty-pre-audit,
   sentinel-set-when-existing-keys (the bug-134 mixed-case gap),
   empty-string falsy branch, multi-violation count.

**Result**: every path that produces `taskStatus[t.id] = "failed"` now
also produces `errors[t.id] != null` with a useful diagnostic. The
literal "retry failed" sentinel at feature-graph.ts:1697 becomes
unreachable in practice — kept as defense-in-depth in case future code
adds another taskStatus-flip path without a corresponding errors write.

**Test status**: 1105/1105 passing (34 in tester-diff-audit incl. 5
new regression cases, 127 in invoke-agent unchanged, no regressions
elsewhere).

**Phase C (regression test) — done as Phase B.** No separate
feature-graph-level test added — the issue is structurally fixed at
the invoke-agent layer; the feature-graph retry loop's "retry failed"
fallback is now defensive only.
