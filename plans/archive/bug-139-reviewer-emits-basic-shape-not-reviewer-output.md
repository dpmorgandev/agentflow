---
id: bug-139-reviewer-emits-basic-shape-not-reviewer-output
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: investigate-037-reviewer-retry-divergence-empirical-corpus
supersedes: null
superseded-by: null
branch: fix/reviewer-emits-reviewer-output
affected-files:
  - orchestrator/src/invoke-agent.ts
  - .claude/agents/reviewer.md
  - orchestrator/tests/invoke-agent.test.ts
feature-area: orchestrator/reviewer-retry-routing
priority: P0
attempt-count: 0
max-attempts: 5
error-message: "reviewer.attempt-N.json has no reviewerOutput field; bug-109 routing skipped; legacy retry re-dispatches reviewer; counter exhausts on reviewer task instead of builder task"
reproduction-steps: "Run any Mode B project. Let a feature reach reviewer + the reviewer find real bugs. Inspect dispatches/<featureId>/reviewer-attempt-N.json — output has taskStatus + errors but NO reviewerOutput. Verify via grep that the reviewer's emitted JSON matches the basic { taskOutcomes, errors } shape (not ReviewerOutput)."
stack-trace: null
---

# bug-139-reviewer-emits-basic-shape-not-reviewer-output: reviewer emits TaskOutcome shape, not ReviewerOutput — bug-109 routing silently skipped

## Bug Description

`buildAgentPrompt` in `orchestrator/src/invoke-agent.ts:2438-2464` appends a UNIVERSAL sentineled-JSON template to every agent's prompt, with the example `{ "taskOutcomes": { "scaffold-next-app": "completed" }, "errors": {} }`. The reviewer rationally emits THIS shape because the prompt's LAST instruction says "Return ONLY the sentineled JSON" and the sentineled example shows the basic shape.

The bug-109 reviewer-driven retry routing (`feature-graph.ts:1339-1556`) only fires when `result.reviewerOutput` is populated. `reviewerOutput` is populated only when `ReviewerOutputSchema.safeParse(extracted.parsed)` succeeds (`invoke-agent.ts:2070-2073`). The basic `{ taskOutcomes, errors }` shape FAILS that parse (missing required fields: `success`, `featureId`, `dimensions`, `overallVerdict`, `headSha`, etc.).

Result: `reviewerOutput` stays undefined → bug-109 routing skipped → legacy per-task retry loop fires → orchestrator re-dispatches the REVIEWER (the named retryTargets are never extracted) → reviewer counter exhausts (e.g. `signup-review: 2`) → feature marked failed → cascade-aborts downstream.

Empirical case: gotribe-auth-signup 2026-05-20. Both `feat-password-reset/reviewer-attempt-3.json` and `feat-auth-signup/reviewer-attempt-3.json` have `output.reviewerOutput` absent + the basic `{ taskStatus, errors }` shape. The errors field contains the FULL reviewer narrative with explicit retry targets ("retry: web-frontend-builder(signup-screen), backend-builder(signup-endpoint)") — but that narrative is unstructured text the orchestrator can't route from.

## Reproduction Steps

