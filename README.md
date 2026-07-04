# foreman

A "main orchestrator" for Claude Code. You give it a **goal**; it **grills you** into a
verifiable spec, **plans** on Opus 4.8 (xhigh), then dispatches a crew of **workers, each
in its own git worktree**, reads their outputs, verifies with a real build/test, and
integrates. The orchestrator never edits product code itself; it manages workers and
reads their results.

**Two dispatch backends, same worktree isolation:**
- **Subagents (default, cheaper)** — in-process agents via Claude Code's `Workflow` tool,
  each with `isolation: 'worktree'`. Reuses the current session, so no per-worker cold start.
- **CLI workers (when isolation is needed)** — separate `claude -p` processes via
  `spawn-worker.mjs`: real independent instances that outlive the session with durable
  branches, at the cost of a full Claude Code cold-start per worker.

Either way, each worker commits to a `foreman/<name>` branch, so collect/verify/integrate
are identical regardless of backend.

This is a **Claude Code skill** (a playbook the orchestrating session follows) plus a
small Node helper for the CLI backend. No build step, no dependencies beyond `git`,
`node` ≥ 20, and the `claude` CLI.

## Files

| File | What it is |
|---|---|
| `SKILL.md` | The 6-phase orchestrator playbook: grill → plan → dispatch → collect → verify → integrate. |
| `spawn-worker.mjs` | Runs ONE worker: creates a worktree+branch, runs `claude -p` (autonomous, budget- & time-capped), commits the work, writes a result JSON. |
| `SPEC.template.md` | The **dynamic spec** the orchestrator instantiates per run and keeps updated live (status, task table, checked-off criteria, cost, progress log). |

## How a run goes

1. **Grill** (always) — interview + codebase inspection → a written, verifiable SPEC.
2. **Plan** (Opus xhigh) — decompose into the smallest non-overlapping worker tasks.
3. **Dispatch** — pick a backend (subagents by default; CLI workers when isolation is
   needed). Each task runs in its own worktree and commits to `foreman/<name>`.
4. **Collect** — read each worker's result (Workflow return, or `<name>.result.json`) + diff.
5. **Verify** — run the real build/test; a criterion is only checked when it actually passes.
6. **Integrate** — merge branches one at a time, re-verify, report, clean up worktrees.

## CLI-worker command (Backend B)

The subagent backend (Backend A) is driven by the `Workflow` tool from the skill. The CLI
backend uses the helper:

```bash
node spawn-worker.mjs \
  --name <slug> --repo "<repoRoot>" --base <branch> \
  --model <sonnet|opus> --effort <low|medium|high> --budget 2.0 \
  --idle-ms 600000 --copy "apps/v3/.env" \
  --run-dir "<sharedRunDir>" --prompt-file "<taskPromptFile>"
```

Key flags: `--copy` copies gitignored runtime files into the fresh worktree (e.g. a
build-critical `.env`); `--timeout-ms` kills a hung worker. Prompt is read from stdin/
`--prompt-file` to avoid argv quoting. `--dry-run` exercises the git plumbing without
calling (or paying for) `claude`.

## Auth & limits

Workers inherit your `claude` login. On a **Max/Pro subscription** they share the **same
rate-limit pool** as your interactive session — N parallel workers exhaust it ~N× faster,
so keep the crew small (≤ ~4). `--budget` is a runaway stop, not a billing guard on a
flat-rate plan. Set `ANTHROPIC_API_KEY` only if you *want* workers billed to a metered API
account instead.

## Install (Windows)

The skill lives in this repo; Claude Code loads it from `~/.claude/skills/foreman`. Point
that at this repo with a junction (no admin needed):

```powershell
cmd /c mklink /J "$env:USERPROFILE\.claude\skills\foreman" "C:\Users\USER\Desktop\AI\foreman"
```

Then invoke it in any git repo with `/foreman <goal>`.

## Credits

- Orchestration ideas (serialized git ops, env-file copy, timeouts, hierarchy) adapted
  from [mohsen1/claude-code-orchestrator](https://github.com/mohsen1/claude-code-orchestrator) (MIT).
