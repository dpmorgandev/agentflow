---
id: bug-152-synth-flows-runner-assumes-chromium-project
type: bug
status: draft
author-agent: human
created: 2026-05-26
updated: 2026-05-26
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/synth-flows-runner-assumes-chromium-project
affected-files:
  - scripts/run-synthesized-flows.mjs
  - .claude/skills/agents/front-end/react-next/SKILL.md
feature-area: verifier
priority: P1
attempt-count: 0
max-attempts: 5
error-message: 'Error: Project(s) "chromium" not found. Available projects: "maya", "dani"'
reproduction-steps: |
  1. Build a Strategy C project with a customized Playwright config that has multiple persona/fixture projects (e.g. `gotribe-tribe-membership` has projects named "maya" + "dani" for its two-fixture E2E pattern).
  2. The synthesizer (`scripts/synthesize-flow-e2e.mjs`) emits specs at `apps/web/e2e/synthesized/flow-{1..N}.spec.ts`.
  3. Run `/build-to-spec-verify <project>` (or `run-verifier.ts`). The orchestrator's Tier 2 invokes `run-synthesized-flows.mjs`, which spawns `pnpm -C apps/web exec playwright test e2e/synthesized/ --reporter=json --project=chromium`.
  4. Playwright errors: `Project(s) "chromium" not found. Available projects: "maya", "dani"`. 0 tests run. Tier 2 cascade-fails as `playwright-runner-failed-to-start`.
stack-trace: null
---

# bug-152-synth-flows-runner-assumes-chromium-project: `scripts/run-synthesized-flows.mjs` hardcodes `--project=chromium`; fails on projects with customized Playwright configs

## Bug Description

`scripts/run-synthesized-flows.mjs` (line ~524, in `runPlaywright`) hardcodes `--project=chromium` when spawning Playwright. The default Playwright config shipped by the react-next stack skill has a `projects: [{ name: "chromium", ... }]` entry, so the assumption holds for green-field projects. But projects with customized Playwright configs — typically multi-fixture / multi-persona E2E patterns — drop the `chromium` project in favor of named-persona projects. The runner then aborts with `Project(s) "chromium" not found. Available projects: "maya", "dani"`, reports 0 tests run, and the orchestrator cascade-fails Tier 2 as `playwright-runner-failed-to-start` / `runtime-error: tooling-pre-flight`.

There are **two paired defects**:

### Defect A — `--project=chromium` is a load-bearing assumption (factory-side)

The runner has no fallback when the chromium project is absent. The error message it prints (`Common causes: webServer port collision / pnpm exec / browser install / globalSetup ESM`) is misleading — none of those are the actual cause when the issue is project-name mismatch. (NB: the bug-146 remediation hint I added in commit `2435e27` lists ESM `__dirname` as hypothesis (a) — also a red herring for this class.)

### Defect B — customized projects[] may not cover `e2e/synthesized/**` (stack-skill-side)

Even if Defect A is fixed by detecting available projects + falling back to the first one (e.g. `maya`), the testMatch on `maya` (`/flow-[13456]-.*\.spec\.ts/`) doesn't match the synthesizer's naming convention (`flow-1.spec.ts` — no trailing hyphen). The synthesized specs would still be filtered out → 0 tests run → cascade-fail surfaces with a different error shape (no error, just empty test discovery).

The structural fix is at the stack-skill level: when a project customizes `projects[]` beyond the default `chromium`, the customization MUST preserve a catch-all project whose `testMatch` includes `apps/web/e2e/synthesized/**`. This contract isn't documented anywhere in the react-next stack skill today.

**Empirical case:** `gotribe-tribe-membership` 2026-05-26 — Round-1 verifier produced `playwright reporter stdout empty; stderr=Error: Project(s) "chromium" not found. Available projects: "maya", "dani"`. The two-fixture playwright.config.ts was authored by the tester during Mode B (`3225f91 tester: playwright-config-two-fixture, flow-{1..6}-...`) — it replaced the default chromium project entirely with persona-named projects.

**Expected behavior:**

- (A) Runner detects available projects + falls back gracefully when `chromium` is absent (uses first project, OR omits `--project` flag).
- (B) When the project's playwright config has customized projects[], a stack-skill rule guarantees synthesized specs are still discoverable.

**Actual behavior:**

- Hardcoded `--project=chromium` → cascade-fail with misleading remediation hint.

## Reproduction Steps

