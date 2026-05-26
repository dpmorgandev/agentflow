---
id: bug-156
type: bug
status: investigated
author-agent: human
created: 2026-05-26
updated: 2026-05-26
branch: factory-only-investigation
attempt-count: 1
max-attempts: 5
priority: P1
affected-files:
  - orchestrator/src/fix-bugs-loop.ts
  - orchestrator/src/bug-fix-context.ts
  - .claude/agents/bug-fixer.md
---

# bug-156 — /fix-bugs loop accepts empty spec-file commits as bug resolution

## Bug description

The `runFixBugsLoop` accepts a `bug-fixer` dispatch as resolved when the
agent's commit touches files listed in the bug's `affectsFiles[]` array
(per bug-093). The loop never re-runs the failing test or verifier to
confirm the underlying behavior changed.

On `gotribe-tribe-membership` (2026-05-26), this allowed 6 `bug-flow-*`
dispatches to claim "completed" by committing only the synth spec files
themselves — without addressing the chain of project-side defects that
made those specs unrunnable:

1. `users.id` was `uuid().defaultRandom()` but the manifest fixtures used
   slug-style IDs (`user-maya`, `tribe-tundra`). Every `/test/seed` POST
   returned `invalid input syntax for type uuid: "user-maya"`.
2. `/test/seed` didn't coerce ISO date strings to `Date` objects, so
   Drizzle's `PgTimestamp.mapToDriverValue` threw `value.toISOString is
not a function` 500s.
3. Synth specs navigated to role-gated routes without signing in;
   redirects to a non-existent `/auth/signin` page silently looked like
   "Apply to join not found".
4. Web → API cookie forwarding sent the URL-decoded fastify-secure-session
   token. The decoded value contains a `;` (the secure-session
   signature delimiter) which downstream cookie parsers treat as a
   separator, truncating the token. Every authenticated page request
   silently fell back to signed-out viewerState.
5. ApprovalModal Textarea was missing `data-kit-component="Textarea"`.
6. MyApplicationsView root was missing `data-screen-id="my-applications"`.
7. `/auth/signin` rate-limited at 10/minute starved test runs.
8. Synth specs hardcoded a placeholder app-id (`app-maya-skerry-pending`)
   instead of capturing the auto-generated UUID from the 201 response.
9. Flow-5 needed a persona swap (maya applies → dani rejects → maya
   asserts) but the synth never did one.
10. Flow-6 IDOR expected an XHR 403 response, but the Next.js admin page
    does its own server-side auth gate (redirects non-admin to "/") so
    no XHR fires.

Each of these required an actual product / test change to fix. None of
them were addressed by the bug-fixer's "commit the synth spec" diff.
The loop reported 12/12 bugs resolved at iteration 7; manual probe of
`pnpm exec playwright test e2e/synthesized/` reported 0/6 specs running.

## Root cause

`fix-bugs-loop.ts` treats `bug-fixer` `taskOutcomes.<id> === "completed"`

- a non-empty commit on `affectsFiles[]` paths as the resolution signal
  (per bug-093's empty-commit guard). For `bug-flow-*` bugs where
  `affectsFiles[]` includes the synth spec path itself, a commit that just
  re-emits the synth file passes the guard without running the test.

## Proposed fix (not implemented in this session)

After every `bug-fixer` / `systemic-fixer` dispatch claims completion for
a `bug-flow-*` bug, the loop should:

1. Compile the project (`pnpm typecheck` already happens via the
   bug-fixer's self-verify; tighten by re-running there).
2. Boot a dev server.
3. Run JUST the named synth spec via `pnpm exec playwright test <path>`.
4. Only accept "completed" if the spec exits 0.

This is the inverse of the bug-082 unverified-completion guard, applied
specifically to flow-execution-failure bugs whose resolution can be
mechanically verified.

## Empirical motivator

`gotribe-tribe-membership` 2026-05-26 — fix-bugs ran 5+ rounds, reported
"all bugs resolved" 3× in a row at iteration 4-7. Operator probe
revealed the synth specs were never functional. Manual recovery (this
session) touched 12 product / test surfaces across the factory + project
to get to 6/6 passing.

## Cross-references

- bug-093 — affectsFiles-guard against empty-commit completions
- bug-082 — unverified-completion guard against the symmetric class
- `projects/gotribe-tribe-membership/docs/bugs.yaml` — the 6 flow bugs
  whose "completed" status this case discredited
- This session's project-side commit `d03c88a` — the actual fix shape
  for one project. The factory-side guard is what would prevent the
  next project from needing the same recovery session.

## Lessons learned

- A bug-fixer that has read its bug's `failingTest` URL but never RUN
  that test is committing on hope, not evidence.
- The synth spec's locator strings (`role=link[name=...]` /
  `[data-kit-component=...]`) embed product-level assumptions that can
  drift from the actual UI. Stricter spec-vs-product CI helps.
- Cookie forwarding bugs (this case: web → API; broader class: any
  middle-tier that re-emits cookies) are hard to surface in unit
  tests; needs E2E coverage of the cross-process auth path.
