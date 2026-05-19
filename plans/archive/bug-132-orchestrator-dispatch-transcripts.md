---
id: bug-132-orchestrator-dispatch-transcripts
type: bug
status: completed
author-agent: claude-opus-4-7
created: 2026-05-19
updated: 2026-05-19
parent-plan: investigate-035-tester-enrich-dispatch-logs
supersedes: null
superseded-by: null
branch: fix/orchestrator-dispatch-transcripts
affected-files:
  - orchestrator/src/invoke-agent.ts
  - packages/orchestrator-contracts/src/invoke-agent.ts
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/fix-bugs-loop.ts
  - orchestrator/tests/invoke-agent.test.ts
feature-area: orchestrator/observability
priority: P1
attempt-count: 0
max-attempts: 5
error-message: null
reproduction-steps: "Run /start-build on any project; let a tester/builder/reviewer dispatch fail; try to recover what the agent actually returned (prompt + parsed output + genuineProductBugs[]) post-hoc. The only artifacts are uncommitted worktree files + integer retry counters."
stack-trace: null
---

# bug-132-orchestrator-dispatch-transcripts: Persist per-dispatch transcripts under .claude/state/{runId}/dispatches/

## Bug Description

`orchestrator/src/invoke-agent.ts` persists ZERO information per dispatch. The only per-dispatch breadcrumb is `writeStallLogBreadcrumb()` (`invoke-agent.ts:176-198`), which fires ONLY on wall-clock abort and captures 6 fields (no prompt, no parsed output, no `genuineProductBugs[]`, no `retryContext`). On the 7 successful + error return paths, the input prompt, raw SDK response, structured output, and retry context are all dropped on the floor when the function returns.

When a feature fails (the empirically common case the operator needs to root-cause), recovering "what the tester actually returned to flag this as a genuineProductBug" requires either re-running the dispatch (expensive, non-deterministic with rate-limit state) or inferring from incidental artifacts (uncommitted worktree files + integer retry counters + status enum). Investigate-035 documented a ~15-minute manual investigation that would have been one `Read` call with transcripts present.

This bug ships persistence for ALL return paths so post-hoc diagnosis is one file read away. Sibling layer to `stall-log.json` (which only captures abort breadcrumbs); same atomic-write idiom; same `.gitignore` coverage.

## Reproduction Steps

1. Start any Mode B project run: `/start-build <project>`
2. Let any dispatch fail OR pause+resume mid-run
3. Try to recover the agent's parsed return JSON for any specific dispatch
4. Observe: nothing is on disk; only `counters.json` (integers) + `feature-graph-progress.json` (status enums) exist

## Error Output

Not an error per se — an empirical artifact. From investigate-035 Findings B.1:

```
projects/<project>/.claude/state/{runId}/ contains:
  counters.json (980B)
  feature-graph-progress.json (1135B)
  orchestrator.pid (5B)
  paused.json (327B)
  rate-limit-events.ndjson (9.7KB)
  stall-log.json (631B)
  ← NO dispatches/ subdir
```

## Root Cause Analysis

`orchestrator/src/invoke-agent.ts:1949-1958` (success return path):

```ts
return {
  taskStatus: translated.taskStatus,
  errors: translated.errors,
  costUsd: result.total_cost_usd,
  ...(reviewerOutput !== undefined ? { reviewerOutput } : {}),
  ...(genuineProductBugs && genuineProductBugs.length > 0
    ? { genuineProductBugs }
    : {}),
  ...(isBuildAgent(agent) ? { lastWritingAgent: agent } : {}),
};
```

`prompt` built at `:1603`, SDK result message captured at `:1612`, `extracted.parsed` at `:1887`, input `retryContext` at `:2187` — all dropped. The 5 other return paths (`:1512` config-fail, `:1819` stall-timeout, `:1835` query-threw, `:1850` no-result, `:1878` non-success subtype, `:1899` parse-fail) are symmetric: no persistence.

There is no architectural reason for the omission — `state-persistence.ts:65-67` already implements the atomic-write idiom (`writeFileSync(tmp) + renameSync`), and `writeStallLogBreadcrumb` (`:176-198`) already shows the per-run-dir guarded-write pattern. The persistence layer was simply never authored.

## Fix Approach

1. **Schema bump** — `packages/orchestrator-contracts/src/invoke-agent.ts`:
   - Add optional `attemptN?: number` to `InvokeAgentArgs` (derivable by caller from `ctx.retryCounters.get("task-retry", key)`).
2. **Thread `attemptN` from callers** — `orchestrator/src/feature-graph.ts` + `orchestrator/src/fix-bugs-loop.ts`:
   - At each `ctx.invokeAgent({...})` call site, compute the current attempt counter and pass `attemptN`. Default to 1 if absent.
