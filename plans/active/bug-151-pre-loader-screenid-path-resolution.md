---
id: bug-151-pre-loader-screenid-path-resolution
type: bug
status: draft
author-agent: human
created: 2026-05-26
updated: 2026-05-26
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/pre-loader-screenid-path-resolution
affected-files:
  - orchestrator/src/bug-fix-context.ts
feature-area: verifier
priority: P1
attempt-count: 0
max-attempts: 5
error-message: "unverified-completion via bug-093 (commit doesn't overlap affectsFiles)"
reproduction-steps: |
  1. Run `/fix-bugs <project>` against a bugs.yaml with a `visual-parity` bug whose `screenId` (e.g. `calendar-day`) maps to a NESTED route in the project (e.g. `apps/web/app/calendar/day/page.tsx`, not the slug-flat `apps/web/app/calendar-day/page.tsx`).
  2. The bug-fix-context pre-loader at `orchestrator/src/bug-fix-context.ts` derives the fix-site path via literal slug identity: `screenId → apps/web/app/<screenId>/page.tsx`.
  3. Pre-loader emits `✗ apps/web/app/calendar-day/page.tsx (file missing)` in the agent's envelope.
  4. Agent has no visible fix-site; explores adjacent territory (typically the kit, `packages/ui-kit/src/patterns/custom/*`).
  5. Agent commits to ui-kit OR no-ops entirely.
  6. bug-082 fires (HEAD didn't advance) OR bug-093 fires (commit doesn't overlap `bug.affectsFiles`).
  7. The bug-082/bug-093 guard labels the failure `unverified-completion`. The bug-fixer "thought it fixed it" but the orchestrator rejected the commit shape.
stack-trace: null
---

# bug-151-pre-loader-screenid-path-resolution: bug-fix-context pre-loader uses slug-identity for screenId→page-path; misses nested routes; agent edits wrong tree → unverified-completion

## Bug Description

The `unverified-completion` failureClass observed on 3 bugs in `gotribe-event-calendar` 2026-05-22 `/fix-bugs` run is a **downstream symptom**. It's emitted by `inferFailureClassFromErrorLog` (`orchestrator/src/fix-bugs-loop.ts:~2261`) when the bug's errorLog contains a bug-082 (`HEAD didn't advance` or `only bookkeeping paths`) or bug-093 (`source diff doesn't overlap affectsFiles`) entry. The actual cause is upstream: the bug-fix-context pre-loader at `orchestrator/src/bug-fix-context.ts` resolves screen-id → page-path via **literal slug identity** (`screenId → apps/web/app/<screenId>/page.tsx`), missing every nested route variant.

For Strategy C / Next.js App Router projects that organize calendar views as nested routes (`apps/web/app/calendar/{day,week,month}/page.tsx`), the pre-loader fails to find the file:

```
✗ apps/web/app/calendar-day/page.tsx (file missing)
```

…but the page actually exists at `apps/web/app/calendar/day/page.tsx` and carries `data-screen-id="calendar-day"` on its root element. The pre-loader's hint to the bug-fixer is wrong AND silent — there's no message saying "I couldn't locate the screen, search for `data-screen-id="..."` instead". The agent then dispatches with no visible fix-site and reasonable options:

1. No-op (concludes nothing to fix) → bug-082 fires.
2. Edit adjacent territory (typically `packages/ui-kit/src/patterns/custom/<Component>/<Component>.tsx`) → committed but doesn't overlap `bug.affectsFiles = [docs/screens/webapp/calendar-day.html, apps/web/app/**/page.tsx]` → bug-093 fires.
3. Edit the mockup (`docs/screens/webapp/calendar-day.html`) → would technically overlap affectsFiles, but the agent has no reason to do this since the verifier diffs build-against-mockup (editing the mockup would change the comparison baseline, not the build's output).

**Empirical case:** `gotribe-event-calendar` 2026-05-22 — 3 parity drift bugs (calendar-day token-drift, calendar-day copy-sizing-drift, calendar-week token-drift) all failed with `failureClass: unverified-completion`. Dispatch transcripts at `.claude/state/<runId>/dispatches/bug-parity-calendar-day-token-drift/` show:

- Attempt 1: agent no-op'd ($0.86, 6m 11s) → bug-082 (`HEAD did not advance`)
- Attempt 2: agent committed to `packages/ui-kit/src/patterns/custom/CalendarGridDay/CalendarGridDay.tsx` + `EventBlock/EventBlock.tsx` ($1.54, 13m 27s) → bug-093 (`commit doesn't overlap affectsFiles`)

The trap is sharper than it looks: bug-143's PARITY recipe explicitly tells the agent `DO NOT: edit packages/ui-kit/...` because that's a recurrent bad-pattern. Attempt 2 violated the recipe — but only because the pre-loader had already told the agent the page file didn't exist. The agent had no other reachable surface that wasn't forbidden.

**Expected:** Pre-loader finds the actual page file via `data-screen-id` attribute lookup across `apps/web/app/**/page.tsx`, hands the agent a valid fix-site, agent edits the page's JSX/className/etc. to close the divergence, commit overlaps affectsFiles, bug-082/bug-093 don't fire, parity-verify re-run confirms.

**Actual:** Pre-loader's slug-identity heuristic produces a `(file missing)` claim for a file that DOES exist under a nested route. Agent dispatches with no visible fix-site. Failure cascade as above.

## Reproduction Steps

1. Project with Next.js App Router + nested routes (any of the 12 patched projects from bug-146; specifically gotribe-event-calendar has `apps/web/app/calendar/{day,week,month}/page.tsx` + `apps/web/app/events/[id]/page.tsx`).
2. Generate a visual-parity bug whose `screenId` is `calendar-day` (any drift pattern works — token-drift / copy-sizing-drift / identity-contract-broken).
3. Dispatch via `/fix-bugs`. Inspect the dispatch transcript at `.claude/state/<runId>/dispatches/<bugId>/bug-fixer-attempt-1.json`:
   - The pre-loaded context block lists `apps/web/app/calendar-day/page.tsx (file missing)` — wrong path.
   - Agent's response references the kit OR no-ops.
4. Inspect `docs/bugs.yaml` post-run: bug has `failureClass: "unverified-completion"` + errorLog entries citing bug-082 or bug-093.

## Error Output

```yaml
- id: bug-parity-calendar-day-token-drift
  status: failed
  failureClass: unverified-completion
  attempts: 3
  errorLog:
    - "[bug-082] HEAD did not advance (59418d82 === 59418d82); no commit produced"
    - "[bug-093] source diff touches packages/ui-kit/src/patterns/custom/CalendarGridDay/CalendarGridDay.tsx + packages/ui-kit/src/patterns/custom/EventBlock/EventBlock.tsx; none overlap affectsFiles [docs/screens/webapp/calendar-day.html, apps/web/app/**/page.tsx]"
```

Pre-loaded context block in the bug-fixer's envelope (from `.claude/state/<runId>/dispatches/<bugId>/bug-fixer-attempt-1.json`):

```
### Fix-site resolution
The parity divergence is on screen `calendar-day`. The fix-site is the React component that renders the screen.

  ✗ apps/web/app/calendar-day/page.tsx (file missing)
  ✗ apps/web/components/calendar-day/CalendarDay.tsx (file missing)
  ✗ apps/web/components/CalendarDay/index.tsx (file missing)
```

…even though `apps/web/app/calendar/day/page.tsx` exists + carries `data-screen-id="calendar-day"` on its root.

## Root Cause Analysis

**File:** `orchestrator/src/bug-fix-context.ts` — the pre-loader's fix-site resolver.

The resolver (approximate name; finder method TBD when implementing) builds candidate paths from the bug's `screenId` via slug-identity:

```ts
// Approximate current shape (verify against actual file at implementation time):
function resolveFixSiteCandidates(screenId: string): string[] {
  return [
    `apps/web/app/${screenId}/page.tsx`,
    `apps/web/components/${screenId}/${toPascalCase(screenId)}.tsx`,
    `apps/web/components/${toPascalCase(screenId)}/index.tsx`,
  ];
}
```

Three problems:

1. **Slug-identity assumption** — `calendar-day` → `apps/web/app/calendar-day/page.tsx` doesn't match nested-route projects where the actual file is `apps/web/app/calendar/day/page.tsx`. Next.js App Router conventions don't enforce a 1:1 slug → directory mapping; nested directories are idiomatic.

2. **No fallback to attribute lookup** — every page-root already carries `data-screen-id="<id>"` (per `/screens` skill §4e.1 + each web stack-skill's §1c — this is a documented contract). The page is locatable by attribute regardless of where it lives in the tree. The pre-loader doesn't consult this.

3. **Silent failure mode** — when all candidates resolve to `(file missing)`, the agent is left without an honest "I couldn't locate the screen; search by `data-screen-id` attribute" hint. The agent's reasonable response (look adjacent in the kit) is exactly the wrong move.

## Fix Approach

**Two-part fix in the pre-loader. ~40-60 LOC. No verifier changes.**

### Part 1 — Replace slug-identity with attribute lookup

Replace the candidate-list-by-slug shape with an attribute-driven resolution:

```ts
async function resolveFixSiteByScreenId(
  projectDir: string,
  screenId: string,
): Promise<string[]> {
  // Glob every page.tsx under apps/web/app/**
  const pages = await glob("apps/web/app/**/page.tsx", { cwd: projectDir });
  const matches: string[] = [];
  for (const pagePath of pages) {
    const content = await readFile(join(projectDir, pagePath), "utf8");
    // Match data-screen-id="..." or data-screen-id={`...`} or data-screen-id={'...'}
    const re = /data-screen-id\s*=\s*[{"`'\s]*([a-z0-9-]+)[}"`'\s]*/i;
    const m = content.match(re);
    if (m && m[1] === screenId) {
      matches.push(pagePath);
    }
  }
  return matches;
}
```

When `matches.length >= 1` → return the matched paths (multi-match is unusual but legitimate — surface all). When `matches.length === 0` → fall back to the legacy slug-identity heuristic, but ALSO emit an honest "search by attribute, not just by path-slug" hint in the pre-loaded context.

### Part 2 — Honest "UNABLE TO LOCATE" context block

When the attribute lookup AND legacy slug-guess both fail to locate any file:

```
### Fix-site resolution
The parity divergence is on screen `<screenId>`. I searched for the fix-site two ways but couldn't locate it:

  1. attribute lookup: globbed apps/web/app/**/page.tsx + read each for data-screen-id="<screenId>" — no matches
  2. slug-identity guesses:
     ✗ apps/web/app/<screenId>/page.tsx
     ✗ apps/web/components/<screenId>/<PascalCase>.tsx
     ✗ apps/web/components/<PascalCase>/index.tsx

