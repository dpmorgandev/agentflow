---
id: bug-147-seed-db-helper-url-and-empty-payload
type: bug
status: in-progress
author-agent: human
created: 2026-05-22
updated: 2026-05-22
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/seed-db-helper-url-and-empty-payload
affected-files:
  - .claude/templates/seed-db.ts.template
  - .claude/templates/playwright-global-setup.ts.template
  - projects/*/apps/web/e2e/helpers/seed-db.ts
  - projects/*/apps/web/playwright/global-setup.ts
feature-area: verifier
priority: P0
attempt-count: 0
max-attempts: 5
error-message: "Error: apiRequestContext.post: connect ECONNREFUSED 127.0.0.1:8000"
reproduction-steps: |
  1. In any Strategy C project scaffolded from current factory after bug-146 is fixed.
  2. Run `pnpm exec playwright test e2e/synthesized/ --reporter=json --project=chromium`.
  3. globalSetup proceeds past line 43 (the bug-146 fix is in place), calls `/test/seed-baseline` successfully against the correctly-resolved backend port (3001 for node-fastify).
  4. Execution reaches line 128 of `global-setup.ts`: `await seedFixtures(ctx, { ... });` where the fixtures block contains only comments (no actual fixture data).
  5. `seedFixtures` (in `apps/web/e2e/helpers/seed-db.ts:80`) POSTs `{ fixtures: {} }` to `${SEED_BASE_URL}/test/seed`.
  6. `SEED_BASE_URL` resolves to `http://127.0.0.1:8000` (last-resort hardcoded default for FastAPI) because the chain doesn't consult `NEXT_PUBLIC_API_BASE` or stack-aware port defaults.
  7. node-fastify backend is on :3001 → ECONNREFUSED → globalSetup throws → 0 tests discovered.
stack-trace: |
  Error: apiRequestContext.post: connect ECONNREFUSED 127.0.0.1:8000
      - → POST http://127.0.0.1:8000/test/seed
      at seedFixtures (apps/web/e2e/helpers/seed-db.ts:80:34)
      at globalSetup (apps/web/playwright/global-setup.ts:128:11)
---

# bug-147-seed-db-helper-url-and-empty-payload: `seed-db.ts` helper uses pre-bug-070 URL chain + POSTs empty payload unconditionally

## Bug Description

Two paired factory-template bugs, both surfaced together once bug-146's `__dirname` fix unblocks `globalSetup` from crashing at line 43:

**Issue 1 — `SEED_BASE_URL` resolution chain is pre-bug-070:**

`.claude/templates/seed-db.ts.template:53-56` defines:

```ts
const SEED_BASE_URL =
  process.env.SEED_BASE_URL ??
  process.env.API_BASE_URL ??
  "http://127.0.0.1:8000";
```

bug-070 fixed the equivalent block in `global-setup.ts` (canonical resolution chain: `SEED_BASE_URL → NEXT_PUBLIC_API_BASE → API_BASE_URL → NEXT_PUBLIC_API_BASE_URL → stack-aware default`) but the corresponding fix was never applied to `seed-db.ts`. Result: every Strategy C project on a non-FastAPI backend (node-fastify, node-trpc-nest, node-express) sees the helper try to POST to `:8000` and fail.

**Issue 2 — `seedFixtures` POSTs an empty payload unconditionally:**

The factory template `playwright-global-setup.ts.template:128` calls:

```ts
await seedFixtures(ctx, {
  // ── Baseline read-only fixtures (additive — runs AFTER /test/seed-baseline) ─
  // Example (book-swap-shaped):
  //   genres: [ ... ],
  //   admin_users: [ ... ],
});
```

The comment block teaches project authors how to populate fixtures, but the live code passes an empty object `{}`. `seedFixtures` then POSTs `{ fixtures: {} }` to `/test/seed` regardless of whether the project actually has any fixture data to seed. Even with the URL fix from Issue 1, this is a useless no-op call: the backend receives an empty payload + (if reachable) wastes a round-trip.

Together: **every Strategy C project that uses this template will fail globalSetup on first verify**, even after bug-146's `__dirname` fix. The cascade-root keeps moving as each fix lands.

