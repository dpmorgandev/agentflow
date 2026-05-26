---
id: bug-146-playwright-global-setup-esm-dirname
type: bug
status: draft
author-agent: human
created: 2026-05-22
updated: 2026-05-22
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/playwright-global-setup-esm-dirname
affected-files:
  - .claude/templates/playwright-global-setup.ts.template
  - projects/gotribe-event-calendar/apps/web/playwright/global-setup.ts
feature-area: verifier
priority: P0
attempt-count: 0
max-attempts: 5
error-message: "ReferenceError: __dirname is not defined"
reproduction-steps: |
  1. In any Strategy C project scaffolded from current factory (e.g. `projects/gotribe-event-calendar/`).
  2. From `apps/web/`, run `pnpm exec playwright test e2e/synthesized/ --reporter=json --project=chromium`.
  3. Playwright loads `playwright.config.ts` → tries to run `globalSetup: "./playwright/global-setup.ts"`.
  4. The module fails to execute because line 43 references `__dirname`, which is undefined in an ESM module (`apps/web/package.json` declares `"type": "module"`).
  5. Result: Playwright JSON reporter emits `{ suites: [], errors: [{ message: "ReferenceError: __dirname is not defined", ... }], stats: { expected: 0, ... } }` — 0 tests run.
  6. The orchestrator's flow runner (`scripts/run-synthesized-flows.mjs`) parses this output and reports `playwright-runner-failed-to-start` → Tier 2 of `/build-to-spec-verify` cascade-fails.
stack-trace: |
  ReferenceError: __dirname is not defined
      at globalSetup (apps/web/playwright/global-setup.ts:43:42)
---

# bug-146-playwright-global-setup-esm-dirname: Playwright globalSetup template uses CommonJS `__dirname` in an ESM module — every Strategy C project's Tier 2 cascade-fails on first verify

## Bug Description

The factory template at `.claude/templates/playwright-global-setup.ts.template` line 44 references raw `__dirname` to locate a sibling `required-baseline.json` signal file:

```ts
const baselineSignalPath = path.join(__dirname, "required-baseline.json");
```

That's a Node CommonJS-ism. Every scaffolded Strategy C project ships `apps/web/package.json` with `"type": "module"`, which makes `apps/web/` ESM-only. In ESM modules, `__dirname` is not defined as a global — it must be derived from `import.meta.url` via the `fileURLToPath` shim.

When Playwright's runtime loads the globalSetup module, evaluation throws `ReferenceError: __dirname is not defined` and the test run aborts before discovering any specs. Playwright's JSON reporter emits a clean `suites: []` + an `errors: []` entry — the runner exits 0, looks healthy at the shell level, but produces zero passing tests.

The orchestrator's flow runner (`scripts/run-synthesized-flows.mjs:307`) sees "0 tests in N milliseconds despite N synthesized specs" and surfaces it as `playwright-runner-failed-to-start` with a misleading remediation suggestion ("Check pnpm exec / browser binary / playwright.config.ts projects[]") — none of which is the actual root cause.

**Cascade effects in `/build-to-spec-verify`** (empirically observed on gotribe-event-calendar 2026-05-22):

- **Tier 2 (synth-flows)**: 0 of 5 flows pass; 1 synthetic `tooling-pre-flight` flow failure filed.
- **Tier 3 (parity)**: ran independently — produced 15 divergences across 4 screens.
- **Tier 4 (perceptual)**: ran on parity's screenshots — produced 38 P0 findings (many likely downstream of "API not exercised because flows never seeded").
- **Tier 5 (walkthrough)**: every `waitForResponse` timed out (10s each); 6 findings emitted on partial screenshots.
- **Bug plans filed**: 61 total. The user diagnosis: probably half of those are downstream symptoms of the cascade-root in Tier 2; clearing the cascade root + re-verifying should sharply reduce the surface area before `/fix-bugs` dispatches.

The "tooling-pre-flight" classification puts this in feat-073's Round 2 (`bugSources: ["visual-parity", "flow-execution-failure"]`), so the rounds-orchestrator WOULD currently treat it as a Round 2 problem — but the bug-fixer agent dispatched against it may struggle because the file class (Playwright config + global-setup) is scaffold-owned per bug-023 + protected per bug-091. See "Open question on dispatch lane" below.

