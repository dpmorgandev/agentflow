---
id: bug-136-tester-diff-audit-narrowing
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-20
updated: 2026-05-20
parent-plan: investigate-036-tester-diff-audit-false-positives
supersedes: null
superseded-by: null
branch: fix/tester-diff-audit-narrowing
affected-files:
  - orchestrator/src/tester-diff-audit.ts
  - orchestrator/src/invoke-agent.ts
  - orchestrator/tests/tester-diff-audit.test.ts
feature-area: orchestrator/tester-diff-audit
priority: P0
attempt-count: 0
max-attempts: 5
error-message: null
reproduction-steps: "Run /resume-build on gotribe-auth-signup with the current detectors. Observe feat-auth-signin tester dispatch flagged 10 blocking violations across 3 attempts; feature failed; 4 downstream P0 features cascade-aborted. Evidence: dispatches/feat-auth-signin/tester-attempt-{1,2,3}.json in run 2a03d5f5-538f-47d0-9ed6-fcdd744df856."
stack-trace: null
---

# bug-136-tester-diff-audit-narrowing: paired-signal detector heuristics + merge-base baseRef

## Bug Description

The tester-diff-audit detectors shipped today (bug-024 M-D's 6 anti-patterns + bug-133's new 7th `brief-scoped-out-enrichment`) cascade-failed `feat-auth-signin` on gotribe-auth-signup 2026-05-20 by flagging 8-10 LEGITIMATE test lines as blocking violations across 3 tester retries. Three concrete failure modes (see `investigate-036` for the full evidence package):

- **Q1**: `detectSeedDataShape` fires on normal in-memory test fixture IDs (`id: "u1"`) + Playwright data-attribute selectors (`data-screen-id='signin'`). Original empirical case (reading-log-01 `BOOK_ID = "1001"`) was about production-DB CUID IDs faked as numeric strings — the detector doesn't distinguish those from normal fixture IDs.
- **Q2**: `detectBriefScopedOutEnrichment` fires on legitimate production-mode behavior-verification tests (`Secure` cookie flag in production, my own WARN-not-throw fix at `email.edge-cases.test.ts:218`). Heuristic only checks the env-var assignment, not the assertion shape.
- **Q3**: `baseRef=HEAD~5` walks back through merge commits and picks up files from OTHER feature branches the current tester didn't author. Three of the 10 violations were on files merged in from feat-jwt-tokens + feat-email-stub.

Damage: ~$10 burned + 1 P0 feature failed (auth-signin) + 4 downstream P0 features cascade-aborted (auth-refresh, protected-home, account-settings, rate-limiting).

## Reproduction Steps

1. Bootstrap any project with multiple Mode-B-merged features.
2. After 2+ features have merged into a third feature's branch (via cascading merge sequence), let the tester dispatch on the third feature.
3. Observe: the audit picks up files from the merged-in features as "new" + fires on perfectly normal test code.

Empirical case: `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/dispatches/feat-auth-signin/tester-attempt-1.json` — 10 blocking violations, all false-positives:

- 7 × `seed-data-shape` on `id: "u1"`/`"u2"`/`"u3"` and `data-screen-id='signin'`
- 3 × `brief-scoped-out-enrichment` on pre-existing files from feat-email-stub + feat-jwt-tokens

## Error Output

From the smoking-gun transcript (truncated for readability):

```
tester-diff-audit (investigate-023 M-D) caught 10 blocking violation(s):
  1. [seed-data-shape] apps/api/src/routes/auth.test.ts:79 — user: { id: "u1", ... }
  2. [seed-data-shape] apps/api/src/routes/auth.test.ts:104 — user: { id: "u2", ... }
  3. [seed-data-shape] apps/api/src/routes/auth.test.ts:159 — user: { id: "u3", ... }
  4. [seed-data-shape] apps/web/.../page.test.tsx:100 — querySelector("[data-screen-id='signin']")
  5-7. (more id: "u1" / data-screen-id matches)
  8. [brief-scoped-out-enrichment] apps/api/src/lib/cookies.test.ts:36 — process.env.NODE_ENV = "production"
  9. [brief-scoped-out-enrichment] apps/api/src/lib/email.edge-cases.test.ts:218 — process.env.NODE_ENV = "production"
  10. [brief-scoped-out-enrichment] apps/api/src/lib/email.test.ts:148 — process.env.NODE_ENV = "production"
```