1. Run any Mode B project to the reviewer step.
2. Let the reviewer find real bugs (needs-revision verdict).
3. Inspect `projects/<name>/.claude/state/<runId>/dispatches/<featureId>/reviewer-attempt-N.json`.
4. Observe: `output.reviewerOutput` is absent. `output.taskStatus` shows `<X>-review: failed`. `output.errors` contains the reviewer's prose narrative.
5. Inspect `counters.json::retryCounters.task-retry` — counter key is `<featureId>/<X>-review` (the reviewer's task), not `<featureId>/<builder-task>` (what bug-109 routing would tick).

## Error Output

```json
// dispatches/feat-password-reset/reviewer-attempt-3.json (truncated):
{
  "output": {
    "taskStatus": { "password-reset-review": "failed" },
    "errors": {
      "password-reset-review": "needs-revision: 3 unresolved fails. (1) Arch+Security: no rate-limit plugin on /auth/forgot-password or /auth/reset-password; architecture.yaml mandates 3/min per IP → backend-builder. (2) Maintainability: TS2352 in apps/web/app/reset-password/page.test.tsx:33 — bare cast {push:mockPush} as ReturnType<typeof useRouter> must be 'as unknown as' intermediary → tester. (3) Brief-delivery: apps/api/src/routes/auth.password-reset.ts:23 still z.string().min(8); brief A193 requires ≥10 chars → backend-builder."
    }
    // ← NO reviewerOutput field
  }
}
```

The narrative IS the routing recipe. It names the dimension, file, line, message, and retry target for each of 3 issues. But it's unstructured text — the orchestrator can't auto-route from it.

## Root Cause Analysis

Three coupled issues:

1. **`buildAgentPrompt`'s universal template overrides the reviewer's contract.** `.claude/agents/reviewer.md:103-128` instructs the reviewer to emit a rich ReviewerOutput JSON. The orchestrator-appended template at `invoke-agent.ts:2438-2464` then says "return a final JSON message with shape: { taskOutcomes, errors }" and shows that exact example in the sentineled block. The dispatch-template instruction is LAST + LITERAL; reviewer follows it.

2. **`ReviewerOutput` schema is strict — basic shape fails parsing.** `success`, `featureId`, `dimensions` (with 7 required sub-keys), `overallVerdict`, `headSha`, `warnings` are all required. `{ taskOutcomes, errors }` matches NONE of these. `safeParse` returns `success: false` → reviewerOutput stays undefined → bug-109 routing branch never taken.

3. **`translateOutcomes` doesn't recognize ReviewerOutput shape.** If a reviewer DID try to emit pure ReviewerOutput (no taskOutcomes), `translateOutcomes` (`invoke-agent.ts:2775`) would fall into the "neither shape matched" path → mark all tasks failed. So the reviewer can't ALSO satisfy the basic-shape constraint without including `taskOutcomes` alongside ReviewerOutput fields.

The three together: the reviewer is structurally forced to emit basic-shape, the orchestrator's bug-109 routing requires rich-shape, neither side has the other in scope. Bug-109 routing has been DARK since it shipped.

## Fix Approach

**Three coordinated changes (smallest viable surface):**

### 1. Agent-aware sentinel example in `buildAgentPrompt`

When `agent === "reviewer"`, swap the universal example for one showing ReviewerOutput's structure. The sentineled JSON is what the reviewer emits; the example IS the contract.

```ts
// Pseudocode for the swap:
const sentinelExample =
  agent === "reviewer"
    ? `{ "success": true, "featureId": "feat-X", "dimensions": {...},
       "overallVerdict": "approved", "issuesFound": [], "retryTargets": [],
       "taskOutcomes": { "X-review": "completed" }, "errors": {},
       "toolsUsed": [...], "headSha": null, "warnings": [] }`
    : `{ "taskOutcomes": { "scaffold-next-app": "completed" }, "errors": {} }`;
```

### 2. Extend `ReviewerOutputSchema` to allow `taskOutcomes` + `errors`

Add optional `taskOutcomes` + `errors` fields to ReviewerOutput so the reviewer can emit ONE JSON that satisfies BOTH `translateOutcomes` (for orchestrator task accounting) AND `bug-109 routing` (for retry-target extraction). Schema bump is additive — legacy emitters unaffected.

```ts
// packages/orchestrator-contracts/src/reviewer.ts addition to ReviewerOutput:
taskOutcomes: z.record(z.enum(["completed", "failed"])).optional(),
errors: z.record(z.string()).optional(),
```

### 3. `translateOutcomes` derives task outcomes from `overallVerdict` when no taskOutcomes present

Defensive: if a reviewer emits pure ReviewerOutput without taskOutcomes, derive them from overallVerdict so the dispatch doesn't silently mark tasks failed:

- `overallVerdict === "approved"` → all dispatched tasks completed
- `overallVerdict === "needs-revision"` → all dispatched tasks failed (will route via bug-109)
- `overallVerdict === "blocked"` → all dispatched tasks failed (will halt via bug-109)

Insert this as a NEW branch in translateOutcomes BEFORE the legacy fallback, gated on `obj.overallVerdict` being present.

### 4. Update `.claude/agents/reviewer.md`

Reinforce: the sentineled JSON IS the ReviewerOutput. Show the combined-shape example. Remove ambiguity. Cross-reference bug-139.

### 5. Regression tests

Three new test cases in `orchestrator/tests/invoke-agent.test.ts`:

- Reviewer emits combined-shape (ReviewerOutput + taskOutcomes) with `needs-revision` + retryTargets → ReviewerOutputSchema.safeParse succeeds → reviewerOutput populated → bug-109 routing fires (verify via feature-graph integration test or unit test on the parsing path).
- Reviewer emits pure ReviewerOutput (no taskOutcomes) with `approved` → translateOutcomes derives all-completed.
- Reviewer emits pure ReviewerOutput with `needs-revision` → translateOutcomes derives all-failed; bug-109 routing fires.
- Legacy reviewer emits basic shape (back-compat) → translateOutcomes uses legacy path; bug-109 routing skipped (preserves current behavior; documented expected loss).

## Rejected Fixes

- **Update only the reviewer.md prompt to emit ReviewerOutput** — doesn't work alone because the orchestrator's universal sentinel template (appended LAST) shows basic-shape example which overrides reviewer.md. Need the buildAgentPrompt agent-aware fix.
- **Use SDK structured-output schema enforcement** — the SDK can validate against a JSON schema if `outputFormat` is set. But empirically Claude Max auth doesn't honor structured_output reliably (per invoke-agent.ts:2576 comment: "Empirically rare under Claude Max subscription auth"). Can't rely on it.
- **Parse the reviewer's prose narrative to extract retry targets** — fragile (regex against agent-written prose); breaks on minor wording changes. The structured fields exist for a reason.
- **Make bug-109 routing also fire on basic-shape errors (parse the prose)** — fundamentally the same as above; doesn't solve the root cause.

## Validation Criteria

- Unit test: reviewer emits combined-shape JSON → ReviewerOutputSchema.safeParse succeeds → reviewerOutput populated in InvokeAgentResult.
- Unit test: reviewer emits pure ReviewerOutput with `approved` → translateOutcomes returns all-completed.
- Unit test: legacy basic-shape still parses via legacy fallback (back-compat).
- Empirical regression: re-run gotribe-auth-signup's feat-password-reset reviewer dispatch (or synthetic equivalent) with the new prompt. Confirm reviewerOutput is populated. Confirm subsequent retry routes to backend-builder + tester (not back to reviewer).
- Full `pnpm --filter orchestrator test` stays green.

## Attempt Log

<!-- Populated as implementation proceeds. -->
