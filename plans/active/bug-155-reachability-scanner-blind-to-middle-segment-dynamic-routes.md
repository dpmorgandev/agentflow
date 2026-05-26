---
id: bug-155-reachability-scanner-blind-to-middle-segment-dynamic-routes
type: bug
status: in-progress
author-agent: human
created: 2026-05-26
updated: 2026-05-26
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/reachability-scanner-middle-segment-dynamic-routes
affected-files:
  - scripts/audit-app-reachability.mjs
feature-area: verifier
priority: P0
attempt-count: 1
max-attempts: 5
error-message: "[unverified-completion] agent committed source changes but NONE overlap with bug.affectsFiles (bug-093)"
reproduction-steps: |
  1. Project has a Next.js App Router dynamic route with a MIDDLE dynamic segment (e.g. `apps/web/app/(public)/tribes/[slug]/members/page.tsx` — route `/tribes/[slug]/members`).
  2. Source code includes a working nav reference: `<Link href={`/tribes/${slug}/members`}>` (template literal substitution).
  3. Run `/build-to-spec-verify` (or the underlying `scripts/audit-app-reachability.mjs`).
  4. Scanner builds 3 regexes per route: (a) `routeRe` — literal route string; (b) `parentRe` — strip ONE trailing `[*]`; (c) `staticPrefixRe` — strip ALL TRAILING `[*]` segments.
  5. For `/tribes/[slug]/members`: (a) doesn't match `${slug}` syntax; (b) strips nothing (last segment is static); (c) strips nothing (no trailing dynamic). All 3 regexes fail.
  6. Scanner emits `reachability-orphan` bug for a route that IS correctly referenced from working source.
  7. Downstream: bug-fixer dispatched, can't find anything to fix (the nav surface already has the Link), wanders into other files, bug-082/bug-093 reject the commit, convergence detector escalates after 2 attempts.
stack-trace: null
---

# bug-155-reachability-scanner-blind-to-middle-segment-dynamic-routes: `audit-app-reachability.mjs` scanner can't match `${slug}` template literals against routes with MIDDLE dynamic segments

## Bug Description

`scripts/audit-app-reachability.mjs` builds three regexes per route to detect references in source files:

1. **`routeRe`** (line 593) — matches the route string literally (with `[slug]` still in it).
2. **`parentRe`** (line 596) — strips ONE trailing `/[*]` segment, then matches parent-route references.
3. **`staticPrefixRe`** (line 606-624, per bug-028) — strips ALL TRAILING `/[*]` and `[[...*]]` segments, then matches `["'`]<staticPrefix>(...)` patterns with template-literal awareness.

All three regexes fail for routes with **middle-segment dynamics**:

- For `/tribes/[slug]/members`:
  - `routeRe` searches source for `/tribes/[slug]/members` (with literal brackets). Real nav code uses `\`/tribes/${slug}/members\`` — no match.
  - `parentRe` strips the trailing `/[*]` — but the trailing segment is `members` (static), so no strip happens; same as `routeRe`.
  - `staticPrefixRe` strips trailing `/[*]` — same problem; staticPrefix stays as `/tribes/[slug]/members`; the regex builder returns `null` because `staticPrefix === route`.

Result: the scanner emits a `reachability-orphan` bug for routes that ARE correctly linked from working source code via template literals.

**Empirical case:** `gotribe-tribe-membership` 2026-05-26 — 4 false-positive `reachability-orphan` bugs filed on routes that have working `<Link href={\`/tribes/${slug}/<sub>\`}>`references shipped in commits`ee8663a`/`95769c6`/`a47cadc`/`5a3046b`/`d8e7075`(2026-05-19). The bug-fixer dispatched against these false-positives, couldn't fix what wasn't broken, wandered into unrelated files (api routes, types package), bug-093 rejected the commits, convergence detector escalated after 2 attempts. ~4×$1-2 = $4-8 wasted + 4 P0 bugs marked permanently`failed`in`docs/bugs.yaml`.

**Compounding gap (bug-142 exemption ineffective for `[slug]` routes):** the bug-142 affectsFiles guard exemption (`commitReferencesOrphanRoute` in `orchestrator/src/fix-bugs-loop.ts`) was designed to accept commits that reference the orphan route from a non-affectsFiles file. The route exemption uses `routeFromComponentPath(componentPath)` which produces `/tribes/[slug]/members` with literal `[slug]`. The exemption then searches the diff for that literal string — which agent edits will never contain (they write `${slug}` template literals). So even when bug-fixer CORRECTLY adds a nav link, bug-093 still rejects the commit because the bug-142 exemption never fires for `[slug]` routes. This is a sister gap — same root cause class (literal-vs-template-substitution).

