---
id: bug-133-tester-spec-enrichment-scope-out
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-19
updated: 2026-05-19
parent-plan: investigate-035-tester-enrich-dispatch-logs
supersedes: null
superseded-by: null
branch: fix/tester-spec-enrichment-scope-out
affected-files:
  - .claude/rules/testing-policy.md
  - .claude/agents/tester.md
  - .claude/skills/tester/SKILL.md
  - orchestrator/src/tester-diff-audit.ts
  - packages/orchestrator-contracts/src/tester.ts
  - orchestrator/tests/tester-diff-audit.test.ts
feature-area: orchestrator/tester-policy
priority: P1
attempt-count: 0
max-attempts: 5
error-message: null
reproduction-steps: "Run /start-build on a project whose brief.md explicitly scopes out a runtime (e.g. 'Production — NOT deployed'). The tester writes enrichment tests asserting behavior for the scoped-out runtime; backend-builder refuses to add unspecified guards; retry counter exhausts; feature marked failed."
stack-trace: null
---

# bug-133-tester-spec-enrichment-scope-out: Block tester tests for brief-scoped-out behavior + advisory field for brief-silent enrichment

## Bug Description

`investigate-023` codified 6 anti-patterns where the tester reshapes a failing test to mask a real product bug. The **inverse class** — tester _adds_ a test asserting behavior the brief did not request, then flags non-compliance as a `genuineProductBug` — is currently uncovered by both prompt-side guidance and post-tester audit. On `gotribe-auth-signup` feat-email-stub (2026-05-18), the tester wrote 2 tests asserting `createEmailProvider()` throws when `NODE_ENV=production && !RESEND_API_KEY`, but `brief.md:131` explicitly says **"Production — NOT deployed"**. The contested tests burned the tester's 2-retry budget; the feature was marked `failed`; 3 downstream P0 features cascade-aborted; ~3 hours of orchestrator wall-clock + operator triage were wasted.

This bug ships a **hybrid enforcement layer** mirroring `investigate-023`'s M-A + M-D pattern:

- **Hard constraint — brief-scoped-out**: if `brief.md` explicitly scopes out a runtime/capability AND the tester writes a test exercising that scope, the post-tester audit rejects the dispatch (analogous to `tester-diff-audit.ts`'s 6 existing detectors). This catches the empirical case directly.
- **Advisory channel — brief-silent**: if `brief.md` is silent on a defensive guard and the tester wants to flag a concern, the tester populates a new `enrichmentSuggestion[]` field on `TesterOutput`. This surfaces to the reviewer as a soft recommendation; it does NOT fail the build and does NOT route as a `genuineProductBug`. Lets legitimate "we should probably defend against X" intuitions land without burning the retry budget.

## Reproduction Steps

1. Bootstrap a project whose `brief.md` contains a literal `Production — NOT deployed` (or any matched scope-out phrase).
2. Run the pipeline to a feature whose builder ships a stub provider with no production fail-fast guard.
3. Let the tester dispatch.
4. Observe: tester writes a `process.env.NODE_ENV = "production"` test asserting throw behavior; flags missing guard as `genuineProductBug`; backend-builder re-dispatched per bug-121 routing; backend-builder refuses to add the unspecified guard; retry-cap (3) exhausts; feature marked `failed`.

Empirical case: `projects/gotribe-auth-signup/.claude/worktrees/feat-email-stub/apps/api/src/lib/email.edge-cases.test.ts:217-228` (now hand-corrected) vs `projects/gotribe-auth-signup/brief.md:131`.

## Error Output

From `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/counters.json:14`:

```json
"task-retry": {
  ...
  "feat-email-stub/email-edge-tests": 2
}
```

And the contested tester-authored test:

```ts
// projects/gotribe-auth-signup/.claude/worktrees/feat-email-stub/apps/api/src/lib/email.edge-cases.test.ts (now corrected)
test("throws when NODE_ENV=production and RESEND_API_KEY is absent", () => {
  process.env.NODE_ENV = "production";
  delete process.env.RESEND_API_KEY;
  // Silently falling back to stub in production would mean emails go to disk, not users
  expect(() => createEmailProvider()).toThrow();
});
```

Versus the brief at `projects/gotribe-auth-signup/brief.md:131`:

> "Production — NOT deployed. This is a curriculum slice; the deployment pipeline exists for completeness (so the factory's DevOps lane gets exercised) but no production hosting is provisioned."

## Root Cause Analysis

Two parallel coverage gaps:

1. **Prompts don't reference brief scope-out.** `.claude/agents/tester.md:114` actively encourages enrichment ("Edge-case unit tests… targeting failure modes builders explicitly NOT-in-scope") with no instruction to consult `brief.md` first. `.claude/skills/tester/SKILL.md` only references the brief via `--feature-id`'s `brief_reference` (`:107`); no scope-out consultation step.
2. **No audit detector for the inverse class.** `orchestrator/src/tester-diff-audit.ts:29-35` defines exactly 6 anti-patterns (all variants of "reshape test to mask bug"); none checks "test asserts behavior the brief did not request". Same surface, opposite direction.

Architectural precedent — the `investigate-023` fix layered prompt rules (soft) + mechanical audit (hard) for the 6 anti-patterns. This bug applies the SAME 3-layer pattern (rule doc + agent prompt + skill instruction + audit detector) to the inverse class.

## Fix Approach

1. **Rule doc** — `.claude/rules/testing-policy.md`: add new §"Spec-enrichment scope-out — CONSTRAINT (bug-133)" sibling to §"Genuine product bug — CONSTRAINT (bug-024)". Structure mirrors bug-024's section:
   - "Why a constraint, not a guideline" (empirical motivator — gotribe-auth-signup case)
   - "What counts as brief-scoped-out" (regex set documented below + structured `brief-capabilities.json.scopedOut[]` opt-in)
   - "What counts as brief-silent" (defensive behavior the brief doesn't mention either way)
   - "Required tester behavior" (consult brief.md FIRST; for scoped-out → don't write the test; for brief-silent → use new `enrichmentSuggestion[]` advisory channel)
   - "Cross-references" (bug-024, investigate-023, investigate-035, bug-121)
2. **Agent prompt** — `.claude/agents/tester.md`: new §"Brief scope-out — HARD CONSTRAINT" between §"Six anti-patterns…" (`:80`) and §"Type-error-fix-recipe" (`:82`). Inline-restate the regex patterns + the `enrichmentSuggestion[]` field shape so the tester sees it in its dispatch context.
3. **Skill mirror** — `.claude/skills/tester/SKILL.md`: mirrored section between §"Hard constraint — test files only (bug-024)" (`:44`) and §Steps (`:46`).
4. **Contract bump** — `packages/orchestrator-contracts/src/tester.ts`: add optional field to `TesterOutput`:
   ```ts
   enrichmentSuggestion?: Array<{
     testFile: string;        // the path the tester would have written if not advisory
     testName: string;        // proposed test name
     summary: string;         // one-line: "createEmailProvider() should warn when prod && no Resend key"
     rationale: string;       // why the tester thought this was worth flagging (CWE/OWASP/UX heuristic)
   }>;
   ```
5. **Audit detector** — `orchestrator/src/tester-diff-audit.ts`: new `detectBriefScopedOutEnrichment()` pass with v1 heuristic:
   - Read `brief.md` from project root.
   - Match against regex set: `/Production\s*[—-]+\s*NOT deployed/i`, `/(?:NOT|not)\s+deployed/i`, `/--- production scope:\s*deferred ---/i`, `/Production[^.\n]*out of scope/i`.
   - If brief matches AND new test file diff contains `process.env.NODE_ENV\s*=\s*['"]production['"]` (or similar setEnv patterns) → emit `BriefScopedOutEnrichment` finding (block, like the other 6 patterns).
   - Future v2 (opt-in): when `docs/brief-capabilities.json.scopedOut[]` exists, prefer the structured target over regex.
6. **Regression test** — `orchestrator/tests/tester-diff-audit.test.ts`: reproduce the gotribe-auth-signup case (synthetic mini-brief + synthetic tester diff) and assert the new detector fires + names the right file/line.
7. **Documentation** — investigate-035 cross-link added to `testing-policy.md` (cross-references section) + this bug plan referenced from the new rule section.

## Rejected Fixes

- **Option (a) — `enrichmentSuggestion[]` advisory channel ONLY (no hard constraint)** — Too lax. gotribe-auth-signup's `brief.md:131` is EXPLICITLY scope-out, not silent; an advisory-only response would still burn dispatches because the audit wouldn't reject. Need the hard layer for the explicit case.
- **Option (b) — Block all enrichment tests** — Too restrictive. Hybrid-TDD explicitly grants the tester edge-case authoring lane (`tester.md:114`); blocking all enrichment kills legitimate edge-case coverage of error paths / boundary conditions / etc.
- **Option (c) — Require CWE/OWASP citation for every genuineProductBug** — Useful for security cases but useless for "you should log a warning when X" non-security defensive code. Hybrid covers both classes; (c) covers only one.
- **Schema extension to `brief-capabilities.json.scopedOut[]` as v1 requirement** — Defer to v2. The regex heuristic handles gotribe-auth-signup correctly today and avoids forcing a PM-side schema bump to ship the audit. Schema extension lands later as an opt-in precision upgrade.

## Validation Criteria

- Unit test: synthetic brief containing `"Production — NOT deployed"` + synthetic tester diff containing `process.env.NODE_ENV = "production"` → `detectBriefScopedOutEnrichment()` returns one finding with the correct file path + line number.
- Unit test: synthetic brief WITHOUT scope-out phrase + same tester diff → detector returns zero findings.
- Unit test: synthetic brief WITH scope-out phrase + tester diff WITHOUT `NODE_ENV = "production"` literal → zero findings (no false positive).
- Unit test: tester returns valid `enrichmentSuggestion[]` field → contract validates; reviewer's pre-loaded context includes the suggestions; orchestrator does NOT route them as `genuineProductBugs`.
- Manual regression: re-run the gotribe-auth-signup feat-email-stub failure scenario (post-fix). The tester would NOT have been able to write the contested test (audit blocks). Either the tester rewrites without it OR the tester flags it as `enrichmentSuggestion[]` — both are correct outcomes.
- Pre-existing tests: full `pnpm --filter orchestrator test` + `pnpm --filter @repo/orchestrator-contracts build` stay green.

## Attempt Log

<!-- Populated as implementation proceeds. -->