**Expected behavior:** `pnpm exec playwright test e2e/synthesized/` from a freshly-scaffolded Strategy C project discovers and runs all specs successfully; globalSetup loads + executes; Tier 2 of `/build-to-spec-verify` passes 5/5 flows on a green build.

**Actual behavior:** every Strategy C project that uses this template cascade-fails at Tier 2 from the very first verify run. The factory has shipped this template across at least one project (gotribe-event-calendar) that has reached the verifier stage. Other tier-1 Strategy C projects (gotribe-auth-signup, gotribe-member-profile, gotribe-tribe-directory) may have the same latent bug — confirm via grep.

## Precondition for the patch (2026-05-26 empirical learning)

**This patch is only valid when `apps/web/package.json` declares `"type": "module"`.** The factory's react-next stack-skill scaffold ships with this declaration — every project authored from a green-field scaffold has it. BUT during Mode B's tester step, some testers may author custom playwright configs (e.g. the multi-fixture two-persona pattern in `gotribe-tribe-membership`) without realizing the apps/web ESM declaration is load-bearing for downstream tooling.

**Empirical case:** `gotribe-tribe-membership` 2026-05-26 — `apps/web/package.json` does NOT declare `"type": "module"`, so the apps/web tree runs in CJS context. `__dirname` is natively available; the bug-146 ESM shim is unnecessary AND ACTIVELY HARMFUL — the shim's `import.meta.url` reference forces ESM-context evaluation on a CJS file, producing:

```
ReferenceError: exports is not defined in ES module scope
    at apps/web/playwright/global-setup.ts:3:23
```

When applying the patch — manually OR via the cross-project re-stamp script — VERIFY the precondition first:

```bash
grep -E '"type":\s*"module"' apps/web/package.json
```

If the grep returns no match, SKIP the patch on this project (the original `__dirname` reference works natively in CJS context).

Cross-stack consideration: the canonical react-next scaffold should ALWAYS ship `"type": "module"`. A separate hardening bug should check + restore the declaration if a project drops it; that's a related-but-distinct class (bug-153 candidate; defer until empirical evidence repeats).

## Reproduction Steps

1. From any Strategy C project root (e.g. `projects/gotribe-event-calendar/`):

   ```
   cd apps/web
   pnpm exec playwright test e2e/synthesized/ --reporter=json --project=chromium
   ```

2. Observe the JSON reporter output — `errors[0]` contains `ReferenceError: __dirname is not defined`, `stats.expected === 0`.

3. Equivalent — via the verifier:

   ```
   pnpm --filter orchestrator exec tsx scripts/run-verifier.ts "$(pwd)/projects/<name>"
   ```

   `flows.failed[]` contains a single `tooling-pre-flight` flow failure with `primaryCause: "runtime-error"`.

## Error Output

```
{
  "config": { ... },
  "suites": [],
  "errors": [
    {
      "message": "ReferenceError: __dirname is not defined",
      "stack": "ReferenceError: __dirname is not defined\n    at globalSetup (C:\\Development\\ps\\claude\\claude_\\agentflow_phase2\\projects\\gotribe-event-calendar\\apps\\web\\playwright\\global-setup.ts:43:42)",
      "location": {
        "file": "C:\\Development\\...\\apps\\web\\playwright\\global-setup.ts",
        "column": 42,
        "line": 43
      }
    }
  ],
  "stats": {
    "startTime": "2026-05-22T04:51:03.683Z",
    "duration": 7798.96,
    "expected": 0,
    "skipped": 0,
    "unexpected": 0,
    "flaky": 0
  }
}
```

## Root Cause Analysis

**File:** `.claude/templates/playwright-global-setup.ts.template`
**Line:** 44

```ts
const baselineSignalPath = path.join(__dirname, "required-baseline.json");
```

ESM does not define `__dirname` as a global. In a module where the consuming project has `"type": "module"` in its package.json, this identifier resolves to nothing → `ReferenceError` at module load.