1. Build a Strategy C project with a custom playwright.config.ts that defines `projects: [...]` without a "chromium" entry (e.g. multi-persona two-fixture pattern; see `projects/gotribe-tribe-membership/apps/web/playwright.config.ts` for the canonical broken case).
2. Synthesize flows: orchestrator's `scripts/synthesize-flow-e2e.mjs` produces `apps/web/e2e/synthesized/flow-{1..N}.spec.ts`.
3. Run `/build-to-spec-verify <project> --round=1` (or full).
4. Inspect output `warnings[]`: shows `flow-execution: playwright reporter stdout empty; stderr=Error: Project(s) "chromium" not found. Available projects: ...`.
5. `flows.failed[]` contains a `tooling-pre-flight` synthetic entry with `primaryCause: "runtime-error"`.

## Error Output

```
[flow-execution warning #4]
playwright reporter stdout empty; stderr=Error: Project(s) "chromium" not found. Available projects: "maya", "dani"
    at Object.filterProjects (.../node_modules/.pnpm/playwright@1.60.0/.../filterProjects.ts:30)
    at _Command.<anonymous> (.../playwright/lib/program.js:...)

[flow-execution warning #5 — improved per bug-146]
runner returned 0 tests in 1564ms despite 6 synthesized spec(s) — Playwright likely failed to start. Common causes: (a) globalSetup ESM evaluation error — e.g. raw `__dirname` reference in an ESM module (bug-146); ...
```

## Root Cause Analysis

**File:** `scripts/run-synthesized-flows.mjs` — `runPlaywright` function (~line 524):

```js
const child = spawnFn(
  cmd,
  [
    "-C", "apps/web",
    "exec", "playwright", "test", "e2e/synthesized/",
    "--reporter=json",
    `--project=${browser}`,  // <— browser defaults to "chromium"
  ],
  { ... },
);
```

The `browser` arg has a default of `"chromium"` at the function signature. No detection logic + no fallback. When Playwright's project filter doesn't find the named project, it exits with stderr (NOT stdout, which the runner parses for JSON), and the runner sees `stdout: ""` → JSON parse fails → returns `{ ok: true, flows: { passed: [], failed: [], skipped: [] }, warnings: [...] }` → orchestrator interprets as "0 tests, suspiciously short" → fires `runnerFailedToStart`.

**Compounding (Defect B):** even if the runner picks a valid project, the project's `testMatch` may not include `apps/web/e2e/synthesized/**`. gotribe-tribe-membership's example:

```ts
projects: [
  { name: "maya", testMatch: /flow-[13456]-.*\.spec\.ts/, ... },
  { name: "dani", testMatch: /flow-2-.*\.spec\.ts/, ... },
],
```

Neither regex matches the synthesizer's emit pattern (`flow-1.spec.ts` lacks the required trailing hyphen).

## Fix Approach

**Two-part fix. Both ship together; either alone is incomplete.**

### Part A — defensive project detection in run-synthesized-flows.mjs (~30 LOC)

Before the spawn, run a pre-flight `playwright test --list --reporter=json` (cheap; ~500ms-1s) to discover available projects. Then:

```js
async function detectAvailableProject(spawnSyncFn, projectDir, preferred) {
  // Pre-flight: ask Playwright what projects are configured
  const res = spawnSyncFn(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    [
      "-C",
      "apps/web",
      "exec",
      "playwright",
      "test",
      "--list",
      "--reporter=json",
    ],
    { cwd: projectDir, encoding: "utf8", shell: process.platform === "win32" },
  );
  if (res.status !== 0 && res.stdout) {
    // Even on non-zero exit, Playwright emits project metadata in stdout.
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const projects = parsed.config?.projects ?? [];
    const names = projects
      .map((p) => p.name)
      .filter((n) => typeof n === "string");
    if (names.length === 0) return { project: null, allProjects: [] };
    if (names.includes(preferred))
      return { project: preferred, allProjects: names };
    return { project: names[0], allProjects: names };
  } catch {
    return { project: null, allProjects: [] };
  }
}
```

Then in `runPlaywright`, replace the hardcoded `--project=${browser}` with the detected project; OMIT the flag entirely when detection fails (Playwright defaults to running all projects).

Also emit a clear warning when detection differs from the preferred:

```
flow-execution: playwright projects[] doesn't contain "chromium"; using first available project "maya" instead. If the synthesized specs don't run, the project's testMatch likely doesn't cover apps/web/e2e/synthesized/** — see bug-152 Part B.
```

### Part B — stack-skill rule for multi-fixture playwright configs

Update `.claude/skills/agents/front-end/react-next/SKILL.md` §Testing to document:

> When customizing `apps/web/playwright.config.ts` beyond the default single-project shape (e.g. multi-persona two-fixture pattern with `projects: [{ name: "maya", ... }, { name: "dani", ... }]`), the customization MUST preserve a CATCH-ALL project that covers synthesized specs. Pattern:
>
> ```ts
> projects: [
>   // Persona-specific projects with their own storageState + testMatch
>   { name: "maya", ..., testMatch: /flow-[13456]-.*\.spec\.ts/ },
>   { name: "dani", ..., testMatch: /flow-2-.*\.spec\.ts/ },
>   // Catch-all for synthesized verifier flows (Tier 2 of /build-to-spec-verify).
>   // Without this, run-synthesized-flows.mjs can't discover the synth specs
>   // (per bug-152). Name "chromium" preserved for the factory runner's
>   // preferred-name probe.
>   {
>     name: "chromium",
>     use: { ...devices["Desktop Chrome"] },
>     testMatch: /synthesized\/flow-\d+\.spec\.ts$/,
>   },
> ],
> ```

Also extend `.claude/agents/tester.md` with the same rule (so the tester knows to preserve the catch-all when authoring two-fixture configs).

### Part C — project-side recovery (defer; not orchestrator-blocking)

`gotribe-tribe-membership/apps/web/playwright.config.ts` (and any other affected projects) needs the catch-all project added. This is a project-side hand patch (or a /fix-bugs dispatch once bug-152 Part A lands, since the runner would then emit a clear-enough hint for an agent to act on it).

## Rejected Fixes

- **Just remove `--project=chromium` from the runner** (always run all projects) — Rejected because: in multi-project configs, running ALL projects means the synthesized specs run under EACH project's storageState. Synthesized specs are persona-agnostic — running them under maya's auth context produces irrelevant test failures (mid-spec auth state). Pick ONE catch-all project, not all of them.
- **Hardcode a fallback list (`chromium`, `default`, first)** — Rejected because: still hardcodes assumptions. Detection-via-`--list` works universally.
- **Change the synthesizer to emit specs into a folder matching custom testMatch patterns** — Rejected because: requires the synthesizer to KNOW about each project's testMatch + reverse-engineer a matching path. Brittle. Better to fix the catch-all contract at the stack-skill level.
- **Auto-rewrite the project's playwright.config.ts during verify** — Rejected because: silently mutates project-owned files. Operator surprise + reversibility issues. Document the contract instead; let the tester own the config.

## Validation Criteria

1. **Part A unit test:** mock spawn that returns Playwright `--list` JSON with `projects: [{name: "maya"}, {name: "dani"}]` → `detectAvailableProject(..., "chromium")` returns `{project: "maya", allProjects: ["maya", "dani"]}`.
2. **Part A unit test:** mock returns JSON with `projects: [{name: "chromium"}]` → returns `{project: "chromium", ...}`.
3. **Part A unit test:** mock returns invalid JSON (parsing failure) → returns `{project: null, allProjects: []}`; runPlaywright then omits the `--project` flag.
4. **Empirical re-test on gotribe-tribe-membership** (after Part A lands + Part C project-side catch-all added to playwright.config.ts) — `pnpm exec playwright test --list` from `apps/web/` should report "chromium" in the available projects + the synthesizer's `synthesized/flow-{1..N}.spec.ts` should be discoverable.
5. **Empirical re-test on gotribe-tribe-membership** (Part A alone, no project-side change) — `/build-to-spec-verify --round=1` succeeds at picking `maya` as the fallback project. The warning shape now says `using first available project "maya"` instead of `Project(s) "chromium" not found`. Tier 2 may still report 0 tests (due to testMatch) but with an actionable warning instead of a misleading remediation hint.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `plans/active/bug-146-playwright-global-setup-esm-dirname.md` — sibling cascade-root bug (Tier 2 starvation via ESM `__dirname`). bug-146 + bug-147 + bug-152 form a triad of "Tier 2 fails for misleading-shape reasons" bugs surfaced by gotribe-tribe-membership + gotribe-event-calendar's first verifier runs.
- `plans/active/bug-147-seed-db-helper-url-and-empty-payload.md` — sibling. Same Tier 2 cascade-root class.
- `plans/active/bug-148-entry-verify-bypasses-round-gate.md` — sibling structural bug. Validated alongside bug-152 on gotribe-tribe-membership Round-1 run: the parity gate skipped correctly (bug-148 working), but Tier 2 still cascade-failed (bug-152 unresolved).
- `scripts/run-synthesized-flows.mjs:524` — primary fix site (Part A).
- `.claude/skills/agents/front-end/react-next/SKILL.md §Testing` — secondary fix site (Part B).
- `.claude/agents/tester.md` — tertiary fix site (Part B mirror for the agent that authors customized playwright configs).
- `projects/gotribe-tribe-membership/apps/web/playwright.config.ts` — empirical broken case; primary candidate for Part C project-side recovery.
