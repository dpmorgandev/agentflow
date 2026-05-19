---
id: bug-120-builder-omits-types-node-when-api-client-reads-process-env
type: bug
status: draft
author-agent: claude-opus-4-7
created: 2026-05-18
updated: 2026-05-18
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/types-node-api-client
affected-files:
  - .claude/skills/agents/front-end/react-next/SKILL.md
  - .claude/skills/agents/back-end/node-fastify/SKILL.md
  - .claude/templates/ui-kit-eslint-plugin/rules/no-arbitrary-tailwind.js
feature-area: factory/stack-skills
priority: P2
attempt-count: 0
max-attempts: 5
error-message: |
  TS2580: Cannot find name 'process'. Do you need to install type
  definitions for node? Try `npm i --save-dev @types/node` and then add
  'node' to the types field in your tsconfig.
stack-trace: null
---

# bug-120: builder authors api-client that reads process.env without declaring @types/node devDep

## Bug Description

When PM specs a `@repo/api-client` package as a typed fetch wrapper that reads `NEXT_PUBLIC_API_BASE` (or any other env var) from `process.env`, the builder dutifully writes `process.env.NEXT_PUBLIC_API_BASE` in `src/client.ts` but does NOT add `@types/node` to the package's devDeps. TypeScript's typecheck then fails with TS2580 because `process` is unbound without the Node ambient types.

The api-client package's tsconfig.json declares `"types": []` (or inherits a root that does) — neither tsconfig nor the package's deps allow `process` to type-check.

## Reproduction Steps

1. `/new-project sample` with web + api tiers
2. PM produces a feat-bootstrap that includes `@repo/api-client typed fetch wrapper` in its scope
3. Builder authors `packages/api-client/src/client.ts:5` with `process.env.NEXT_PUBLIC_API_BASE` reference
4. Builder writes `packages/api-client/package.json` with `dependencies` only (no devDeps including `@types/node`)
5. Reviewer's typecheck pass:

```
packages/api-client/src/client.ts:5:32 - error TS2580: Cannot find name 'process'.
```

## Error Output

```
[from gotribe-tribe-wizard 2026-05-17 reviewer dispatch on bootstrap-review:]
(1) packages/api-client devDeps missing @types/node → TS2580 on process.env
in src/client.ts:5
```

## Root Cause Analysis

The api-client package is browser-targeted (its consumer is `apps/web/`) but its source code references `process.env` because:

- The api-client needs the API origin URL.
- In Next.js, `NEXT_PUBLIC_*` vars get baked in at build time AND are accessible via `process.env` at module-init time.
- The standard pattern (and what the builder authored) is:
  ```ts
  function getBase(): string {
    return (
      (typeof process !== "undefined" && process.env.NEXT_PUBLIC_API_BASE) || ""
    );
  }
  ```

This pattern requires either:

- `@types/node` in devDeps (provides the `process` ambient type), OR
- `///<reference types="node" />` at the top of the file, OR
- `compilerOptions.types: ["node"]` in the package's tsconfig.json

The builder is following sensible patterns from the Next.js docs but missing the type-deps step. No stack skill currently flags this combination.

Sibling projects (gotribe-member-profile, gotribe-tribe-directory) didn't hit this because their PM specs didn't ship a typed fetch wrapper in api-client. They consumed the API directly from `apps/web/app/*` using inline `fetch()` calls where Next.js's app-router types already include `process`. The hole opens whenever a project ships api-client as a separate workspace package.

## Fix Approach

Add a §Gotcha to BOTH `react-next` (because react-next is the consumer that demands NEXT_PUBLIC_API_BASE) AND `node-fastify` (because node-fastify is the backend that motivates a typed api-client):

```
### Gotcha: @repo/api-client reading process.env requires @types/node

When the project ships a typed @repo/api-client wrapper that reads
NEXT_PUBLIC_* env vars (or any process.env reference), the package MUST
include `@types/node` in devDependencies. Without it, typecheck fails
with TS2580 on the first process reference.

The api-client is browser-context at runtime (Next.js inlines NEXT_PUBLIC_*
at build time) but its source consumes a Node-ambient binding for
type-resolution purposes. There is no narrower type-package that exposes
just `process.env` — @types/node is the canonical fix.

Add to packages/api-client/package.json:
{
  "devDependencies": {
    "@types/node": "^22.0.0"
  }
}
```

Add it to both skills' §Common gotchas section.

Optional defense-in-depth: extend the `validate-consumer.ts` grep to flag `process.env` references in any `packages/*/src/**/*.ts` whose `package.json` lacks `@types/node` in devDeps. This would catch the gap mechanically before reviewer dispatch.

## Attempt Log

(none yet — plan not approved)

## Acceptance Criteria

- [ ] §Gotcha block added to `.claude/skills/agents/front-end/react-next/SKILL.md`
- [ ] §Gotcha block added to `.claude/skills/agents/back-end/node-fastify/SKILL.md`
- [ ] (optional) `validate-consumer.ts` grep extension flags missing @types/node
- [ ] Smoke: brand-new project with api-client wrapping process.env passes reviewer's typecheck on first attempt

## Cross-references

- Empirical motivator: `projects/gotribe-tribe-wizard` 2026-05-17 — reviewer blocker 1 of 3
- bug-119 (per-package tsconfig invariant) — same overall reviewer failure, different blocker
- bug-118 (architect dockerfile gap) — same reviewer failure, different blocker
- Together with bug-118 + bug-119, these 3 bugs are the post-mortem on the gotribe-tribe-wizard 2026-05-17 Mode B halt