**Expected:** scanner detects `<Link href={\`/tribes/${slug}/members\`}>`as a valid reference to`/tribes/[slug]/members`. Reachability-orphan bug NOT filed when nav surface exists.

**Actual:** scanner emits `reachability-orphan` for every middle-segment dynamic route that's only referenced via template literals (which is the IDIOMATIC way to navigate dynamic routes in Next.js).

## Reproduction Steps

1. Run `node scripts/audit-app-reachability.mjs projects/gotribe-tribe-membership`.
2. Inspect output — `orphanRoutes[]` contains 4 entries for `/tribes/[slug]/members`, `/tribes/[slug]/apply`, `/tribes/[slug]/admin/applications`, `/tribes/[slug]/admin/applications/[id]`.
3. Confirm via grep that the nav surfaces exist:
   ```
   grep -n "tribes.\${slug}.members" projects/gotribe-tribe-membership/apps/web/app/\(public\)/tribes/\[slug\]/page.tsx
   ```
   Returns matches at lines 62, 88, 147, 161, 242.

## Error Output

From verifier `_tmp-verify-output.json`:

```json
{
  "reachability": {
    "orphanRoutes": [
      {
        "path": "apps/web/app/(public)/tribes/[slug]/members/page.tsx",
        "routePattern": "/tribes/[slug]/members",
        "reason": "Route /tribes/[slug]/members not referenced by any nav surface"
      },
      ...
    ]
  }
}
```

From the failed bug-fixer dispatch transcript (`bug-orphan-route-tribes-slug-members/bug-fixer-attempt-1.json`):

```
[unverified-completion] agent(s) [bug-fixer] committed source changes but NONE overlap with bug.affectsFiles (expected one of: apps/web/app/(public)/tribes/[slug]/members/page.tsx; actually touched: apps/api/src/routes/tribes/index.ts, apps/web/app/(public)/tribes/page.tsx, packages/types/src/index.ts); rejecting as silent-failure (bug-093)
```

The bug-fixer couldn't find anything to fix (the nav IS already in `[slug]/page.tsx`) so it wandered into unrelated files trying to be helpful.

## Root Cause Analysis

**File:** `scripts/audit-app-reachability.mjs` — `ROUTE_REF_RE` (line 555-568) + the per-route regex-construction block (line 593-622).

The static-prefix logic strips ALL TRAILING `[*]` segments but never strips MIDDLE `[*]` segments. The decision rationale (line 587-592 comment): "dynamic routes are also typically navigated via router.push with a template literal, which we conservatively let pass via the root-level `/board` check." That conservative carve-out works for ROOT-level dynamic routes (`/board/[id]` — staticPrefix becomes `/board`) but NOT for sub-route dynamics (`/tribes/[slug]/members` — staticPrefix stays as the full route because no trailing dynamic).

**Why it slipped past:** earlier shipped projects (kanban-webapp-09, repo-health-dashboard-01, book-swap) didn't have middle-segment dynamic routes — their dynamic routes were always trailing (`/board/[id]`, `/books/[id]`). The pattern surfaces when route trees grow deeper. The gotribe-\* series introduced the auth-gated sub-resource pattern (`/tribes/[slug]/{apply,members,admin/applications/[id]}`).

## Fix Approach (SHIPPED 2026-05-26)

Add a fourth regex `middleDynamicRe` that:

