---
id: investigate-035-tester-enrich-dispatch-logs
type: investigation
status: in-progress
author-agent: claude-opus-4-7
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: null
affected-files: []
feature-area: orchestrator/tester-policy
priority: P1
attempt-count: 0
max-attempts: 5
time-box-minutes: 60
hypothesis: "Two distinct factory gaps compounded on gotribe-auth-signup feat-email-stub: (1) the tester wrote edge-case tests for prod-fail-fast behavior the brief explicitly scoped out (`brief.md:131` — 'Production — NOT deployed'), then either flagged the missing guard as a genuineProductBug (burning bug-121 routing budget) or self-retried trying to fix the test (burning tester-retry budget); (2) the orchestrator persists ZERO per-dispatch transcripts, so root-causing required reading uncommitted worktree files + integer retry counters instead of reading what the tester actually returned. Concern #2 made concern #1 expensive to surface."
---

# investigate-035-tester-enrich-dispatch-logs

## Question

When the tester writes edge-case tests for behavior the brief did not request — and the brief explicitly scoped it out — how should the orchestrator handle that, AND why is it so hard to root-cause this class of failure today?

The two sub-questions are empirically linked (the second made the first painful to diagnose):

- **Q1 (rule gap)**: Is "tester writes test for unspecified defensive guard, then flags non-compliance as genuineProductBug" a new anti-pattern class that needs codification (sibling to `investigate-023`'s 6 anti-patterns), and where should the enforcement layer live (tester prompt + rule doc + post-tester audit)?
- **Q2 (observability gap)**: Should `invoke-agent.ts` persist per-dispatch transcripts (input prompt + agent response + structured return JSON) to a per-run directory so operators can root-cause failures post-hoc without re-running, and what's the storage/retention shape?

## Hypothesis

(See frontmatter `hypothesis` for the one-liner.)

**Q1**: The tester is allowed (and required) to write edge-case tests beyond what the builder wrote — that's the hybrid-TDD model's core. But there's an undefined boundary: when the spec is SILENT on a behavior (e.g. "what if Resend key is missing in production?"), the tester defaults to enriching the spec with a sensible-defensive expectation, then treats builder non-compliance as a `genuineProductBug`. This is the inverse of `investigate-023`'s anti-pattern set:

- `investigate-023`: tester reshapes a failing-test to mask a real product bug → adds 6 anti-pattern detectors.
- This investigation: tester creates a failing-test for a non-existent product requirement → adds the inverse class.

The acute case to handle is **brief-scoped-out**: if `brief.md` explicitly says a runtime / platform / capability is out-of-scope (here: "Production — NOT deployed"), the tester MUST NOT write tests for that runtime. This is a hard constraint, not interpretive-latitude guidance.

The fuzzier case is **brief-silent**: if `brief.md` doesn't mention a defensive guard one way or the other, what's the rule? Options:

- (a) tester may write the test BUT must flag it as `enrichmentSuggestion[]` (new field, advisory, doesn't fail the build);
- (b) tester may NOT write enrichment tests; defensive behavior is a future plan;
- (c) tester may write the test AND flag as genuineProductBug only if it can cite a CWE / OWASP entry the behavior maps to.

Q1 needs to pick one (or hybrid).

**Q2**: `invoke-agent.ts` currently writes nothing per dispatch — the only persistent artifact of an agent's run is the files the agent wrote (which may be uncommitted), plus integer retry counters in `counters.json`. When a feature fails, recovering what the agent returned (the structured JSON, the `genuineProductBugs[]` array, the `errors{}` map) requires re-running. This is empirically expensive — the gotribe-auth-signup investigation just now required reading worktree state + grepping factory code to infer what likely happened. A per-dispatch transcript file (per-run dir, per-feature subdir, per-agent file, last-N retention) would have answered the diagnosis in one read.

## Empirical motivator

**Project**: `projects/gotribe-auth-signup/` (tier-1 atomic brief #06, GoTribe curriculum)
**Pipeline run**: `2a03d5f5-538f-47d0-9ed6-fcdd744df856` (paused 2026-05-18 15:31 UTC, claude-max 5h limit)
**Failure**: `feat-email-stub` — backend-builder committed `email.ts` + `email.test.ts` (1624d9f); tester wrote `email.edge-cases.test.ts` (uncommitted) containing 2 tests asserting `createEmailProvider()` throws when `NODE_ENV=production` && `!RESEND_API_KEY`. Tester burned 2 retries (`feat-email-stub/email-edge-tests: 2`); feature marked `failed`; 3 downstream P0 features cascade-aborted (`feat-auth-signup`, `feat-password-reset`, `feat-rate-limiting`).

**The brief's relevant lines**:

- `brief.md:131` — "Production — NOT deployed. This is a curriculum slice; the deployment pipeline exists for completeness (so the factory's DevOps lane gets exercised) but no production hosting is provisioned."
- The tester's contested test comment: `// Silently falling back to stub in production would mean emails go to disk, not users` — defensible defensive logic, but spec-enriching not spec-confirming, and explicitly targeting a runtime the brief scoped out.

**Diagnosis pain**:

- `pipeline/start-build-*.log` has only 45 lines (high-level status). Zero `feat-email-stub` references.
- `feature-graph-progress.json` shows `failed: [..., feat-email-stub]` with no payload.
- `counters.json` shows the retry count integer but no agent-response payload.
- Recovering the failure mode required (in order): glob the worktree → spot the uncommitted edge-case test → read its assertion blocks → cross-ref the brief → infer that the contested 2 tests were the cause. Probably 15 minutes of expert investigation. With a transcript bundle the same diagnosis would have been one `Read`.

## Investigation Steps

(Time box: 60 min — slightly extended from default 30 because Q1+Q2 are bundled.)

### Part A — Q1 (rule gap)

1. **Re-read `investigate-023` end-to-end** + its 6-anti-pattern detector in `orchestrator/src/tester-diff-audit.ts`. Confirm the inverse class (write-not-asked-for test) is genuinely uncovered.
2. **Grep for "brief.md" or "out of scope" or "Production — NOT deployed" patterns** that already exist in tester / builder system prompts. Likely zero — confirm.
3. **Decide rule shape (Q1)**: pick from (a)/(b)/(c) above. Document the trade-offs. Default lean: hybrid — brief-scoped-out is a HARD CONSTRAINT (rule + audit) AND brief-silent gets an `enrichmentSuggestion[]` advisory field (soft).
4. **Sketch the audit detector** (analogous to `tester-diff-audit.ts`): given the tester's new test file diff + the brief.md content, detect tests that exercise scenarios the brief scoped out. The simplest heuristic v1: tester test file contains a `process.env.NODE_ENV = "production"` literal AND brief.md contains either "Production — NOT deployed" OR `--- production scope: deferred ---` marker → fail the audit.
5. **Sketch the prompt update** for `.claude/agents/tester.md` + `.claude/skills/tester/SKILL.md`: add a §Brief scope-out section pointing at the rule.

### Part B — Q2 (observability gap)

1. **Read `orchestrator/src/invoke-agent.ts` end-to-end** focusing on the return path. Confirm zero persistence of (input prompt, raw assistant response, structured return JSON, errors{}, genuineProductBugs[], retry context).
2. **Audit existing run-state directory shape**: `.claude/state/{runId}/` currently has counters / pid / paused / progress / rate-limit / stall. Confirm there's no per-dispatch artifact dir.
3. **Decide persistence shape**: a candidate layout —
   - `.claude/state/{runId}/dispatches/{featureId}/{agent}-{taskId}-attempt-{N}.json` containing `{ dispatchedAt, completedAt, input: { prompt, retryContext }, output: { taskStatus, genuineProductBugs, errors, lastWritingAgent }, costUsd, model }`.
   - Retention: keep last-N per feature (cap at 5? per `task-retry: 3` ceiling that gives one extra slot).
   - Prompt + retryContext may be large; consider hashing the system prompt and storing only the user-message + retryContext payload. Confirm size budget — if a typical dispatch payload is < 50 KB, last-5 per (feature × agent) is bounded.
4. **Audit downstream consumers**: does any factory code currently expect transcripts to NOT exist (e.g. for cleanup, for git ignore)? Add a `.gitignore` entry for the new path if needed.
5. **Sketch the wire-up**: minimum touchpoints — one `writeJsonAtomic` call in `invoke-agent.ts` after the agent returns + before the caller folds in the result.

### Part C — Cross-cut

1. **Estimate cost**: rough order-of-magnitude on how many failed dispatches per Mode B run could surface via transcripts (use the recent reading-log-01 / gotribe-tribe-directory / gotribe-tribe-membership runs as data points). If transcripts would have cut N hours of post-hoc operator time per run, the persistence-layer cost (disk + GC) is trivially worth it.
2. **Decide bundling**: should Q1 and Q2 ship as one bug plan or two? Likely two — they're independently shippable and the Q1 rule update doesn't require the Q2 persistence layer (just makes diagnosis nicer).

## Findings

### Part A — Q1 rule gap (CONFIRMED)

**A.1 Inverse class uncovered.** `orchestrator/src/tester-diff-audit.ts:29-35` detects exactly 6 anti-patterns — all variants of "tester reshapes a test until a buggy build passes" (`seed-data-shape`, `url-substitution`, `assertion-loosening`, `removed-assertions`, `long-sleep`, `type-coercion-fixture`). None checks the inverse — tester _adding_ assertions for behavior the brief never requested.

**A.2 Prompts don't cover brief-scope-out.** `.claude/agents/tester.md:114` actively encourages enrichment ("Edge-case unit tests… targeting failure modes builders explicitly NOT-in-scope") with NO instruction to consult `brief.md` first. `tester.md` references "scope" only in the lane-discipline sense (`:17`, `:104`, `:110`). `.claude/skills/tester/SKILL.md` only references the brief via `--feature-id`'s `brief_reference` (`:107`); no scope-out consultation step.

**A.3 Rule shape: hybrid.** Brief-scoped-out (explicit "Production — NOT deployed") = HARD CONSTRAINT (rule + audit). Brief-silent (defensive guard suggestion) = advisory `enrichmentSuggestion[]` field (surfaced to reviewer, doesn't block). Mirrors investigate-023's M-A + M-D pattern (prompt rule + mechanical audit).

**A.4 Audit detector heuristic is sound.** v1 fires on `process.env.NODE_ENV = "production"` literal in new test file AND brief.md matches one of:

- `/Production\s*[—-]+\s*NOT deployed/i` (confirmed at `projects/gotribe-auth-signup/brief.md:131`)
- `/(?:NOT|not)\s+deployed/i`
- `/--- production scope:\s*deferred ---/i` (proposed marker)
- `/Production[^.\n]*out of scope/i`

False-positive risk low — `NODE_ENV = "production"` in a `.test.ts` outside this anti-pattern is rare. Mitigation if it ever fires wrongly: tester populates new `enrichmentSuggestion[]` (warning, not block).

**A.5 Prompt update placement.** `tester.md` — new §"Brief scope-out — HARD CONSTRAINT" between the existing §"Six anti-patterns…" (`:67-80`) and §"Type-error-fix-recipe" (`:82`). `tester/SKILL.md` — between §"Hard constraint — test files only (bug-024)" (`:29-44`) and §Steps (`:46`). `testing-policy.md` — new §"Spec-enrichment scope-out — CONSTRAINT" sibling to §"Genuine product bug — CONSTRAINT (bug-024)".

**A.6 Existing infrastructure.** `docs/brief-capabilities.json` enumerates IN-scope capabilities (`{id, source: brief.md#N, category}`) but has no `scopedOut[]` field. `docs/tasks-coverage.json` has `deferred[]` (PM-side approval, not scope-out). Schema extension to add `scopedOut[]: [{summary, source, reason}]` gives the audit a structured target instead of regex-grepping prose — recommended but optional for v1.

### Part B — Q2 observability gap (CONFIRMED)

**B.1 Zero per-dispatch persistence confirmed.** `invoke-agent.ts` has 6 `writeFileSync` calls; ZERO persist dispatch transcripts. The success-path return at `:1949-1958` hands the parsed result to the caller in-memory and exits. The 5 other return paths (`:1512` config-fail, `:1819` stall-timeout, `:1835` query-threw, `:1850` no-result, `:1878` non-success subtype, `:1899` parse-fail) — all symmetric. Built `prompt` (`:1603`), SDK result (`:1612`), parsed output (`:1887`), and `retryContext` (`:2187`) all dropped on the floor. The only per-dispatch breadcrumb is `writeStallLogBreadcrumb()` (`:1775-1782`) which fires ONLY on abort and writes 6 fields (no prompt, no output).

**B.2 Run-state shape.** 6 files in `.claude/state/{runId}/`: `counters.json`, `feature-graph-progress.json`, `orchestrator.pid`, `paused.json`, `rate-limit-events.ndjson`, `stall-log.json`. **No `dispatches/` subdir exists.**

**B.3 Layout decision.** `{agent}-attempt-{N}.json` (one file per DISPATCH, not per task — a single backend-builder call covers N tasks). Store `taskIds: string[]` inside the JSON. Schema:

```json
{
  "dispatchedAt": "...",
  "completedAt": "...",
  "agent": "tester",
  "featureId": "feat-email-stub",
  "taskIds": ["email-edge-tests"],
  "attemptN": 2,
  "input": { "prompt": "...", "retryContext": {...}, "preLoadedContext": {...} },
  "output": { "taskStatus": {...}, "errors": {...}, "genuineProductBugs": [...], "reviewerOutput": {...}, "lastWritingAgent": "...", "skippedReason": "...", "abortReason": "..." },
  "costUsd": 0.42,
  "model": "claude-sonnet-4-6",
  "modelEffort": null
}
```

**B.4 Size + retention.** Typical per-dispatch `prompt` is 2-15 KB (agent-specific user message — system prompt is byte-identical via SDK caching and need not be duplicated). 12 features × ~5 dispatches × ~20 KB = ~1.2 MB per run. Unbounded retention. Negligible vs `node_modules/`.

**B.5 Downstream consumers safe.** `dag-status.mjs:55-92` walks `.claude/state/<runId>/` but filters via `isDirectory()` then probes for `counters.json` per child — a `dispatches/` sibling directory is inert (no `counters.json` inside). No cleanup walkers found. `.claude/state/` already in project root `.gitignore:1`; no per-run state committed today.

**B.6 Wire-up — Option A (try/finally with mutable record).** Declare `let transcript = {...}` before SDK try-block (~line 1614), augment in each branch, emit via `writeDispatchTranscript(cfg, transcript)` in a `finally` after `clearTimers()`. Captures abort/timeout dispatches too. Mirror `writeStallLogBreadcrumb` (`:176-198`): guarded by `if (!cfg.pipelineRunId) return`, `mkdirSync(recursive)`, best-effort try/catch swallow. `costUsd` known at write time across all return paths (success `result.total_cost_usd` `:1858`, error paths 0, non-success subtype `:1881`). Atomic-write idiom already in `state-persistence.ts:65-67` (`writeFileSync(tmp) + renameSync`).

**B.7 Prior art.** `perceptual-review.ts:439` threads an `outputPath` to the agent so the agent writes its findings JSON itself — opposite direction (agent-authored, not orchestrator-captured). No existing orchestrator-side per-dispatch helper.

### Part C — Cross-cut decisions

**C.1 Bundling.** Ship as **two independent bug plans**, in this order:

1. **bug-XXX Q2 transcripts** first (small-medium, ~120 LOC code + ~80 LOC tests). Pre-requisite multiplier: makes Q1's regression test easier to write (can assert the transcript captures the enrichmentSuggestion field) AND makes ALL future tester/builder/reviewer failure diagnoses cheaper.
2. **bug-YYY Q1 spec-enrichment rule** second (small-medium, mostly prose updates + one new detector). Q1 doesn't need Q2 functionally, but the empirical-motivator reference becomes "transcript at `.claude/state/{runId}/dispatches/feat-email-stub/tester-attempt-2.json` shows tester wrote the contested test" which is much more actionable than "infer from worktree state".

Both fit in one work session (~2-4 hrs combined including tests). Combined affected-files count ~10. No cross-package schema migrations beyond an additive `attemptN` field on `InvokeAgentArgs`.

**C.2 Resume-block scope.** Both fixes need to land BEFORE `/resume-build gotribe-auth-signup` so the remaining in-flight features (`feat-jwt-tokens` tester pending, `feat-test-seed-endpoints` reviewer pending) benefit from transcripts + the spec-enrichment audit. If a tester on resume writes a similar enrichment test for an unspecified scenario, the audit fires immediately instead of burning the retry budget.

## Recommendation

File two bug plans (in order), implement both, archive this investigation, then resume.

1. **`bug-132-orchestrator-dispatch-transcripts`** — implement Q2 per the B.3/B.6 sketch.
   - Affected files: `orchestrator/src/invoke-agent.ts` (primary, ~80 LOC), `packages/orchestrator-contracts/src/invoke-agent.ts` (add `attemptN?: number` to `InvokeAgentArgs`), `orchestrator/src/feature-graph.ts` + `orchestrator/src/fix-bugs-loop.ts` (thread attemptN from caller — derivable from `ctx.retryCounters`), `orchestrator/tests/invoke-agent.test.ts` (~80 LOC of tests covering all 7 return paths).
   - Risk: low — additive feature, no migration of existing state files, guarded by `cfg.pipelineRunId` existence.

2. **`bug-133-tester-spec-enrichment-scope-out`** — implement Q1 per the A.3/A.4/A.5 sketch.
   - Affected files: `.claude/rules/testing-policy.md` (new §"Spec-enrichment scope-out — CONSTRAINT" section), `.claude/agents/tester.md` (new §"Brief scope-out — HARD CONSTRAINT" between :80 and :82), `.claude/skills/tester/SKILL.md` (mirrored section between :44 and :46), `orchestrator/src/tester-diff-audit.ts` (new `detectBriefScopedOutEnrichment()` pass), `packages/orchestrator-contracts/src/tester.ts` (add `enrichmentSuggestion[]: { testFile, testName, summary }[]?` to `TesterOutput`), `orchestrator/tests/tester-diff-audit.test.ts` (regression test reproducing gotribe-auth-signup case).
   - Risk: low — soft (prompts) + hard (audit) layered identically to investigate-023's pattern.
   - Optional follow-up (defer if time-pressed): `docs/schemas/brief-capabilities.schema.json` schema bump to add structured `scopedOut[]` field, removing the need for regex-greping `brief.md` prose. Not required for v1.

3. After both bugs ship + tests green, archive this investigation with outcome `success`.

4. Then `/resume-build gotribe-auth-signup`.

## Attempt Log

### Attempt 1 — 2026-05-19 — Findings completed in 1 session

Parts A + B run in parallel via general-purpose subagents. Both surfaced concrete affected-files lists + risk assessments. Part C synthesized into 2-bug recommendation. Time elapsed: ~10 min subagent wall time + ~5 min synthesis. Time-box (60 min) under-utilized — investigation was tractable because gotribe-auth-signup provided a clean empirical case + investigate-023 + tester-diff-audit.ts gave well-defined precedent.

## Cross-references

- `plans/active/investigate-023-tester-prefers-spec-fixes-over-flagging-product-bugs.md` — the prior tester-rule investigation; this one is the inverse class
- `plans/archive/bug-024-tester-modifies-source.md` — the constraint that produced the allowed-paths discipline
- `plans/active/bug-121-feature-graph-ignores-tester-genuine-product-bugs.md` — the bug-121 routing layer this anti-pattern interacts with
- `.claude/rules/testing-policy.md §Genuine product bug — CONSTRAINT (bug-024)` — the rule doc that needs a sibling §Spec-enrichment scope-out CONSTRAINT
- `orchestrator/src/tester-diff-audit.ts` — the structural-precedent for the new audit detector
- `orchestrator/src/invoke-agent.ts` — the persistence-layer touchpoint for Q2
- `projects/gotribe-auth-signup/brief.md:131` — the canonical "Production — NOT deployed" line that the tester ignored
- `projects/gotribe-auth-signup/.claude/worktrees/feat-email-stub/apps/api/src/lib/email.edge-cases.test.ts:217-228` — the contested tests (uncommitted)
- `projects/gotribe-auth-signup/.claude/state/2a03d5f5-538f-47d0-9ed6-fcdd744df856/counters.json:14` — the smoking-gun retry counter