The fix-site IS in apps/web/app/**/page.tsx (or a component it imports). Locate it before editing:
  - grep -r 'data-screen-id="<screenId>"' apps/web/
  - then traverse upstream from whatever element carries the attribute

DO NOT edit packages/ui-kit/ to close this divergence (per bug-143 PARITY recipe).
```

This replaces the current silent `(file missing)` × 3 hint with an actionable "here's how to find it yourself" block. The agent has both the right tool (grep for the attribute) AND the right warning (don't reach for the kit).

## Rejected Fixes

- **Hardcode nested-route patterns** (e.g. `apps/web/app/calendar/${segment}/page.tsx`) — Rejected because: every project has its own route shape; hardcoding would just shift the brittleness. Attribute lookup is the universal mechanism the stack-skill contract already documents.
- **Read Next.js routing manifest to derive paths** — Rejected because: requires Next.js to be installed + the manifest to be regenerated. Slower + adds a dependency. Attribute lookup is faster + has zero runtime cost.
- **Add `<screenId> → <route-path>` mapping to bugs.yaml at filing time** — Rejected because: pushes the resolution upstream into parity-verify, which would have to do the same attribute lookup. Pre-loader is the cleaner site.
- **Make `affectsFiles` more permissive (allow `packages/ui-kit/**`)\*\* — Rejected because: bug-093's strict affectsFiles guard exists for a reason (bug-091 / bug-077 — agents editing the kit during fix-loop dispatches has caused empirical CSS-pipeline regressions). Loosening it would re-open that regression class. Fix the resolver, not the guard.
- **Cache the attribute-lookup results across dispatches in the same run** — Defer. Premature optimization; the lookup is fast even un-cached (read each page.tsx once per dispatch, typically 5-15 files).

## Validation Criteria

1. **Pre-loader unit test:** given a project fixture with `apps/web/app/calendar/day/page.tsx` containing `data-screen-id="calendar-day"`, the resolver returns `["apps/web/app/calendar/day/page.tsx"]` (not `(file missing)`).
2. **Pre-loader unit test:** given a project where NO page carries `data-screen-id="ghost"`, the resolver returns `[]` AND the pre-loader's context block contains the "UNABLE TO LOCATE" message + grep hint.
3. **Backward-compat test:** given a project with slug-flat routes (`apps/web/app/calendar-day/page.tsx` containing `data-screen-id="calendar-day"`), the resolver finds it via attribute lookup (legacy path still discoverable through the new mechanism).
4. **Empirical re-test on gotribe-event-calendar:** manually reset the 3 failed `bug-parity-calendar-*-{token,copy-sizing}-drift` bugs to `status: pending` → re-run `/fix-bugs` → confirm dispatch transcripts now show `✓ apps/web/app/calendar/day/page.tsx` in the pre-loaded context (attribute match) + agent diff overlaps affectsFiles + bug-093 doesn't fire.
5. **No regression in slug-flat projects:** existing fixtures for projects with slug-flat routes (kanban-webapp / repo-health-dashboard / book-swap if shipped) continue to resolve correctly.

## Attempt Log

(Empty — plan in draft. Awaiting approval to fix.)

## Cross-references

- `plans/active/bug-148-entry-verify-bypasses-round-gate.md` — sibling structural bug filed same session. bug-148 fixes the cost-leak class; bug-151 fixes the bug-093-rejection class.
- `plans/active/bug-149-convergence-detector-blocked-on-false-fail.md` — sibling convergence-detector bug.
- `plans/active/bug-150-systemic-fixer-wall-clock-too-tight-for-parity-layout-regrouping.md` — sibling parity-handling bug. bug-150 addresses the systemic-fixer-side parity workflow; bug-151 addresses the bug-fixer-side fix-site identification — they're orthogonal.
- `plans/archive/bug-082-head-did-not-advance.md` (if archived; otherwise track) — emits the `HEAD didn't advance` errorLog entry that bug-151 prevents.
- `plans/archive/bug-093-affectsfiles-overlap-guard.md` (if archived) — emits the `commit doesn't overlap affectsFiles` errorLog entry that bug-151 prevents.
- `plans/archive/bug-143-per-class-envelope-recipes-for-bug-fixer.md` — the PARITY recipe whose `DO NOT: edit packages/ui-kit/` rule the agent violated in attempt 2 (because the pre-loader gave it no other option).
- `orchestrator/src/bug-fix-context.ts` — primary fix site.
- `orchestrator/src/fix-bugs-loop.ts:~2261` — `inferFailureClassFromErrorLog` (downstream label-assignment; no change needed here).
- `.claude/skills/screens/SKILL.md §4e.1` + each web stack-skill's §1c — the `data-screen-id` contract.
- `.claude/state/<runId>/dispatches/` — dispatch transcripts (bug-132) that provide the empirical trace for this investigation.
