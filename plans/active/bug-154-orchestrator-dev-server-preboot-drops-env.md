---
id: bug-154-orchestrator-dev-server-preboot-drops-env
type: bug
status: in-progress
author-agent: human
created: 2026-05-26
updated: 2026-05-26
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/orchestrator-dev-server-preboot-drops-env
affected-files:
  - orchestrator/src/dev-server.ts
  - orchestrator/tests/dev-server.test.ts
feature-area: verifier
priority: P1
attempt-count: 1
max-attempts: 5
error-message: "ERROR: DATABASE_URL is required"
reproduction-steps: |
  1. Bootstrap a Strategy C / Strategy D project (real DB backend). Project's `apps/api/.env` declares `DATABASE_URL=postgresql://...`.
  2. `pnpm install` at project root.
  3. Run `/build-to-spec-verify <project> --round=1` (or full).
  4. Orchestrator's `spawnBackendDevServer` (in `orchestrator/src/dev-server.ts:316`) calls `buildBackendSpawnEnv(process.env, port)` — which does NOT load any .env file. Only spreads process.env.
  5. process.env doesn't have DATABASE_URL (the operator hasn't pre-loaded it via `scripts/dev.mjs` or shell-export).
  6. Spawned API process: `ERROR: DATABASE_URL is required` → exits 1.
  7. Verifier waits 180s for /health → never binds → reports `dev-server-not-responding`.
stack-trace: |
  ERROR: DATABASE_URL is required
      at apps/api/src/server.ts:6
---

# bug-154-orchestrator-dev-server-preboot-drops-env: orchestrator's `spawnBackendDevServer` doesn't load `.env` files before spawning — backend exits on missing DATABASE_URL

## Bug Description

`orchestrator/src/dev-server.ts::buildBackendSpawnEnv` (line 317 in current state, pre-bug-154) builds the spawn env by spreading `process.env` plus a handful of test-mode keys (DATABASE_PATH, LOG_LEVEL, ENABLE_TEST_SEED, PORT). It does NOT load the project's `.env` / `apps/api/.env` files.

For projects that wire their backend env via `.env` files (Strategy C real-DB projects — gotribe-tribe-membership, gotribe-event-calendar, finance-track-01, book-swap, etc.), the spawned `pnpm --filter @repo/api dev` process inherits orchestrator's process.env — which doesn't have `DATABASE_URL`. The backend's startup script (`apps/api/src/server.ts` for node-fastify; `apps/api/src/api/main.py` for python-fastapi) checks for the env var + exits when absent.

The verifier then waits 180s for `/health` to respond → reports `dev-server-not-responding` → Tier 0 cascade-fail.

**Empirical case:** `gotribe-tribe-membership` 2026-05-26. After bug-152 unblocked Playwright project filtering, the next-layer cascade-root was DATABASE_URL absence. Operator-side recovery required running `node scripts/dev.mjs` manually first (which DOES load .env files via dotenv-flow); the verifier then detected the live server via bug-071's pre-boot reuse path. Without the manual step, the verifier's auto-spawn hits the cascade.

**Expected:** orchestrator's auto-spawn reads the project's `.env` files (same precedence as `scripts/dev.mjs`) + propagates them into the spawn env. The backend boots correctly without operator intervention.

**Actual:** orchestrator spawns the backend with a bare env (just process.env + hardcoded test-mode defaults). Real-DB projects' DATABASE_URL is unset → backend exits → 180s timeout → cascade-fail.

## Reproduction Steps

