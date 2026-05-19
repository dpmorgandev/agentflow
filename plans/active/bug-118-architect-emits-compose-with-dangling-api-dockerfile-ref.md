---
id: bug-118-architect-emits-compose-with-dangling-api-dockerfile-ref
type: bug
status: draft
author-agent: claude-opus-4-7
created: 2026-05-18
updated: 2026-05-18
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/architect-dockerfile-ref
affected-files:
  - .claude/skills/architect/SKILL.md
  - .claude/templates/dev-multi-tier-node-fastify.mjs.template
feature-area: factory/architect
priority: P1
attempt-count: 0
max-attempts: 5
error-message: |
  docker-compose api build fails — api never boots on 3001
stack-trace: null
---

# bug-118: architect emits docker-compose.yml with dangling apps/api/Dockerfile reference

## Bug Description

The `/architect` skill step 11 emits `docker-compose.yml` containing:

```yaml
services:
  api:
    build:
      context: ./apps/api
      dockerfile: Dockerfile
```

…but never authors `apps/api/Dockerfile`. The reference is dangling on every fresh project. When a reviewer / builder attempts `docker-compose up api` to verify the boot-on-3001 invariant, it fails with `failed to read dockerfile: open apps/api/Dockerfile: no such file or directory`.

## Reproduction Steps

1. `/new-project sample`
2. Complete Mode A through `/architect` (uses any Strategy-C / node-fastify stack)
3. Open `docker-compose.yml` — confirm `api.build.dockerfile: Dockerfile` line present
4. `ls apps/api/Dockerfile` → ENOENT
5. `docker-compose up api` → fails at build step

## Error Output

```
[fastest empirical observation from gotribe-tribe-tribe-wizard 2026-05-17:]
apps/api/Dockerfile absent → docker-compose api build fails, api never boots on 3001
```

(Captured by reviewer on `feat-bootstrap` task `bootstrap-review` after 2 retries.)

## Root Cause Analysis

`.claude/skills/architect/SKILL.md` step 11 emits the compose file inline, including the api service definition with the `dockerfile: Dockerfile` line. The skill body does NOT include a step that authors `apps/api/Dockerfile`. There is no `.claude/templates/Dockerfile-fastify.template` (or equivalent) for the architect to copy.

Sibling projects (gotribe-member-profile, gotribe-tribe-directory) didn't trip this because:

- Their reviewers verified only "docker-compose Postgres healthy on 5433" (the literal PM-spec line), never attempting `compose up api`.
- Local dev uses `node scripts/dev.mjs` which runs apps/api directly via `pnpm dev` (NOT via container), so the missing Dockerfile is never exercised in the dev path.

The hole opens when ANY downstream consumer (a paranoid reviewer, a CI job referenced from `.github/workflows/ci.yml`, or a deploy attempt) actually tries to build the api container.

## Fix Approach

Two viable paths (pick one per Phase A):

### Option A — author the Dockerfile

1. Add `.claude/templates/Dockerfile-node-fastify.template` to the factory:

   ```dockerfile
   # syntax=docker/dockerfile:1.7
   FROM node:22-alpine
   RUN corepack enable && corepack prepare pnpm@9 --activate
   WORKDIR /app
   COPY pnpm-workspace.yaml package.json pnpm-lock.yaml turbo.json tsconfig.json ./
   COPY apps/api/package.json apps/api/
   COPY packages packages/
   RUN pnpm install --frozen-lockfile --filter @repo/api...
   COPY apps/api apps/api/
   COPY apps/api/drizzle.config.ts apps/api/
   EXPOSE 3001
   CMD ["pnpm", "--filter", "@repo/api", "start"]
   ```

2. Update `architect` skill step 11 to copy the appropriate template based on `backend_framework` slug (parallel to step 7c's stack-template selection for `scripts/dev.mjs`):

   | `backend_framework` | Template                             |
   | ------------------- | ------------------------------------ |
   | `node-fastify`      | `Dockerfile-node-fastify.template`   |
   | `node-trpc-nest`    | `Dockerfile-node-trpc-nest.template` |
   | `node-express`      | `Dockerfile-node-express.template`   |
   | `python-fastapi`    | `Dockerfile-python-fastapi.template` |

3. Hard-fail when the matching template doesn't exist (same shape as step 7c — fail fast).

4. Self-verify (step 15 check 9): the file `apps/api/Dockerfile` exists when `apps/api/framework` is non-null AND `docker-compose.yml` includes the api service.

### Option B — omit the api service from compose

1. Update architect step 11 to emit compose with ONLY the `db` service (and optional `redis`). Drop the `api` service entirely.
2. Document that local dev boots api via `node scripts/dev.mjs`, NOT via compose. Production deploy (when ever scoped) gets its own Dockerfile authored in a deploy-time plan.
3. The reviewer's "api boots on 3001" check then unambiguously means `pnpm --filter @repo/api dev` boot, not compose.

### Recommendation

**Option A** is better for curriculum projects: shipping a Dockerfile lets future deploy lanes work without re-authoring. Cost: ~50 lines per backend stack template. Risk: Dockerfile bit-rot across Node version bumps, but the template's `FROM node:22-alpine` is easy to maintain in lockstep with the project's `engines.node` field.

## Attempt Log

(none yet — plan not approved)

## Acceptance Criteria

- [ ] `.claude/templates/Dockerfile-node-fastify.template` exists with valid Dockerfile syntax
- [ ] (optional, deferred) Templates for `node-trpc-nest`, `node-express`, `python-fastapi`
- [ ] `architect` SKILL.md step 11 copies the matching template based on `backend_framework`
- [ ] Architect step 15 self-verify check 9 asserts `apps/api/Dockerfile` exists when `apps/api/framework` is non-null
- [ ] Smoke: `/new-project sample → /analyze → ... → /architect` produces a Dockerfile; `docker build apps/api` succeeds without modification

## Cross-references

- Empirical motivator: `projects/gotribe-tribe-wizard` 2026-05-17 Mode B halt — `feat-bootstrap` reviewer blocker 3 of 3.
- Sibling shipped projects (gotribe-member-profile, gotribe-tribe-directory) silently inherit the bug; their reviewers just didn't exercise the path.
- Related: bug-040 phase A.5 — same skill-template + per-stack-template-selection pattern this fix should mirror.
- bug-111 (PROTECTED `apps/api/src/server.ts`) — the new Dockerfile references `pnpm --filter @repo/api start` which boots `apps/api/src/server.ts`; ensures protection stays load-bearing.
