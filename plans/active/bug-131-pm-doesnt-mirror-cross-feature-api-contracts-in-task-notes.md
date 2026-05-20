---
id: bug-131-pm-doesnt-mirror-cross-feature-api-contracts-in-task-notes
type: bug
status: draft
author-agent: human
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: null
affected-files:
  - .claude/skills/pm/SKILL.md
  - .claude/agents/project-manager.md # if exists
feature-area: pm/cross-feature-contract-coordination
priority: P0
attempt-count: 0
max-attempts: 5
error-message: |
  PM's task-graph generation doesn't replicate cross-feature API contract specifications in both
  consumer + producer tasks' notes. When one feature authors an HTTP client (e.g.
  feat-scaffold's api-client-typed-wrapper) and a later feature authors the server (e.g.
  feat-member-read's api-members-read-endpoints), each builder honors its OWN task spec without
  visibility into the other. Different reasonable conventions → contract drift → reviewer
  rejection that bug-121 can't reliably resolve.
reproduction-steps: |
  Open any tasks.yaml emitted by /pm where two tasks across two features define complementary
  ends of the same HTTP contract. Check if both tasks' notes contain the SAME field-name
  specification + response-shape specification. They typically don't.
  Empirical: gotribe-member-profile 2026-05-18 tasks.yaml:
    - feat-scaffold.api-client-typed-wrapper notes: (no contract specification)
    - feat-member-read.api-members-read-endpoints notes: (no contract specification)
  → backend chose `{items, total, page, perPage}` + `stage/page/perPage`
  → api-client chose `{data, total, limit, offset}` + `journey_stage/limit/offset`
  → drift surfaced at member-read-review.
---

# bug-131: PM doesn't replicate cross-feature API contracts in both producer + consumer tasks' notes

## Root cause

When PM groups tasks into features, the cross-feature dependency edges in `feature.depends_on[]`
capture ORDERING but NOT CONTENT. If task A in feature-1 authors a client (sender side) and
task B in feature-2 authors a server (receiver side), PM emits both tasks with their own
local descriptions. There's no mechanism today to identify "these two tasks share a contract"

- replicate the contract spec in both tasks' notes.

The result: each builder sees its own task spec, picks reasonable conventions for the slot, and
the conventions diverge. The reviewer catches it at the second feature's reviewer step, but by
then both implementations are written + committed; the fix requires changing one side to match
the other.

## Fix shape (next session)

`.claude/skills/pm/SKILL.md` step 4 (cross-field invariants):

1. Detect cross-feature API-contract pairs by scanning task summaries + notes for HTTP-shape keywords
   (`/api/`, `GET`, `POST`, response, request, query params, body, fields).
2. When two tasks across different features touch the same `/api/{path}` pattern (one as client,
   one as server), emit a CONTRACT block in BOTH tasks' notes:

   ```yaml
   - id: api-members-read-endpoints
     agent: backend-builder
     notes: |
       ...other notes...

       ## API contract (replicated from feat-scaffold api-client-typed-wrapper task)
       Query params:
         - journey_stage?: "seeker" | "member" | "steward" | "facilitator"
         - limit: number (default 20, max 100)
         - offset: number (default 0)
       Response shape:
         { data: Member[], total: number, limit: number, offset: number }
       Backend MUST match this contract verbatim. Field names + response wrapper key are load-bearing.
   ```

   Same block on the api-client task pointing back to the route task. Both sides see the SAME
   contract spec.

3. (Optional, defer) Author a `docs/api-contracts.json` companion file that PM emits when ≥1
   cross-feature contract is detected. Both tasks' notes reference it (`see docs/api-contracts.json#GET-members`).

## Cross-references

- **Sibling**: bug-130 (filed 2026-05-19) — bug-121 can't reliably fix the drift after it
  surfaces. bug-131 prevents the drift; bug-130 catches it if it surfaces anyway.
- **Empirical**: gotribe-member-profile 2026-05-19 feat-member-read failure.

## Attempt Log

<!-- populated next session -->