**Why this slipped through:** the template was authored against CommonJS conventions (likely copy-pasted from earlier `.cjs` scaffolds) and never tested in the ESM target context the factory actually emits. The template's `.ts.template` extension hides the fact that it consumes module-system semantics. There is no compile step or factory-side smoke that loads scaffolded `global-setup.ts` against `"type": "module"`, so it slipped past every release of the Strategy C wave.

**Downstream amplification** — the orchestrator's `run-synthesized-flows.mjs:307` remediation hint is misleading. It tells the operator (or a dispatched bug-fixer agent) to check three things:

- `pnpm exec playwright --version` — works fine.
- Browser binary at `~/.cache/ms-playwright/` — exists.
- `playwright.config.ts projects[]` — non-empty (has chromium project configured).

None of those is the actual root cause. The agent dispatched against this bug would likely loop attempting irrelevant fixes — eats budget, makes no progress, hits `max-attempts`.

## Fix Approach

**Single template-level fix** — change the template's preamble:

```ts
// Add to the imports block at the top:
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

// Add right after the imports, before the default export:
const __dirname = dirname(fileURLToPath(import.meta.url));
```

After the template is fixed:

1. **Re-stamp** the file across already-shipped Strategy C projects. Affected projects (confirm via grep):
   - `projects/gotribe-event-calendar/apps/web/playwright/global-setup.ts` (confirmed)
   - `projects/gotribe-auth-signup/apps/web/playwright/global-setup.ts` (likely; same scaffold era)
   - `projects/gotribe-member-profile/apps/web/playwright/global-setup.ts` (likely)
   - `projects/gotribe-tribe-directory/apps/web/playwright/global-setup.ts` (likely)
   - Possibly `book-swap` / `finance-track-01` / `reading-log-01` / `reading-log-02` if they shipped this scaffold version (older projects may pre-date the template).
   - Use `grep -l "path.join(__dirname, \"required-baseline.json\")" projects/*/apps/web/playwright/global-setup.ts` to enumerate.

2. **Update the orchestrator's misleading remediation hint** at `scripts/run-synthesized-flows.mjs:307` to include the ESM/`__dirname` failure mode as a hypothesis. The current "Check pnpm exec / browser binary / playwright.config.ts projects[]" hint is now actively misleading for this bug class.

3. **Add a regression test** under `orchestrator/tests/` that exercises the synthesized scaffold output: parses the rendered template + tries to `import()` it from an ESM context, asserts no `ReferenceError`. Closes the detection gap that let this slip past every release.

## Rejected Fixes

- **Rename `global-setup.ts` to `global-setup.cjs`** — Rejected because: forces CommonJS for a single file in an otherwise-ESM tree, then breaks every other `import * as fs from "node:fs"` syntax inside. Two evils to fix one — not worth it.
- **Drop `"type": "module"` from `apps/web/package.json`** — Rejected because: Next.js + the project's stack-skill assumes ESM throughout. Other build artefacts (vitest config, the synthesizer's spec output) consume `import.meta.url` and rely on module-resolution being ESM. Reverting the whole app to CJS is a much larger change than fixing one file's preamble.
- **Use `eval("__dirname")` or similar runtime tricks** — Rejected because: brittle, opaque, and ESLint will flag it. The standard ESM shim is well-understood; use it.
- **Inline `process.cwd()` or hardcode the path** — Rejected because: globalSetup may be invoked from different cwds in CI vs local. The ESM shim derives the dirname from the module's own URL — robust regardless of cwd.

## Validation Criteria