Each retry attempt produced 8-10 similar violations. Tester cap exhausted → feature failed.

## Root Cause Analysis

**Q1 root cause** — `orchestrator/src/tester-diff-audit.ts::detectSeedDataShape` regex `(?:const|let|var)?\s*([A-Z_][A-Z0-9_]*_ID|[a-zA-Z_]*[iI]d)\s*[:=]\s*["'`]([a-zA-Z0-9-]{1,6})["'`]`matches ANY identifier ending in`Id`/`ID`/`\_ID` assigned a short string. This includes:

- Object-literal `id: "u1"` properties (matches because property name `id` ends in `id`)
- `data-screen-id='signin'` inside attribute selectors (matches because `data-screen-id` ends in `id`)

The TRUE-POSITIVE empirical case had BOTH a seed-data-shape match AND a `Number(id)` / `String(id)` call on the same identifier. The detector currently fires on the literal match alone.

**Q2 root cause** — `detectBriefScopedOutEnrichment` checks ONLY for `process.env.NODE_ENV\s*=\s*['"]production['"]` literal. It doesn't differentiate "enrichment-for-unrequested-throw" (the bug-133 case) from "production-mode behavior verification" (the false-positive class). The TRUE-POSITIVE case had `expect(() => createEmailProvider()).toThrow()` in the same test block.

**Q3 root cause** — `injectAuditViolations` in `invoke-agent.ts` calls `auditTesterDiff({ baseRef: "HEAD~5" })`. In a Mode B run where features merge into each other (via the cascading-feature-graph), HEAD~5 lands BEFORE recent merges. `git diff HEAD~5 workdir` then includes files brought in via those merges as "added". The audit fires on lines the current tester never touched.

Correct baseRef: `git merge-base HEAD <main-branch>` (the branch-off point with master). `feat-080` already computes branch-off shas via `findMergedFeaturesInGit`; same `execSync` git plumbing applies here.

## Fix Approach

### Q1 — paired-signal seed-data-shape

Modify `detectSeedDataShape` (`tester-diff-audit.ts:198-219`) to return findings as INTERIM (not blocking), then add a cross-check pass that promotes interim findings to blocking only when a same-identifier type-coercion call is found in the same file's added diff lines.

Implementation:

1. Extract the matched identifier from each seed-data-shape line (`u1`, `BOOK_ID`, etc.).
2. After running both `detectSeedDataShape` and `detectTypeCoercionFixture`, intersect: keep only seed-data-shape violations where the SAME identifier (or its variable-name-binding) appears in a type-coercion call elsewhere in the diff.
3. The reading-log-01 BOOK_ID empirical case has BOTH a `const BOOK_ID = "1001"` line AND a `Number(BOOK_ID)` / `String(BOOK_ID)` call → both detectors fire → cross-check promotes. The signin case has only `id: "u1"` (no Number/String/parseInt on `id`/`u1`) → cross-check drops it.

### Q2 — paired-signal brief-scoped-out

Modify `detectBriefScopedOutEnrichment` (`tester-diff-audit.ts`'s bug-133 detector) to require a co-located `.toThrow()` / `.rejects.toThrow(` / `expect(() => ...).toThrow` in the same test block (heuristic: within ~20 lines after the `process.env.NODE_ENV = "production"` line in the same file).

Implementation:

1. Track each NODE_ENV=production hit's line number + file.
2. Scan added lines within +/-20 of each hit, in the same file, for `.toThrow(` / `.rejects.toThrow(`.
3. Only emit the BriefScopedOutEnrichment violation when BOTH signals fire.
4. The bug-133 empirical case (`email.edge-cases.test.ts` original throw-tests) has `expect(() => createEmailProvider()).toThrow()` 2 lines after `NODE_ENV = "production"` → both signals fire → block. The WARN-not-throw test has `toBeInstanceOf(StubEmailProvider)` and `toHaveBeenCalledOnce()` → no `.toThrow()` → drop.

### Q3 — merge-base baseRef

Modify `injectAuditViolations` (`invoke-agent.ts:2137+`) + `auditTesterDiff` signature: resolve baseRef from `git merge-base HEAD <main-branch>` instead of literal `HEAD~5`.

Implementation:

1. Add `resolveAuditBaseRef(worktreePath: string): string | null` helper in `tester-diff-audit.ts` that runs `git -C <wt> merge-base HEAD master` (falls back to `main`; falls back to `HEAD~5` if both fail).
2. Update `injectAuditViolations` to call it + pass the resolved sha as `baseRef`.
3. Keep the existing `HEAD` baseRef for the stall-timeout path (uncommitted diff is the right anchor there).
4. On `merge-base` returning HEAD itself (i.e. the worktree has no commits beyond master), the diff against HEAD = empty — detector is a no-op, no false positives, no false negatives.

### Regression tests

In `orchestrator/tests/tester-diff-audit.test.ts`:

**True-negative corpus** (NEW — the gap that let the false positives ship):

- Test: object-literal `id: "u1"` in test fixture → seed-data-shape NO fire (no paired Number/String coercion).
- Test: `data-screen-id='signin'` in querySelector → seed-data-shape NO fire.
- Test: WARN-not-throw production test (mirrors my email.edge-cases.test.ts hand-fix) → brief-scoped-out NO fire (no `.toThrow()` paired).
- Test: cookie-secure-in-production test → brief-scoped-out NO fire.

**True-positive preservation** (keep existing tests; add the paired-signal companion):

- Existing BOOK_ID test → seed-data-shape continues to fire (the existing test should pair with type-coercion).
- New test: `const BOOK_ID = "1001"; const n = Number(BOOK_ID);` → seed-data-shape PROMOTES via paired-signal.
- New test: brief scope-out + NODE_ENV=production + `.toThrow()` → brief-scoped-out fires.

**Q3 baseRef tests**:

- Test: `resolveAuditBaseRef` returns merge-base sha when master exists.
- Test: fallback to `main` when master missing.
- Test: fallback to `HEAD~5` when both missing (rare; bare repo).

## Rejected Fixes

- **Drop bug-133 detector entirely** — Throws away true-positive coverage. The empirical case (gotribe-auth-signup email-stub original tester) is real; the detector should narrow, not disappear.
- **Downgrade ALL violations to warning-only** — Loses the blocking semantic that catches genuine masking. The signal IS valuable when paired correctly.
- **Path-based exclusion** (e.g. exclude `*.test.tsx` from seed-data-shape) — Would silence the BOOK_ID class entirely. Wrong tradeoff; the issue is detector specificity, not file class.
- **Per-detector toggles in config** — Adds operator complexity without solving the root cause. Detector should be self-correcting via paired-signal logic.

## Validation Criteria

- **Q1**: NEW test asserts `id: "u1"` alone → 0 seed-data-shape violations. NEW test asserts `const BOOK_ID = "1001"` + `Number(BOOK_ID)` → 1 seed-data-shape violation.
- **Q2**: NEW test asserts `NODE_ENV = "production"` + `toBeInstanceOf` (no throw) → 0 brief-scoped-out violations. NEW test asserts `NODE_ENV = "production"` + `.toThrow()` → 1 brief-scoped-out violation.
- **Q3**: NEW test asserts `resolveAuditBaseRef` returns merge-base sha for a feature-branched worktree.
- Full `pnpm --filter orchestrator test` → all 1100+ pre-existing tests stay green + new ones pass.
- **Empirical regression**: replay feat-auth-signin's pre-fix transcript inputs against the new detectors → 0 violations (vs the pre-fix 10).

## Attempt Log

<!-- Populated as implementation proceeds. -->