1. Activates only when the route contains a `[*]` segment AND that segment is NOT in the trailing position (i.e. there's a `/[<id>]/<static>` pattern somewhere).
2. Converts each `[*]` segment in the route to a permissive placeholder matching either `${...}` template substitution OR a literal path segment (`[^/"'`]+`).
3. Anchors the match to a quote/backtick prefix so it only fires inside string-literal positions.

Implementation (lines 597-621 of `audit-app-reachability.mjs` post-fix):

```js
const middleDynamicRe = (() => {
  if (!route.includes("[")) return null;
  const hasMiddleDynamic = route.match(/\/\[[^\]]+\]\/[^[/]/);
  if (!hasMiddleDynamic) return null;
  const segments = route.split("/").map((seg) => {
    if (seg.length === 0) return "";
    if (seg.startsWith("[") && seg.endsWith("]")) {
      return `(?:\\$\\{[^}]+\\}|[^/"'\`]+)`;
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  const pattern = segments.join("/");
  return new RegExp(`["'\`]${pattern}(?:[/"'\`]|\\?|\\$\\{)`);
})();
```

Plus extending the reference-check loop to also try `middleDynamicRe.test(ftext)`.

**Trade-off:** the dynamic-segment placeholder `(?:\${...}|[^/"'\`]+)`is permissive — it matches ANY non-slash/quote value, not specifically the slug variable. False negatives (real orphans missed) could happen if a project literally writes`/tribes/foo/members`somewhere unrelated. Empirical risk is low — Next.js convention is template literals via`${slug}`. False positives (already-shipped nav refs flagged as orphans) are MUCH costlier than false negatives (the previous run on gotribe-tribe-membership wasted ~$8 + 4 P0 bugs failed). Trade leans toward permissive.

## Rejected Fixes

- **Drop dynamic-route reachability checks entirely** — Rejected because: would re-introduce the bug-028 class (kanban-webapp-09's CardDetailModal orphan). The check IS load-bearing for trailing-dynamic routes.
- **Require all nav surfaces to use static-string Links** — Rejected because: template literals are Next.js idiom for dynamic-slug navigation. Mandating static strings would force every nav surface to inline the slug → tightly couples surface to data.
- **Match `${anything}` permissively** — Rejected because: too broad. The current fix scopes to per-segment substitution (matches `${slug}` but NOT `${"/tribes/" + slug + "/members"}`-style concatenation). Concatenation is rare in practice.
- **Use TypeScript AST parsing to find references** — Rejected because: full AST analysis is feat-037's territory (TS-aware reachability rewrite). bug-155 is a narrower targeted fix for the regex-based v1 scanner.

## Sister-bug to consider (NOT shipped — track separately if recurs)

**bug-142 exemption ineffective for `[slug]` routes** — `commitReferencesOrphanRoute` in `orchestrator/src/fix-bugs-loop.ts` searches diff content for the literal route (with `[slug]`). Agent edits use template literals. So the exemption that was supposed to save commits that reference the orphan from outside affectsFiles never fires for `[slug]` routes. With bug-155's scanner fix shipped, this sister bug becomes less load-bearing (the orphan won't be filed in the first place for correctly-linked routes). But for projects that DO have a real orphan + an agent that correctly adds the link, bug-142 still won't fire. Consider as bug-156 candidate if observed again.

## Validation Criteria

1. **Scanner regression test:** add a unit-test fixture in `orchestrator/tests/` (or `scripts/__tests__/` if a separate test runner) that creates a project tree with `apps/web/app/foo/[id]/bar/page.tsx` + `apps/web/app/foo/[id]/page.tsx` containing `<Link href={\`/foo/${id}/bar\`}>`. Run the scanner. Assert `/foo/[id]/bar`is NOT in`orphanRoutes`.
2. **Backward-compat:** existing fixtures for trailing-dynamic routes (`/board/[id]`) still detect properly. No regression to bug-028's `/report/[owner]/[repo]` case.
3. **Empirical re-validate on gotribe-tribe-membership:** re-run `node scripts/audit-app-reachability.mjs projects/gotribe-tribe-membership`. The 4 `/tribes/[slug]/...` orphan-route entries should NOT appear. (The 4 bugs in current `docs/bugs.yaml` need manual `status: completed` reset because the loop already marked them `failed`.)
4. **No new orphans introduced:** the regex is permissive enough to potentially match false NEGATIVES (real orphans missed). Sanity-check that the scanner still finds the canonical orphan-test fixtures.

## Attempt Log

### Attempt 1 — 2026-05-26 — shipped

Added `middleDynamicRe` to `audit-app-reachability.mjs` + extended reference-check loop. Empirical re-validation pending current `/fix-bugs gotribe-tribe-membership` loop completing (it's still on Round 2 processing flow-execution-failures; after that I'll re-run the verifier to confirm the 4 orphan false-positives are gone).

## Cross-references

- `plans/active/bug-152-synth-flows-runner-assumes-chromium-project.md` — sibling. Same gotribe-tribe-membership run surfaced both.
- `plans/active/bug-153-pnpm-onlybuiltdependencies-missing-from-scaffold.md` — sibling.
- `plans/active/bug-154-orchestrator-dev-server-preboot-drops-env.md` — sibling.
- `plans/active/feat-037-audit-reachability-ts-aware-rewrite.md` — the long-term structural fix (TS Compiler API or dependency-cruiser). bug-155 is a narrow targeted v1-regex patch; feat-037 obviates this class entirely.
- `plans/archive/bug-028-reachability-scanner-blind-to-template-literals.md` (if archived) — the bug that introduced `staticPrefixRe` for ROOT-level dynamic routes. bug-155 extends that mechanism to middle-segment dynamics.
- `scripts/audit-app-reachability.mjs:555` — `ROUTE_REF_RE` shared with the route-reference regex builder.
- `scripts/audit-app-reachability.mjs:606-624` — the `staticPrefixRe` block that bug-155 sits adjacent to.
- `orchestrator/src/fix-bugs-loop.ts::commitReferencesOrphanRoute` — sister-bug candidate (bug-142 exemption literal-vs-template).