1. **Template fixed:** `grep -n "__dirname" .claude/templates/playwright-global-setup.ts.template` returns matches ONLY in the ESM-shim line (`const __dirname = dirname(fileURLToPath(import.meta.url));`) — no raw `__dirname` reference without a derivation.
2. **Project file fixed in gotribe-event-calendar:** `node -e 'import("./projects/gotribe-event-calendar/apps/web/playwright/global-setup.ts")'` does NOT throw `ReferenceError: __dirname is not defined` (verify via the underlying `node --experimental-strip-types` or by transpiling first; alternatively run `pnpm exec playwright test --list` and confirm 57+ tests discovered).
3. **Tier 2 passes:** Re-run `/build-to-spec-verify` against `gotribe-event-calendar`; the output JSON reports `flows.failed.length === 0` and `flows.passed.length === 5` (or matches the synthesized-spec count).
4. **bug-145 final empirical validation:** the gotribe-event-calendar verifier output should now produce a meaningful net bug count (expect ~20-30 perceptual + walkthrough findings AFTER Tier 2 is unblocked, not the inflated 61 from the cascade-broken run). This is the second empirical anchor point for bug-145's "verifier doc fix works end-to-end" criterion.
5. **Regression test:** new test in `orchestrator/tests/` loads the rendered template + asserts ESM evaluation succeeds. Test passes on the fix branch, fails when reverted to the broken template.
6. **Other projects audited:** `grep -l "path.join(__dirname" projects/*/apps/web/playwright/global-setup.ts` lists either an empty set (all fixed) OR a follow-up bug plan exists per project for the remaining ones.

## Open question on dispatch lane

The Playwright `global-setup.ts` file sits in scaffold-owned territory:

- `bug-023` lists `vitest.config.ts`, `vitest.setup.ts`, `next.config.ts`, `tailwind.config.ts`, `tsconfig.json` as scaffold-owned (tester forbidden paths). The Playwright config + globalSetup live in the same conceptual class but aren't named in bug-023's list; need to confirm whether they're considered scaffold-owned.
- `bug-091`'s `PROTECTED_FILES` manifest (in `orchestrator/src/protected-files.ts`) is consulted by `verifyProtectedFiles` after each per-bug fix-loop dispatch. The Playwright globalSetup is not currently in the manifest.

If a `/fix-bugs` dispatch tries to fix this bug, the bug-fixer agent will edit a scaffolded file under `apps/web/playwright/`. Three possibilities:

1. **It works** — the bug-fixer's "smallest diff" contract applies, adds the 3-line ESM shim, commits, passes `verifyProtectedFiles` (file isn't protected), and the merge cascade picks it up. Most likely path.
2. **It overshoots** — the bug-fixer interprets the failure as the global-setup script being broken and rewrites it from scratch with its own conventions, breaking other invariants (the bug-042 baseline signal pattern). Mitigation: bug-143's PARITY recipe doesn't apply here, but the bug's `errorMessage` is precise enough that the agent should converge on the small fix.
3. **Reviewer blocks** — at the per-feature reviewer stage, the diff touches a scaffold-adjacent file class; the reviewer may flag it as a builder-out-of-lane edit. Unlikely since this is a fix-bugs dispatch, not a builder-Mode-B dispatch.

**Recommendation:** for first attempt, dispatch normally + observe. If it overshoots, add `apps/web/playwright/global-setup.ts` to the `PROTECTED_FILES` content-invariants list with the required substring `import.meta.url` (after the template fix) — that closes the regression door without blocking the initial fix.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `bug-145-verify-skill-skips-llm-tiers` — the verify-skill drift bug whose empirical validation surfaced bug-146. bug-145 already established Tier 4 + 5 fire correctly; bug-146 unblocks the rest of the stack so the validation can show clean numbers.
- `bug-042-global-setup-baseline-only-seeds-fx-cache` (archived) — the bug that added the `required-baseline.json` signal pattern in `global-setup.ts`. The `__dirname` reference at line 44 was added then.
- `bug-091-protected-files-guard` — protected-files mechanism. Open question on whether to extend to `global-setup.ts`.
- `bug-023-scaffold-owned-files` — tester forbidden paths. Adjacent class; not directly applicable to fix-bugs dispatches.
- `.claude/templates/playwright-global-setup.ts.template` — the file to patch.
- `scripts/run-synthesized-flows.mjs:307` — the misleading remediation hint to update.
- `feat-073-rounds-orchestration` — confirms Round 2 (`flow-execution-failure` source) will fix this bug before Tiers 3-5 findings get touched, IF rounds-orchestration is on the live `/fix-bugs` path (per investigation, it defaults ON via `feature-graph.ts:2767-2770`).
