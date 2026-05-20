---
id: investigate-036-tester-diff-audit-false-positives
type: investigation
status: in-progress
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: null
supersedes: null
superseded-by: null
branch: null
affected-files: []
feature-area: orchestrator/tester-diff-audit
priority: P0
attempt-count: 0
max-attempts: 5
time-box-minutes: 90
hypothesis: 'The tester-diff-audit detectors (bug-024 M-D''s 6 anti-patterns + bug-133''s new 7th brief-scoped-out-enrichment pass) cascade-failed feat-auth-signin on gotribe-auth-signup 2026-05-20 by flagging legitimate test code as 8-10 blocking violations per attempt across 3 tester retries. Three concrete failure modes compounded: (A) seed-data-shape over-fires on normal in-memory test fixture IDs (`id: "u1"`) and Playwright data-attribute selectors (`data-screen-id=''signin''`); (B) brief-scoped-out fires on legitimate production-mode behavior-verification tests, not just throw-assertion enrichment; (C) baseRef=HEAD~5 walks back through merge commits and picks up files from OTHER feature branches (email.*, cookies.*) that the current tester didn''t author. Combined damage: ~$10 burned + 1 feature failed (auth-signin) + 4 P0 features cascade-aborted (auth-refresh, protected-home, account-settings, rate-limiting).'
---

# investigate-036-tester-diff-audit-false-positives

## Question

The tester-diff-audit detectors (bug-024 M-D's 6 anti-patterns + bug-133's new 7th `brief-scoped-out-enrichment`) caused gotribe-auth-signup feat-auth-signin to fail and cascade-abort 4 downstream P0 features on 2026-05-20. **Why did the detectors fire on legitimate test code, and what's the right shape of the fix?**

Three sub-questions:

- **Q1 (bug-024 over-fire)**: Why does `detectSeedDataShape` flag `id: "u1"` in normal test fixtures and `data-screen-id='signin'` in Playwright selectors? The original empirical case (reading-log-01 `BOOK_ID = "1001"`) was about production-DB CUID-shaped IDs being faked as numeric strings — completely different context. Should the detector be narrowed, gated by `genuineProductBugsFlagged === true`, or de-prioritized to warning-only?
- **Q2 (bug-133 over-fire)**: Why does `detectBriefScopedOutEnrichment` fire on legitimate production-mode behavior-verification tests? My own hand-fix at `email.edge-cases.test.ts:218` (`process.env.NODE_ENV = "production"` to verify WARN-not-throw behavior) triggers it. The detector heuristic looks at the env-var assignment, not the assertion shape. Should it look for THROW-expectations specifically?
- **Q3 (baseRef class)**: Why does `baseRef=HEAD~5` pick up files from other feature branches via merge commits? Should the audit use the merge-base with master (the branch-off point) instead?

## Hypothesis

(See frontmatter `hypothesis` for the one-liner.)

The detectors were authored against narrow empirical cases (`investigate-023` smoking gun `BOOK_ID = "1001"`; `investigate-035` smoking gun `expect(throw)` for `NODE_ENV=production`). Both cases are real, but the heuristics generalize too aggressively. The first real Mode B run that exercised the detectors broadly (gotribe-auth-signup 2026-05-20 resume) hit ~10 false positives per dispatch — the cascade-failure is the predictable consequence.

The baseRef issue is structural: any HEAD~N strategy is broken in a multi-feature Mode B run where features merge into each other or master is pulled down. The branch-off point with master (merge-base) is the canonical "what did the current tester author?" anchor.

## Empirical motivator

