---
id: bug-153-pnpm-onlybuiltdependencies-missing-from-scaffold
type: bug
status: draft
author-agent: human
created: 2026-05-26
updated: 2026-05-26
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/pnpm-onlybuiltdependencies-scaffold
affected-files:
  - scaffolding/12-026-turborepo-scaffold.md
  - .claude/skills/new-project/SKILL.md
feature-area: scaffold
priority: P1
attempt-count: 0
max-attempts: 5
error-message: "Cannot find module '...bcrypt_lib.node'"
reproduction-steps: |
  1. Bootstrap a new project via `/new-project` that uses bcrypt (or any package with native build scripts — esbuild, sharp, etc.).
  2. Run `pnpm install` at project root.
  3. pnpm v10 emits a warning: `Ignored build scripts: bcrypt@5.1.1, esbuild@0.21.5, sharp@0.33.5. Run "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.`
  4. Native bindings (e.g. `bcrypt_lib.node`) are NOT compiled.
  5. Backend dev server crashes on first import: `Cannot find module '...bcrypt/lib/binding/napi-v3/bcrypt_lib.node'`.
  6. Tier 0 of `/build-to-spec-verify` cascade-fails (dev-server-not-responding).
stack-trace: |
  Error: Cannot find module 'C:\...\node_modules\.pnpm\bcrypt@5.1.1\node_modules\bcrypt\lib\binding\napi-v3\bcrypt_lib.node'
      at node:internal/modules/cjs/loader:1365:15
      at C:\...\bcrypt\bcrypt.js
---

# bug-153-pnpm-onlybuiltdependencies-missing-from-scaffold: pnpm v10 ignores native build scripts; factory scaffold doesn't opt-in via `pnpm.onlyBuiltDependencies`

## Bug Description

`pnpm` v10 (2026 release line) disables postinstall scripts for transitively-installed packages by default — a security hardening change. Packages that ship native bindings via `node-gyp`-style postinstall (bcrypt, esbuild, sharp, bufferutil, etc.) DON'T get their bindings compiled. When the app imports those packages at runtime, node throws `Cannot find module '<pkg>_lib.node'`.

The opt-in mechanism is `pnpm.onlyBuiltDependencies` in the root `package.json`:

```json
"pnpm": {
  "onlyBuiltDependencies": ["bcrypt", "esbuild", "sharp"]
}
```

The factory's root `package.json` scaffold (per `scaffolding/12-026-turborepo-scaffold.md`) does NOT include this field. Every project that depends on a package with native postinstall scripts cascade-fails at first dev-server boot.

**Empirical case:** `gotribe-tribe-membership` 2026-05-26 — Round-1 verifier on this project for the first time post bug-152 fixes. Backend dev server (Fastify with bcrypt for password hashing) crashed at startup:

```
Error: Cannot find module 'C:\...\bcrypt@5.1.1\node_modules\bcrypt\lib\binding\napi-v3\bcrypt_lib.node'
```