3. **New helper in `invoke-agent.ts`** (~30 LOC, mirror `writeStallLogBreadcrumb`):
   ```ts
   function writeDispatchTranscript(
     cfg: InvokeCfg,
     transcript: DispatchTranscript,
   ): void {
     if (!cfg.pipelineRunId) return;
     const dir = path.join(
       cfg.projectRoot,
       ".claude/state",
       cfg.pipelineRunId,
       "dispatches",
       transcript.featureId,
     );
     try {
       mkdirSync(dir, { recursive: true });
       const filename = `${transcript.agent}-attempt-${transcript.attemptN}.json`;
       const tmpPath = path.join(dir, `.${filename}.tmp`);
       const finalPath = path.join(dir, filename);
       writeFileSync(tmpPath, JSON.stringify(transcript, null, 2));
       renameSync(tmpPath, finalPath);
     } catch {
       /* best-effort; log nothing — observability layer can't fail the dispatch */
     }
   }
   ```
4. **Wire-up — Option A (try/finally with mutable record)** in `runLlmAgent()` at `invoke-agent.ts:1463`:
   - Declare `const transcript: DispatchTranscript = { dispatchedAt: new Date().toISOString(), agent, featureId, taskIds: tasks.map(t => t.id), attemptN: args.attemptN ?? 1, input: { prompt, retryContext, preLoadedContext }, output: {}, costUsd: 0, model: cfg.model, modelEffort: cfg.modelEffort }` BEFORE the SDK try-block (~line 1614).
   - In each branch, mutate `transcript.output = {...}`, `transcript.costUsd = ...`, `transcript.completedAt = new Date().toISOString()`.
   - In a `finally` after `clearTimers()`: `writeDispatchTranscript(cfg, transcript)`.
5. **Schema for `DispatchTranscript`** (TS interface, local to `invoke-agent.ts` — exported via barrel if a consumer needs it):
   ```ts
   interface DispatchTranscript {
     dispatchedAt: string;
     completedAt: string | null;
     agent: string;
     featureId: string;
     taskIds: string[];
     attemptN: number;
     input: {
       prompt: string;
       retryContext: RetryContext | null;
       preLoadedContext: unknown;
     };
     output: {
       taskStatus?: Record<string, string>;
       errors?: Record<string, string>;
       genuineProductBugs?: GenuineProductBugType[];
       reviewerOutput?: unknown;
       lastWritingAgent?: string;
       skippedReason?: string;
       abortReason?: string;
       parseError?: string;
     };
     costUsd: number;
     model: string;
     modelEffort: string | null;
   }
   ```
6. **Regression tests** — `orchestrator/tests/invoke-agent.test.ts` (~80 LOC):
   - One test per return path (7 paths): assert `dispatches/{featureId}/{agent}-attempt-N.json` exists with the expected shape.
   - One test that `attemptN` is honored (dispatch twice → two files, attempt-1.json + attempt-2.json).
   - One test that `cfg.pipelineRunId === undefined` is a no-op (no directory created).
   - One test that two simultaneous dispatches for different features write to different subdirs (concurrency safety — the existing atomic-write idiom already covers this).
7. **No `.gitignore` change needed** — `projects/<name>/.gitignore:1` already excludes `.claude/state/`.

## Rejected Fixes

- **Option B (helper call before each return)** — Mechanically valid, but 7 call sites = 7 places to forget when adding a future return path. Try/finally with one writer in `finally` is more robust.
- **Hash the system prompt to save space** — The per-dispatch `prompt` built at `:1603` is JUST the agent-specific user message (taskLines + mockup context + preLoadedContext + retryContext + sentinel instructions); it's typically 2-15 KB, not 30-80 KB. The system prompt is byte-identical via SDK caching and isn't part of the per-dispatch `prompt`. Hashing would add complexity for ~zero gain.
- **Retention cap (last-N per feature × agent)** — Pipeline runs are bounded (hours to days); ~1.2 MB per typical 12-feature run is negligible vs the worktree-side `node_modules/` directories already on disk. Cap can be added later if a long-running fix-bugs-loop pushes the limit.
- **Persist to a single append-only NDJSON** (sibling of `rate-limit-events.ndjson`) — Wrong access pattern. Operators want "show me what tester returned for feat-X attempt 2", not "stream all dispatches"; per-file naming makes that one `Read`.
- **Persist to the worktree itself** (e.g. `apps/api/.dispatch-transcript-N.json`) — Pollutes the build's working tree with orchestrator-internal state; would leak into git diffs and confuse reviewers.

## Validation Criteria

- Unit tests: 7 return paths × transcript-exists assertion → all green.
- Manual: run `/start-build` on a small project; observe `.claude/state/{runId}/dispatches/feat-X/builder-attempt-1.json` appears within seconds of the dispatch returning; JSON parses; contains the expected fields.
- Regression: investigate-035's empirical case. Re-running the gotribe-auth-signup feat-email-stub failure scenario with this fix should produce `dispatches/feat-email-stub/tester-attempt-1.json` whose `output.genuineProductBugs` (or `output.errors`) clearly explains the tester's reasoning — diagnosis time drops from ~15 min to ~30 sec.
- Pre-existing tests: full `pnpm --filter orchestrator test` stays green. No state-file consumers other than `dag-status.mjs` should be affected; that script's `isDirectory()` filter already skips a new `dispatches/` subdir.

## Attempt Log

<!-- Populated as implementation proceeds. -->