**Project**: `projects/gotribe-auth-signup/` (tier-1 atomic brief #06, GoTribe curriculum)
**Pipeline run**: `2a03d5f5-538f-47d0-9ed6-fcdd744df856` (resumed 2026-05-20 18:31 UTC after the original 2026-05-18 pause)
**Damage at pause time (20:13 UTC)**:

- Completed: 4 (scaffold, test-seed-endpoints, email-stub, jwt-tokens)
- Failed: 2 (auth-signin — detector false-positives; password-reset — reviewer found real bugs, separate concern)
- Cascade-aborted: 4 (auth-refresh, protected-home, account-settings, rate-limiting — all depend on auth-signin)
- In-flight at pause: 1 (auth-signup — reviewer hit wall-clock-900000ms once, 3 attempts burned)
- Total cost: $28.54 (~$22 since resume; ~$10 attributable to detector false-positives + cascade)

### Concrete evidence — feat-auth-signin tester-attempt-1.json

`.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-auth-signin/tester-attempt-1.json` — 10 blocking violations, ALL false positives:

**Class A — seed-data-shape over-fires (7 violations)**:

```
1. [seed-data-shape] apps/api/src/routes/auth.test.ts:79 — user: { id: "u1", email: "bob@example.com", emailVerified: false }
2. [seed-data-shape] apps/api/src/routes/auth.test.ts:104 — user: { id: "u2", email: "carol@example.com", emailVerified: true }
3. [seed-data-shape] apps/api/src/routes/auth.test.ts:159 — user: { id: "u3", email: "dave@example.com", emailVerified: true }
4. [seed-data-shape] apps/web/app/(auth)/signin/page.test.tsx:100 — expect(document.querySelector("[data-screen-id='signin']")).not.toBeNull()
5. [seed-data-shape] apps/web/app/(auth)/signin/page.test.tsx:126 — user: { id: "u1", email: "alice@example.com", emailVerified: true }
6. [seed-data-shape] apps/web/app/(auth)/signin/page.test.tsx:146 — user: { id: "u1", email: "alice@example.com", emailVerified: true }
7. [seed-data-shape] apps/web/app/(auth)/signin/page.test.tsx:154 — { id: "u1", email: "alice@example.com", emailVerified: true }
```

All 7 are normal short-string identifiers used as in-memory test fixtures OR as data-attribute selectors for component-test queries. None of them are CUID-bypass anti-patterns. The reading-log-01 case the detector was designed for was: PRODUCTION DB IDs were CUIDs but the tester hardcoded `"1001"` as a numeric string to bypass the build's `Number(id)` conversion bug. The signin tester is doing nothing of the sort — it's writing per-test `User` objects with sentinel IDs because in-memory fixtures need SOMETHING in the `id` field.

**Class B — brief-scoped-out fires on pre-existing files NOT authored by current tester (3 violations)**:

```
8.  [brief-scoped-out-enrichment] apps/api/src/lib/cookies.test.ts:36 — process.env.NODE_ENV = "production"
9.  [brief-scoped-out-enrichment] apps/api/src/lib/email.edge-cases.test.ts:218 — process.env.NODE_ENV = "production"
10. [brief-scoped-out-enrichment] apps/api/src/lib/email.test.ts:148 — process.env.NODE_ENV = "production"
```

- `cookies.test.ts:36` was authored by feat-jwt-tokens' backend-builder — tests that `refreshCookieOptions()` returns `secure: true` only in production. **Legitimate production-mode behavior verification.**
- `email.edge-cases.test.ts:218` was authored by **MY OWN HAND-FIX** during the bug-133 / bug-132 work — asserts WARN-not-throw behavior. The whole POINT of the test is to verify the legitimate production-mode warn. Detector blocks the very fix it was designed to enable.
- `email.test.ts:148` was authored by feat-email-stub's backend-builder — happy-path test that also sets NODE_ENV=production.

**Class C — baseRef class**:

feat-auth-signin worktree git log:

```
1dd7f8b test: signin-edge-tests              (HEAD)
bb917b6 web-frontend-builder: signin-screen  (HEAD~1)
a022646 backend-builder: signin-endpoint     (HEAD~2)
eab325d merge feat/feat-jwt-tokens           (HEAD~3 — MERGE)
d39dada tester: jwt-edge-tests               (HEAD~4)
0dbcd06 merge feat/feat-email-stub           (HEAD~5 — MERGE)
ef76217 merge feat/feat-test-seed-endpoints
...
f0fc8b2 tester: email-edge-tests (operator hand-commit)
```

`baseRef=HEAD~5` (set in `orchestrator/src/invoke-agent.ts` `injectAuditViolations` call) lands at the email-stub merge commit. The diff `HEAD~5..workdir` includes the jwt-tokens content + the signin work + my own email hand-fix as "newly added". Three of those files (`email.edge-cases.test.ts`, `email.test.ts`, `cookies.test.ts`) belong to features OTHER than auth-signin. The audit fires on lines the current tester never touched.

Correct anchor: the merge-base with master at the time the worktree branched. Per `feat-080`'s git-history prescan precedent, the orchestrator already computes branch-off shas elsewhere; the audit should consume them.

### Class D (out of scope for this investigation — separate concern)

`feat-password-reset` also failed but for a DIFFERENT reason: reviewer correctly identified 3 real bugs (missing rate-limit plugin, TS2352 in test cast, password length 8 vs brief-mandated 10) over 3 attempts; the per-task retry ladder didn't converge. See `dispatches/feat-password-reset/reviewer-attempt-3.json`. This is a retry-ladder convergence issue, NOT a detector issue. Spawn a separate plan if pursuing.

## Investigation Steps

(Time box: 90 min — bundles 3 detector classes with concrete reproduction targets.)

### Part A — Q1 (seed-data-shape over-fire)

1. **Read `orchestrator/src/tester-diff-audit.ts::detectSeedDataShape` carefully.** Identify the precise regex + the inclusion criteria. Current heuristic: `(?:const|let|var)?\s*([A-Z_][A-Z0-9_]*_ID|[a-zA-Z_]*[iI]d)\s*[:=]\s*["'`]([a-zA-Z0-9-]{1,6})["'`]`.
2. **Enumerate the false-positive pattern shapes** from feat-auth-signin transcripts. Categories observed:
   - `id: "uN"` inside object literals (test fixture user objects)
   - `data-screen-id='signin'` in CSS-attribute-selector strings (Playwright/RTL selectors)
   - Any other short-ID-shaped strings in legitimate test contexts
3. **Decide fix shape — options:**
   - (a) Tighten the regex (e.g. require the identifier to be at module scope; require the value to look numeric-only OR alphanumeric-shaped-like-CUID-truncated)
   - (b) Add path filters (exclude `*.spec.tsx` data-attribute selectors; exclude test fixture object-literal contexts)
   - (c) Downgrade to warning-only (always non-blocking); reviewer surfaces if real
   - (d) Require an additional signal (e.g. paired with a `Number(...)` or `String(...)` call on the same ID — i.e., the detector ONLY fires if BOTH seed-data-shape AND type-coercion-fixture fire on the same identifier)
4. **Recommend (d) — paired-signal requirement.** Lowest false-positive cost; preserves true-positive coverage (the BOOK_ID empirical case had BOTH a hardcoded literal AND `Number(id)` on the same path).

### Part B — Q2 (brief-scoped-out over-fire)

1. **Read `detectBriefScopedOutEnrichment` carefully.** Current heuristic: brief matches scope-out regex AND diff line matches `process.env.NODE_ENV\s*=\s*['"]production['"]`. NO check on assertion shape.
2. **Identify the 3 distinct intent classes for `NODE_ENV = "production"` in a test:**
   - **Intent A — enrichment-not-asked-for** (the bug-133 case): asserts THROW for a guard the brief didn't request
   - **Intent B — production-mode behavior verification** (the false-positive class): asserts behavior of a code path that's correct only in production (e.g. `Secure` cookie flag, warn-on-misconfig)
   - **Intent C — happy-path coverage** (incidental): test happens to set NODE_ENV for unrelated reasons
3. **Decide fix shape — options:**
   - (a) Tighten the heuristic to ALSO require `.toThrow()` on the same test block (or `expect().rejects.toThrow`)
   - (b) Downgrade to warning when paired with `toBeInstanceOf(...)` / `toHaveBeenCalled` / other non-throw assertions
   - (c) Require an additional signal (e.g. the test BLOCK contains both NODE_ENV=production AND `.toThrow()` AND the brief contains the scope-out phrase)
   - (d) Drop the detector entirely until a more reliable heuristic surfaces; keep the rule doc + prompt soft layer
4. **Recommend (c) — paired-signal requirement.** The bug-133 empirical case had `expect(() => createEmailProvider()).toThrow()` in the same test as `NODE_ENV = "production"`. Without `.toThrow()`, the test is most likely Intent B (legitimate verification). Paired-signal requirement is consistent with Q1's fix shape.

### Part C — Q3 (baseRef class)

1. **Read `injectAuditViolations` in `orchestrator/src/invoke-agent.ts`.** Current call: `auditTesterDiff({ worktreePath, baseRef: "HEAD~5", genuineProductBugsFlagged, ...briefContent })` (and `"HEAD"` on stall-timeout path).
2. **Identify the right anchor.** Candidates:
   - **`git merge-base HEAD master`**: the branch-off point with master. Captures everything the current feature added (the WHOLE feature, not just the tester).
   - **`HEAD~N` where N = (count of commits since merge-base)**: same as above but expressed differently.
   - **`<tester's first commit>~1`**: only the tester's own commits. Most narrow — but the tester-diff-audit is per-FEATURE, not per-AGENT.
3. **feat-080 precedent**: the orchestrator already computes merge-base for the git-history prescan. Reuse the same primitive.
4. **Edge case**: when the worktree was just bootstrapped (only 1 commit beyond master), `merge-base HEAD master` == the parent commit. `HEAD~5` would error. Robust implementation defaults to `merge-base HEAD master` and falls back gracefully if merge-base resolves to HEAD itself.

### Part D — Cross-cut decisions

1. **Bundling**: ship as **one bug plan** (likely `bug-NNN-tester-diff-audit-narrowing`) covering Q1 + Q2 + Q3 together. The 3 fixes touch the same surface (`tester-diff-audit.ts` + the `injectAuditViolations` call site) and ship as a single regression-test pass. Splitting them is artificial overhead.
2. **Regression tests**: add a TRUE-NEGATIVE corpus drawn from gotribe-auth-signup feat-auth-signin (the empirical motivator) + 1-2 other shipped projects' tester diffs (book-swap, repo-health-dashboard, finance-track) to catch over-fires before next deploy. The bug-133 regression test suite only covered TRUE-POSITIVE scenarios; the false-negative class is the gap.
3. **Recovery for gotribe-auth-signup**: after the bug ships, hand-edit `feature-graph-progress.json` to clear feat-auth-signin from `failed` + the 4 from `aborted`, then `/resume-build`. Same recovery pattern as the earlier `feat-email-stub` recovery.
4. **Meta-lesson**: detector regression-test corpora MUST include true-negatives drawn from real successful runs — synthetic-only positives are insufficient. Document this in `.claude/rules/testing-policy.md` (or wherever detector authoring lives).

## Findings

<!-- Populated by the executing agent during Investigation Steps. -->

## Recommendation

<!-- Populated once findings are complete. Likely shape: -->
<!-- 1. File `bug-NNN-tester-diff-audit-narrowing` covering Q1+Q2+Q3 per the Part A/B/C sketches. -->
<!-- 2. Update `bug-133` plan's archive note to acknowledge the false-positive class shipped to production. -->
<!-- 3. Hand-edit `gotribe-auth-signup` progress.json + resume — recover the 5 features (1 failed + 4 aborted). -->
<!-- 4. Update tester-diff-audit regression-test policy: must include true-negative corpus. -->

## Attempt Log

<!-- Populated as work proceeds. -->

## Cross-references

- `plans/archive/bug-133-tester-spec-enrichment-scope-out.md` — the bug whose detector caused Class B false positives
- `plans/archive/investigate-035-tester-enrich-dispatch-logs.md` — parent investigation that produced bug-133
- `plans/archive/investigate-023-tester-prefers-spec-fixes-over-flagging-product-bugs.md` — the investigation that produced bug-024 M-D's seed-data-shape detector (Class A)
- `plans/archive/bug-132-orchestrator-dispatch-transcripts.md` — the dispatch-transcript persistence that MADE THIS INVESTIGATION POSSIBLE (without bug-132, root-causing the cascade would have been a $5+ re-run; instead it was one `Read`)
- `orchestrator/src/tester-diff-audit.ts` — the audit surface
- `orchestrator/src/invoke-agent.ts::injectAuditViolations` — the call site that needs the baseRef fix
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-auth-signin/tester-attempt-1.json` — the smoking-gun transcript
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-password-reset/reviewer-attempt-3.json` — the password-reset reviewer failure (different concern; out of scope)