1. Project with real-DB backend (Postgres connection via DATABASE_URL).
2. `apps/api/.env` declares `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/<dbname>`.
3. Run verifier from clean orchestrator process env (no DATABASE_URL exported by the operator's shell).
4. Inspect verifier output `warnings[]`: contains `dev-server pre-boot failed: backend (node-fastify) did not respond on http://localhost:3001/health within 180000ms`.

## Error Output

From verifier output:

```
warnings[1]: "dev-server pre-boot failed: backend (node-fastify) did not respond on http://localhost:3001/health within 180000ms. Resolved spawn: `pnpm.cmd --filter @repo/api dev` from `<projectDir>`. Resolved port: 3001 ..."
```

From the spawned-but-quickly-dying API child process (captured via stderr tail):

```
ERROR: DATABASE_URL is required
```

## Root Cause Analysis

**File:** `orchestrator/src/dev-server.ts` — `buildBackendSpawnEnv` (line 317-329 pre-bug-154).

Pre-bug-154 implementation:

```ts
export function buildBackendSpawnEnv(
  parentEnv: NodeJS.ProcessEnv,
  port: number,
): NodeJS.ProcessEnv {
  return {
    DATABASE_PATH: "./data/finance-track-test.db",
    LOG_LEVEL: "warn",
    ...parentEnv,
    ENABLE_TEST_SEED: "1",
    PORT: String(port),
  };
}
```

The hardcoded `DATABASE_PATH` is a finance-track-01 SQLite holdover (pre-Postgres era). For Postgres-backed projects, the api expects `DATABASE_URL`, not `DATABASE_PATH`. `parentEnv` is the orchestrator's process.env which doesn't have it.

**Why it slipped past:** earlier projects (finance-track-01, book-swap pre-builds) used SQLite + the hardcoded DATABASE*PATH worked. When Postgres-backed projects became the norm (gotribe-* series, reading-log-\_), the orchestrator's spawn env-building wasn't updated. The cascade was masked by:

- Operators routinely running `node scripts/dev.mjs` manually before invoking the verifier (the gotribe-event-calendar workflow earlier this session followed this pattern).
- The bug-071 pre-boot-reuse fix: when an existing dev server is detected, the orchestrator's spawn is skipped → bug-154 doesn't fire.

The bug surfaces empirically only when:

1. No existing dev server is running (cold-start)
2. The project uses a real-DB backend that reads DATABASE_URL from `.env`
3. The operator hasn't pre-exported DATABASE_URL into their shell

## Fix Approach (SHIPPED 2026-05-26)

**Three-part fix shipped in commit-pending state:**

### Part A — add `parseDotenvFile` helper

Pure function. Reads `<absPath>`. Returns `Record<string, string>` of parsed key/value pairs. Supports:

- `KEY=value` lines
- Surrounding `"..."` or `'...'` quote-stripping
- `#`-prefixed lines + blank lines ignored
- ` #` inline-comment trimming on unquoted values
- Returns `{}` on missing file

Multi-line values + escape sequences are out-of-scope (factory's `.env` files don't use them).

### Part B — add `loadProjectDotenv` helper

Convenience wrapper that loads the canonical precedence chain for a project:

1. `<projectDir>/.env` (workspace-root defaults)
2. `<projectDir>/apps/api/.env` (api-specific)
3. `<projectDir>/apps/api/.env.local` (operator overrides; gitignored)

Returns a flat object suitable for env-spreading.

### Part C — extend `buildBackendSpawnEnv` + caller

Add optional `projectDir` param. When provided, calls `loadProjectDotenv` + spreads BEFORE `parentEnv` (so operator shell overrides still win). New precedence order:

```
1. hardcoded defaults (DATABASE_PATH / LOG_LEVEL — for SQLite fallback projects)
2. loaded .env files (bug-154 — NEW)
3. parentEnv (operator shell + ambient)
4. pinned (ENABLE_TEST_SEED, PORT — always win)
```

`spawnBackendDevServer` call site at `dev-server.ts:359` updated to pass `projectDir` as the 3rd arg.

## Rejected Fixes

- **Route through scripts/dev.mjs** — Rejected because: introduces a runtime dependency on the project's `scripts/dev.mjs` shape. Different stacks (node-fastify, python-fastapi, expo) may have different dev.mjs invocations. Direct env-loading is stack-agnostic.
- **Add `dotenv` package as orchestrator dep** — Rejected because: orchestrator already has zero external runtime deps for env-parsing; the parser is ~15 LOC. Adding `dotenv` for one helper is bloat. Stick with a minimal in-orchestrator parser.
- **Use Node's `--env-file` CLI flag** (added in Node 20.6) — Rejected because: requires passing the flag at spawn-time + only supports one file (no precedence chain). The 3-file precedence (project / api / api-local) is the canonical pattern; replicating it via multiple `--env-file` flags adds complexity.
- **Mandate operators pre-export env via shell** — Rejected because: the verifier's job is to be autonomous. Requiring per-project shell-export breaks the "run verifier on any project from clean state" contract.

## Validation Criteria

1. **parseDotenvFile unit tests:** missing file → {}; basic KEY=value; quoted values; comment lines; inline comments; multi-line file with mixed shapes. (4-5 tests.)
2. **loadProjectDotenv precedence test:** project-root `.env` defines KEY=A; `apps/api/.env` defines KEY=B → result has KEY=B (later wins). (2-3 tests covering each precedence level.)
3. **buildBackendSpawnEnv with projectDir test:** project has `apps/api/.env` with `DATABASE_URL=postgresql://...` → result has DATABASE_URL set. (1-2 tests.)
4. **Empirical re-validate on gotribe-tribe-membership:** kill any running dev server. `rm -rf .next`. Run verifier WITHOUT pre-starting dev.mjs. Confirm: backend boots auto-spawned by the orchestrator + binds /health within timeout + Tier 0 doesn't cascade-fail.

## Attempt Log

### Attempt 1 — 2026-05-26 — shipped

Added `parseDotenvFile`, `loadProjectDotenv`, extended `buildBackendSpawnEnv` signature + call site. Regression tests TBD in the same commit.

Manual workaround for gotribe-tribe-membership empirical case (running `node scripts/dev.mjs` first) still works but is no longer necessary after this lands.

## Cross-references

- `plans/active/bug-146-playwright-global-setup-esm-dirname.md` — sibling cascade-root from same project. bug-146 unblocked globalSetup; bug-152 unblocked Playwright project filtering; bug-153 unblocked bcrypt native binding; bug-154 unblocks DATABASE_URL propagation. Together they form the gotribe-tribe-membership "first-verifier-run unblock" sequence.
- `plans/active/bug-152-synth-flows-runner-assumes-chromium-project.md` — sibling.
- `plans/active/bug-153-pnpm-onlybuiltdependencies-missing-from-scaffold.md` — sibling.
- `orchestrator/src/dev-server.ts:240-280` (post-bug-154 line numbers) — primary fix site.
- `scripts/dev.mjs` (in each project) — the canonical env-loading script the orchestrator's spawn should match in behavior.
- `bug-033` (factory-wide, archived) — `scripts/dev.mjs` env propagation; the architectural precedent for env loading. bug-154 brings the verifier's spawn into the same contract.