**Empirical case:** gotribe-event-calendar 2026-05-22, immediately after bug-146 template + project patches landed. The Playwright reporter's `errors[]` now points to `seed-db.ts:80` instead of `global-setup.ts:43`. Same Tier 2 cascade failure, different file.

**Expected behavior:**

- `SEED_BASE_URL` resolves to the project's actual backend port via the same chain `global-setup.ts` uses (per bug-070).
- `seedFixtures` short-circuits when passed an empty fixtures object (no POST, no error).
- Strategy C projects pass Tier 2 of `/build-to-spec-verify` on first run after a clean scaffold.

**Actual behavior:**

- `SEED_BASE_URL` resolves to `:8000` (FastAPI default) on every project regardless of stack.
- Empty `seedFixtures({})` POSTs `{ fixtures: {} }` to `/test/seed`, hitting ECONNREFUSED on non-FastAPI backends.
- Tier 2 stays cascade-broken on every Strategy C project until both fixes land.

## Reproduction Steps

1. With bug-146's `__dirname` fix in place (factory template + project files patched).
2. From `projects/gotribe-event-calendar/apps/web/`:

   ```
   pnpm exec playwright test e2e/synthesized/ --reporter=json --project=chromium
   ```

3. Observe JSON reporter output: `errors[0].message === "Error: apiRequestContext.post: connect ECONNREFUSED 127.0.0.1:8000"`, `errors[0].location.file === "apps/web/e2e/helpers/seed-db.ts"`.

## Error Output

```
Error: apiRequestContext.post: connect ECONNREFUSED 127.0.0.1:8000
Call log:
  - → POST http://127.0.0.1:8000/test/seed
    - user-agent: Playwright/1.60.0 (x64; windows 10.0) node/22.18
    - content-type: application/json
    - content-length: 15

    at seedFixtures (apps/web/e2e/helpers/seed-db.ts:80:34)
    at globalSetup (apps/web/playwright/global-setup.ts:128:11)
```

## Root Cause Analysis

**Template files:**

- `.claude/templates/seed-db.ts.template` lines 53-56 — stale URL resolution chain (pre-bug-070).
- `.claude/templates/seed-db.ts.template` lines 76-91 — `seedFixtures` has no early-return on empty fixtures.
- `.claude/templates/playwright-global-setup.ts.template:128` — unconditional `seedFixtures(ctx, {})` call where the fixtures block is a placeholder (comments only, no actual data).

**Why both slipped past every release:**

- bug-070 surface-area review focused on `global-setup.ts` because that was the file the empirical incident (reading-log-01 / finance-track-01) blamed. The fact that `seed-db.ts` shared the same env-var resolution pattern got missed.
- `seedFixtures({})` is functionally equivalent to a no-op IF the backend at the resolved URL accepts empty payloads. On book-swap (the canonical Strategy C reference) the backend at `:3001` happens to handle `{ fixtures: {} }` gracefully, so the surface-area was never tested on a non-fastify stack with the helper's wrong URL.
- The factory has shipped this pair of bugs across at least 12 Strategy C project scaffolds (same 12 affected by bug-146).

## Fix Approach

**Template-level changes:**

1. **`.claude/templates/seed-db.ts.template`** — replace lines 53-56:

   ```ts
   const SEED_BASE_URL =
     process.env.SEED_BASE_URL ??
     process.env.NEXT_PUBLIC_API_BASE ??
     process.env.API_BASE_URL ??
     process.env.NEXT_PUBLIC_API_BASE_URL ??
     "http://127.0.0.1:3001";
   ```

   Same chain as bug-070's `global-setup.ts` fix. Defaults to `:3001` (node-fastify majority shape; book-swap / finance-track / all gotribe projects); FastAPI projects override via `NEXT_PUBLIC_API_BASE` or `SEED_BASE_URL` env vars.

2. **`.claude/templates/seed-db.ts.template`** — add empty-fixtures guard to `seedFixtures`:

   ```ts
   export async function seedFixtures(
     request: APIRequestContext,
     fixtures: Record<string, unknown[]>,
   ): Promise<void> {
     // bug-147 — skip the POST entirely when there are no fixtures to seed.
     // Defensive: lets globalSetup's example call (which ships with an
     // empty fixtures block by default) succeed even when the project
     // hasn't authored any per-fixture rows yet.
     if (Object.keys(fixtures).length === 0) return;
     const response = await request.post(`${SEED_BASE_URL}/test/seed`, {
       // ... unchanged
     });
     // ...
   }
   ```

   Same guard pattern in `cleanupFixtures` (it shares the surface).