Cascade-fail at Tier 0 (dev-server pre-boot). Verifier reports `dev-server-not-responding` after 180s timeout. Recovery: `npm rebuild bcrypt` (npm honors postinstall by default; pnpm doesn't).

**Expected:** factory scaffold ships with `pnpm.onlyBuiltDependencies` declaring at least the common-case packages (bcrypt, esbuild, sharp). `pnpm install` compiles their bindings automatically; no operator intervention needed.

**Actual:** `pnpm install` silently skips the build scripts; operator gets a low-prominence warning + the next `pnpm dev` crashes mysteriously at runtime.

## Reproduction Steps

1. Take any pre-pnpm-v10 project that uses bcrypt OR esbuild OR sharp.
2. Delete `node_modules`.
3. `pnpm install`. Observe the trailing "Ignored build scripts" warning.
4. `pnpm --filter @repo/api dev` (or equivalent). Observe `Cannot find module '*_lib.node'` crash.

## Error Output

```
Done in 19.9s using pnpm v10.27.0
╭ Warning ─────────────────────────────────────────────────────────────────────╮
│ Ignored build scripts: bcrypt@5.1.1, esbuild@0.18.20, esbuild@0.19.12,       │
│ esbuild@0.21.5, esbuild@0.25.12, esbuild@0.28.0, sharp@0.33.5.               │
│ Run "pnpm approve-builds" to pick which dependencies should be allowed       │
│ to run scripts.                                                              │
╰──────────────────────────────────────────────────────────────────────────────╯
```

…and at runtime:

```
node:internal/modules/cjs/loader:1365
Error: Cannot find module 'C:\Development\...\bcrypt@5.1.1\node_modules\bcrypt\lib\binding\napi-v3\bcrypt_lib.node'
```

## Root Cause Analysis

**File:** `scaffolding/12-026-turborepo-scaffold.md` — the canonical document driving root `package.json` shape at `/new-project` time.

The doc enumerates root files (line 27: `package.json — workspace root with scripts`) but never specifies the `pnpm` field. `/new-project` task 018b emits a minimal root package.json with just `name`, `private`, `version`, `type`, `scripts`, `devDependencies` — no `pnpm.onlyBuiltDependencies`.

When pnpm v10 (released earlier in 2026) shipped with the build-script-disabled-by-default change, this scaffold became latently broken for every project that uses a native-postinstall dependency.

**Why it slipped past:**

- pnpm v9 (and earlier) honored postinstall scripts by default — the scaffold was correct for that era.
- pnpm v10's release notes called this out as a breaking change, but the factory didn't audit affected scaffolds.
- The warning is buried in install output; operators routinely ignore it.
- The runtime crash points at a node_modules path that LOOKS like a pnpm internal issue rather than a config-missing-from-root issue.

**Common affected packages** (extracted from `gotribe-tribe-membership`'s pnpm warning):

- `bcrypt` — used by auth-bearing projects (this project, gotribe-auth-signup)
- `esbuild` — used transitively by vitest, drizzle-kit, tsx; many versions installed
- `sharp` — image processing, optional Next.js dep

## Fix Approach

**Two-part fix:**

### Part A — update `scaffolding/12-026-turborepo-scaffold.md`

Add a new sub-section under "Root Files" (line 27) specifying the `pnpm` field:

```
- `package.json` — workspace root with scripts AND `pnpm.onlyBuiltDependencies`
```

And a new block immediately after `turbo.json`:

```markdown
### Root `package.json` — `pnpm.onlyBuiltDependencies`

Root package.json MUST include the opt-in list for native postinstall scripts (pnpm v10+ default-disables them):

\`\`\`json
{
"name": "<project-slug>",
...
"pnpm": {
"onlyBuiltDependencies": [
"bcrypt",
"esbuild",
"sharp",
"bufferutil",
"utf-8-validate"
]
}
}
\`\`\`

Adding a package here whitelists its postinstall scripts to run during `pnpm install`. Without this, runtime imports fail with `Cannot find module '*_lib.node'` (per bug-153 empirical case on gotribe-tribe-membership 2026-05-26).

The list above covers the most common natively-built packages. Architect / builder agents that introduce a new native-postinstall dep MUST add it here in the same commit.
```

### Part B — update `.claude/skills/new-project/SKILL.md`

`/new-project` skill's root-package.json-emission step needs to include the `pnpm` field. The exact line depends on how /new-project authors the root package.json today — locate via `grep -n "name.*<project-slug>" .claude/skills/new-project/SKILL.md` and inject the `pnpm` field alongside the standard fields.

### Part C — project-side recovery for existing affected projects

The 12 projects under `projects/` that already shipped without the field need a hand-patch:

```bash
# For each affected project:
node -e '
const fs = require("fs");
const p = "projects/<name>/package.json";
const j = JSON.parse(fs.readFileSync(p, "utf8"));
j.pnpm = j.pnpm ?? {};
j.pnpm.onlyBuiltDependencies = ["bcrypt", "esbuild", "sharp", "bufferutil", "utf-8-validate"];
fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
'
```

After patching, `pnpm install` re-runs build scripts for the listed packages. Idempotent.

**Empirical scope check** (which projects need Part C):

```bash
for f in projects/*/package.json; do
  grep -L "onlyBuiltDependencies" "$f"
done
```

Returns the affected list. Likely all 12 Strategy C + Strategy D projects.

## Rejected Fixes

- **Pin pnpm v9 in the factory** — Rejected because: pnpm v10 has other improvements (better hoisting heuristics, faster install with the v3 store, security fixes); downgrading to dodge one breaking change accumulates tech debt.
- **Move bcrypt from native to a pure-JS impl (e.g. `bcryptjs`)** — Rejected because: bcryptjs is 50-100× slower; the factory's auth-bearing projects (gotribe-auth-signup, gotribe-tribe-membership) genuinely need bcrypt's native speed. Architectural change to dodge a config gap.
- **`pnpm approve-builds` as an interactive operator step in /new-project** — Rejected because: interactive prompts break the autonomous Mode B pipeline. Declarative `pnpm.onlyBuiltDependencies` in package.json achieves the same effect without operator interaction.
- **Add `postinstall: "npm rebuild"` to root package.json** — Rejected because: also requires operator action OR breaks the audit trail (npm + pnpm side-by-side in the same monorepo is messy). Use pnpm's native mechanism.

## Validation Criteria

1. **Scaffold spec updated:** `grep "onlyBuiltDependencies" scaffolding/12-026-turborepo-scaffold.md` returns at least one match (the new block).
2. **New-project skill updated:** `grep "onlyBuiltDependencies" .claude/skills/new-project/SKILL.md` returns at least one match.
3. **All 12 projects patched** (Part C): `for f in projects/*/package.json; do grep -L "onlyBuiltDependencies" "$f"; done` produces empty output.
4. **Empirical re-validate on gotribe-tribe-membership** (already done manually via `npm rebuild bcrypt`): after Part C lands, `rm -rf node_modules && pnpm install` rebuilds the bcrypt native binding automatically. Confirmed by `find node_modules -name "bcrypt_lib.node"` returning a match.
5. **No regression in green-field projects:** fresh `/new-project` bootstrap → `pnpm install` → no "Ignored build scripts" warning for the whitelisted packages.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `plans/active/bug-146-playwright-global-setup-esm-dirname.md` — sibling cascade-root bug (Tier 2 starvation via globalSetup). Surfaced first on gotribe-event-calendar; bug-153 surfaced AFTER bug-146 fix on gotribe-tribe-membership unblocked the cascade.
- `plans/active/bug-147-seed-db-helper-url-and-empty-payload.md` — sibling Tier-2 cascade-root.
- `plans/active/bug-152-synth-flows-runner-assumes-chromium-project.md` — sibling. Same gotribe-tribe-membership empirical run surfaced bug-153 after bug-152 unblocked Playwright spec discovery.
- `scaffolding/12-026-turborepo-scaffold.md` — primary doc fix site.
- `.claude/skills/new-project/SKILL.md` — primary skill fix site.
- `projects/*/package.json` — affected scope.
- pnpm v10 release notes (external) — the breaking change that triggered this bug class.
