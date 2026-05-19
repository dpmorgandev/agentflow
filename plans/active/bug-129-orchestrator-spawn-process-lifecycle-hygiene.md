---
id: bug-129-orchestrator-spawn-process-lifecycle-hygiene
type: bug
status: draft
author-agent: null
created: 2026-05-19
updated: 2026-05-19
parent-plan: null
supersedes: null
superseded-by: null
branch: fix/orchestrator-spawn-process-lifecycle-hygiene
affected-files:
  - orchestrator/src/invoke-agent.ts
  - orchestrator/src/feature-graph.ts
  - orchestrator/src/cli-runner.ts
feature-area: orchestration
priority: P1
attempt-count: 0
max-attempts: 5
error-message: |
  C:\...\.claude\worktrees\feat-public-tribe-surface\apps\web — The process cannot access the file because it is being used by another process.
reproduction-steps: |
  1. Run /start-build on a project where feature builds spawn pnpm/vitest/playwright/tsc child processes.
  2. Let the orchestrator exit (success, error, or operator pause).
  3. Try to `git worktree remove --force .claude/worktrees/<feat-id>` or `rm -rf` on the worktree dir.
  4. Observe: "Directory not empty" / "EBUSY" / "Filename too long" errors.
     Running `Get-Process node` shows 20+ lingering node.exe processes from the run.
---

# bug-129-orchestrator-spawn-process-lifecycle-hygiene: lingering child processes block worktree teardown

## Bug Description

When the orchestrator dispatches a builder/tester/reviewer agent, the agent often spawns child processes (`pnpm install`, `vitest run`, `tsc --noEmit`, `next build`, `playwright test`, etc.). After the agent returns + the orchestrator continues to the next feature, those child processes can outlive the parent agent dispatch — sometimes by hours. On Windows in particular, file locks held by lingering Node processes prevent subsequent `git worktree remove` or `rm -rf` from completing, blocking worktree teardown.

Empirical hit (gotribe-tribe-membership 2026-05-18): after the orchestrator exited, ~33 lingering `node.exe` processes were holding open files under `.claude/worktrees/feat-*/apps/web/`. `git worktree remove --force` returned "Directory not empty" and "Filename too long". `cmd /c rmdir` returned "The process cannot access the file because it is being used by another process". Only `taskkill /F /IM node.exe` (which would also kill the operator's other Claude Code sessions + editor processes) could clear them.

## Reproduction Steps

(see frontmatter `reproduction-steps`)

## Error Output

```
$ git worktree remove --force .claude/worktrees/feat-public-tribe-surface
error: failed to delete '.../feat-public-tribe-surface': Filename too long

$ cmd //c "rmdir /S /Q ...feat-public-tribe-surface"
C:\...\feat-public-tribe-surface\apps\web — The process cannot access the file because it is being used by another process.
```

## Root Cause Analysis

`orchestrator/src/invoke-agent.ts` invokes the Claude Agent SDK which spawns child processes for tool-use (bash, edit, write). The orchestrator doesn't track those PIDs and doesn't explicitly terminate them at the agent-dispatch boundary or at feature-close.

The SDK's own cleanup is best-effort — Node child processes (especially vitest in `--watch` mode, dev servers like `next dev` left running, Playwright browser children) can survive their parent if they detach OR if the parent doesn't propagate SIGTERM.

bug-061's "unconditional teardown" assumes the worktree dir is writable. It isn't, if a vitest watcher is still indexing files inside it.

## Fix Approach

1. **Track child PIDs.** Extend `invoke-agent.ts`'s wrapping of the Agent SDK to subscribe to whichever lifecycle hooks expose spawned-child PIDs. (Per `bug-009-feature-graph-and-worktree-tracking.md` if it exists; otherwise instrument via `process.on('spawn', ...)` listeners around the SDK call.)
2. **Carry PIDs in `InvokeAgentResult`.** Add `childPids: number[]` field. The orchestrator records them per-agent-call.
3. **Terminate at agent-handoff.** Before the next agent in `agent_sequence[]` is invoked, kill (SIGTERM, escalating to SIGKILL after 5s) any reported PIDs from the prior agent.
4. **Belt-and-suspenders at feature-close.** In `runCloseFeature` (or just before `git worktree remove`), enumerate any lingering child processes under the worktree's tree and terminate them. On Windows, use `taskkill /F /T /PID <pid>` (the `/T` flag terminates the process tree).
5. **Operator-facing diagnostic.** When a `git worktree remove` fails with EBUSY/lock errors, surface the PID + command line of the holding process via `handle.exe` (sysinternals) or `lsof` so the operator can act.

## Rejected Fixes

- **`taskkill /F /IM node.exe`** — kills ALL node processes including the operator's Claude Code session, other editors, etc. Catastrophic blast radius.
- **`pnpm` flag to disable all background processes** — pnpm doesn't have a comprehensive escape hatch; some tools (next dev server, playwright browser) are inherently long-running.
- **Sleep N seconds after agent-return** — fragile; doesn't catch the actual lifecycle issue.
- **Run each agent in a Docker container** — too invasive for current factory architecture.

## Validation Criteria

- Unit test: invoke an agent that spawns a known-PID child; assert the orchestrator records the PID + terminates it at handoff
- Integration test: simulate a feature build with a vitest watcher; confirm worktree teardown succeeds on Windows
- Manual: re-run gotribe-tribe-membership build with fix shipped; confirm `Get-Process node` count is the same before + after (no accumulation)

## Attempt Log

<!-- Populated automatically by agents. -->