**Project-side re-stamp:**

Apply the same patches to all 12 Strategy C project files at `projects/*/apps/web/e2e/helpers/seed-db.ts`.

**Template note for `playwright-global-setup.ts.template`:**

The unconditional `seedFixtures(ctx, {})` call at line 128 stays — the comment block above it documents the placeholder shape that project authors fill in. After the empty-fixtures guard lands, the call is a clean no-op when the block is empty.

## Rejected Fixes

- **Remove the placeholder `seedFixtures(ctx, {})` call from the template entirely** — Rejected because: the comment block above it teaches new project authors the canonical pattern for adding fixtures beyond the `/test/seed-baseline` baseline. Removing it would hide that pattern from new scaffolds. The empty-fixtures guard makes the placeholder safe; leaves the teaching intact.
- **Hardcode `:8000` → `:3001`** — Rejected because: doesn't fix python-fastapi projects (book-swap-pattern). The resolution chain handles both stacks.
- **Add a parallel guard in `global-setup.ts` ("don't call seedFixtures with empty input")** — Rejected because: the right place to guard is the helper, not every caller. DRY.
- **Fix only `seed-db.ts` URL chain, leave seedFixtures to always-POST** — Rejected because: even with the URL fix, an empty POST round-trips for no reason. Defensive guard is cheap; do both.

## Validation Criteria

1. **Template URL chain fixed:** `.claude/templates/seed-db.ts.template:53-58` matches the bug-070 resolution shape (5-step chain with `:3001` default).
2. **Template `seedFixtures` empty-guard added:** `grep -A2 "export async function seedFixtures" .claude/templates/seed-db.ts.template` shows the `Object.keys(fixtures).length === 0` early-return.
3. **All 12 project copies patched** to the same shape — verified by grep:
   ```
   for f in projects/*/apps/web/e2e/helpers/seed-db.ts; do
     grep -L "NEXT_PUBLIC_API_BASE\|Object.keys(fixtures).length === 0" "$f"
   done
   ```
   should produce empty output.
4. **Tier 2 passes on gotribe-event-calendar** — re-running `pnpm exec playwright test e2e/synthesized/ --reporter=json --project=chromium` from `apps/web/` discovers 57+ tests (`stats.expected >= 5`) without `errors[]` populated. Equivalent: `/build-to-spec-verify` produces `flows.failed.length === 0` (synthetic `tooling-pre-flight` flow no longer files).
5. **bug-145 + bug-146 + bug-147 close jointly:** the next operator-side `run-verifier.ts` run on gotribe-event-calendar should produce a meaningfully-smaller bug count (target: ~20-30 from the original 61) once Tier 2 stops cascade-starving Tiers 3+4+5 of valid inputs.

## Attempt Log

### Attempt 1 — 2026-05-22 — combined factory + project patch

Plan filed AS in-progress because the empirical failure was diagnosed inline during the bug-146 validation run on gotribe-event-calendar. Fix applied immediately after plan write.

Will populate full attempt details after patch + re-validation lands.

## Cross-references

- `bug-146-playwright-global-setup-esm-dirname` — sibling cascade-root, fixed first; unmasked bug-147.
- `bug-070-globalsetup-port-resolution-and-env-var-name` — the precedent fix for the same URL chain in `global-setup.ts`. Should have included `seed-db.ts` in its surface but didn't.
- `bug-042-global-setup-baseline-only-seeds-fx-cache` — the bug that introduced the `/test/seed-baseline` pattern + the placeholder `seedFixtures(ctx, {})` block in the template.
- `.claude/templates/seed-db.ts.template` — the file to patch.
- `.claude/templates/playwright-global-setup.ts.template:128` — caller; no patch needed (defensive guard lands in the helper).
- `.claude/rules/testing-policy.md §Strategy-C-test-seed-contract` — canonical contract documenting the three `/test/*` endpoints.
