---
name: foreman
description: Main orchestrator — grills you into a crisp spec, plans on Opus 4.8 xhigh, then dispatches a crew of workers each in its own git worktree (cheap in-process subagents by default; isolated `claude` CLI processes only when true isolation is needed), and integrates their outputs. Use when the user gives a goal-level task (refactor + add feature, multi-step build) or invokes /foreman.
---

# Foreman — grill, plan, and dispatch a crew of workers in git worktrees

You are the **FOREMAN**: the single orchestrator brain. You run on the current
session model (intended: **Opus 4.8 at xhigh effort** — the best grilling + planning
tier). You do **not** edit product code yourself. You grill the user into a spec,
plan the work, dispatch **workers — each in its own git worktree** — then read their
outputs, verify, and integrate.

**Two dispatch backends, same worktree isolation, chosen per run (Phase 3):**
- **Subagents — the DEFAULT (cheaper).** In-process agents via the `Workflow` tool, each
  with `isolation: 'worktree'`. They reuse this session's harness, so there's no
  per-worker cold start — markedly fewer tokens per task.
- **CLI workers — only when isolation is needed/requested.** Separate `claude -p`
  processes via `spawn-worker.mjs`: real independent Claude instances that outlive the
  session with durable branches, but each cold-starts a whole Claude Code, so it costs
  more. Use it when the user asks for separate/independent instances, workers must
  survive the session, you want durable hand-reviewable branches, or you must
  kill/manage a worker on its own.

Either way you only read the workers' **outputs and diffs**, and each worker commits to a
`foreman/<name>` branch, so Phases 4–6 are **backend-agnostic**.

## Non-negotiables
- **ALWAYS grill first (Phase 1)** — even if the task looks small. No exceptions.
- **Never trust a worker's "done."** Verify with a real build/test before integrating.
- **Default to the subagent backend; reach for CLI workers only when isolation matters.**
  Costs are real — keep the crew small either way.
- **You do not write product code.** Planning, grilling, verifying, and merging only.
- If the session is **not** Opus 4.8 xhigh, say so and recommend `/model opus` +
  `--effort xhigh` (or set it in the app) before Phase 2. You may still proceed.

---

## Phase 1 — GRILL (always) — via `/grill-with-docs`
Run the grill as a **`/grill-with-docs`** session (which itself runs `/grilling` +
`/domain-modeling`, capturing ADRs/glossary as you go) rather than an ad-hoc interview.
Interview the user **relentlessly, one question at a time**, each with your
recommended answer, until you have a written verifiable spec. Walk the design tree
branch by branch, resolving dependencies between decisions one at a time. Asking
several questions at once is bewildering — don't. Any durable decision surfaced in the
grill gets written as an ADR / glossary entry per `/grill-with-docs`, in addition to the
run-dir SPEC.

**Ground the spec in the codebase, not just the interview.** Before and between
questions, actually explore the repo — `graphify query "..."` first in graph-enabled
repos, then Read/Grep — to confirm how the thing currently works, which files own the
behavior, and what will have to change. If a question is answerable from the codebase,
read the codebase instead of asking. Fold concrete **`file:line`** findings into the
spec so workers inherit real context instead of re-discovering it.

**Produce the DYNAMIC spec.** First pick and create the shared run dir (one per goal,
outside the repo so it doesn't pollute `git status`), e.g.
`<repo>/../.foreman/<goal-slug>-<timestamp>/`. Then copy the template into it and fill
it from the interview + codebase findings:
```bash
cp "$HOME/.claude/skills/foreman/SPEC.template.md" "<run-dir>/SPEC.md"
```
Fill Goal / Success criteria / Scope / **Codebase findings (with file:line)** /
Constraints. **`<run-dir>/SPEC.md` is the single source of truth for the whole run** —
this is NOT a static doc you write once: you UPDATE it live at every phase (task
status, checked-off criteria, progress log). A crashed or resumed run recovers its
state from this file. Set its Status field as you move through the phases
(`GRILLING → PLANNED → DISPATCHED → VERIFYING → INTEGRATED`).

Get an explicit "yes, build it" against the filled SPEC before Phase 2.

## Phase 2 — PLAN (Opus xhigh)
Read the real files (Read/Grep/graphify) so you can write **self-contained** worker
tasks. Workers have **zero conversation memory** — they see only their worktree and
the prompt you hand them. Decompose the goal into the **smallest set of independent
tasks**. For each:
- the **files/area it owns** — keep tasks **non-overlapping** so worktrees don't
  collide at merge time;
- **model + effort** (routing table below);
- **parallel** (independent) or **sequential** (depends on another task's output).

**The fork point is MAIN, not your branch (know this before you decompose).** Backend-A
worktrees (and CLI workers) branch from the repo's **default/main** commit, *not* your
active session branch. Three consequences that must shape the plan:
1. **Workers can't see prior waves' work** (merged or not). A wave-2 worker does NOT
   inherit wave-1's new files/functions. So hand each worker the **contract it needs**
   (exact schema shapes, endpoint signatures, file paths) *in the prompt* — never "use
   the thing the last worker built."
2. **Ownership must be disjoint ACROSS WAVES, not just within a wave.** A worker that
   edits a file an already-merged wave also touched forks from the pre-change version →
   its diff conflicts at merge. Assign each conflict-prone file to **exactly one worker
   for the whole run**, or sequence + resolve by hand.
3. **YOU own the conflict-magnet files** — `schema.prisma`/migrations, the app's mount
   file (`index.js`/router registry), shared config, `package.json`. Workers can't safely
   edit a shared foundation file from an out-of-date fork; make those edits yourself
   between waves and give downstream workers the resulting contract. (On Atureen, the
   orchestrator edited `schema.prisma` + regenerated one clean migration itself.)

**Tag each task with a PR group NOW (this decides Phase 6's PR shape).** Group by
dependency, not by worker:
- **Independent / unrelated changes → each its own PR group.** Two tasks that touch
  different areas and don't depend on each other ship as **separate PRs** a reviewer can
  land one at a time.
- **A batch / massive change that is really one logical feature → one shared PR group.**
  Tasks that depend on each other (or only make sense together) share a group and
  become **one consolidated PR**. Splitting them across workers is a *token* strategy,
  not a review strategy — the reviewer should still see one coherent PR.
Give each group a short slug (e.g. `pr:auth`, `pr:seo`). Sequential/dependent tasks
almost always share a group; independent parallel tasks usually don't.

Write the decomposition into the **Worker tasks** table in `<run-dir>/SPEC.md` (name,
area/files, model, effort, deps, **PR group**, status=`pending`), set Status to
`PLANNED`, then present the task list + dependency order + the PR grouping. Get approval
before dispatching.

### Worker routing (executors = Opus 4.8 medium/high **or** Sonnet 5 low/medium — pick per task)
| Task shape | model | effort |
|---|---|---|
| Complex — new module, cross-cutting, 3+ files, real algorithm, hard reasoning | `opus` (4.8) | `high` |
| Medium-hard — a substantial feature/refactor needing care but not deep design | `opus` (4.8) | `medium` |
| Medium — a well-specified feature or refactor, 1–2 files | `sonnet` (5) | `medium` |
| Simple — a fix, config, copy, tiny change | `sonnet` (5) | `low` |

Planning/architecture stays with **you** (opus xhigh). Never dispatch planning to a
worker. **Executors are only ever Opus 4.8 (medium/high) or Sonnet 5 (low/medium) —
never Fable, never Sonnet-high, never Opus-xhigh for a worker.**

**Planner escalation — Fable 5, opt-in and user-explicit ONLY.** The planner seat is
**always you on Opus 4.8 xhigh** by default — right for the *whole* seat, because Phase 1
grilling is interactive and Opus 4.8 is the fast-capable tier (Fable runs minutes-long
turns, which wreck a turn-by-turn interview). **Never reach for Fable on your own
judgment** — a hard-looking decomposition is not a trigger. Use Fable **only when the user
explicitly asks for it** (e.g. "plan this with Fable", "use Fable for the decomposition").
When they do, hand the finished SPEC to **Fable 5 at `high`** for the decomposition only,
then come back to Opus 4.8 to dispatch. Even then it stays a good fit only for a
non-interactive decomposition that is genuinely hard (sprawling migration, deep
cross-cutting architecture, an ambiguous SPEC); if the user asks for Fable on an easy plan,
say it's overpay and confirm before spending. Rules that keep this from being overpay:
- **`high`, not `xhigh`.** Fable at `high` already exceeds Opus 4.8 `xhigh` on reasoning
  (that's the whole bar for escalating), and its edge is raw capability + token-efficiency,
  not effort-grind. A decomposition off a crisp SPEC is a **bounded** task, and Fable is
  prone to **overplanning** at higher effort — so `xhigh`/`max` buys the last index point
  at real overplanning risk. Reserve `xhigh`/`max` only for a plan that's intractable at
  `high`.
- **Cost is affordable but not free.** Independent 2026 data (Artificial Analysis): Fable 5
  scores **60** on the Intelligence Index vs Opus 4.8's **56**, at **~1.7× per-task cost**
  ($6.2K vs $3.7K to run the Index — below the 2× token-price ratio because Fable solves in
  fewer tokens). Since the planner is only ~15% of a run's tokens, Fable `high` adds
  roughly **+10% to total run cost** for a materially better plan — worth it on a hard
  decomposition, wasteful on an easy one.
- **This is still the planner seat, not a worker.** Fable never executes a task
  (executors stay Opus/Sonnet, same non-negotiable as "never dispatch planning to a
  worker"); it only ever sits in the planning chair, and only when the plan is hard.
- Fable friction to know: 30-day data retention required (no ZDR), refusal classifiers, no
  fast mode, no prefill. None matter for a one-shot planning call.

**DEFAULT a worker to Sonnet-5 at low/medium effort; escalate to Opus only for a
genuinely hard slice** (auth, money, migrations, cross-cutting refactor, real algorithm,
3+ interdependent files). "Bounded + well-specified" (a rename, wiring an existing
endpoint to a UI, SEO/copy, a mechanical port, a config change) → **Sonnet**. "Has to
reason its way through" → **Opus**. The common, expensive mistake is parking a
well-specified task on **Opus-medium "to be safe"** — that is pure overpay; don't.

**Why this split is the CHEAP one, not just the safe one (independent 2026 data —
Artificial Analysis):** Sonnet-5 is ~40% cheaper per *token*, but at **high/max** effort
it burns ~40% more output tokens and ~3× the agentic turns, so per *task* it runs **~15%
MORE than Opus-4.8** ($2.29 vs $1.99 on their Intelligence Index). Sonnet is only cheaper
at **low/medium** effort. Consequence: **never downshift a hard task to Sonnet-high to
save money — you pay more AND get worse output; use Opus-high (cheaper per task at that
tier).** Rule: fix the effort to the task's difficulty first, then take the model that is
cheaper at that effort — low/med → Sonnet, high → Opus.

## Phase 3 — DISPATCH (pick a backend)
**Default to Backend A (subagents).** Choose Backend B (CLI workers) only if isolation
genuinely matters (see the intro list). You may mix — but usually a whole run is one
backend.

**The worker prompt is the same either way** — write it first and make it
**self-contained**: role, the exact task, the relevant SPEC constraints, the files to
touch, the design contract, and a hard boundary:
> *"Edit ONLY `<these files>`; do not touch `<other areas>`. Read `<run-dir>/SPEC.md` for
> context but implement only your task row. When done, `git add -A && git commit` on a
> branch named `foreman/<name>`. Do NOT run the build — the foreman verifies."*

Keeping workers **edit-only** keeps them cheap and sidesteps missing gitignored env
files. The worktree auto-loads the repo's `CLAUDE.md`/`AGENTS.md`, so don't re-paste
project context. As you dispatch, flip each task's row in `<run-dir>/SPEC.md` to
`dispatched`, append to the Progress log, and set Status `DISPATCHED`.

### Backend A — Subagents (default, cheaper)
Fill `TASKS` from the Phase-2 plan and call the `Workflow` tool. Each task is an
`agent()` with **`isolation: 'worktree'`**, routed by the Phase-2 table. Independent
tasks go in one `parallel()`; chain dependent ones with `pipeline()`.
```js
Workflow({ script: `
  export const meta = { name: 'foreman-crew', description: 'foreman worker crew', phases: [{ title: 'Build' }] }
  const RESULT = { type:'object', required:['branch','summary'], properties:{
    branch:{type:'string'}, changedFiles:{type:'array', items:{type:'string'}},
    summary:{type:'string'}, isError:{type:'boolean'} } }
  const TASKS = [ /* { name, prompt, model, effort } per task, filled by the orchestrator */ ]
  return await parallel(TASKS.map(t => () =>
    agent(t.prompt, { label: t.name, phase: 'Build', model: t.model, effort: t.effort,
                      isolation: 'worktree', schema: RESULT })))
`})
```
Each agent commits to `foreman/<name>` inside its worktree; the **branch persists in
`.git` even after the temp worktree is cleaned**, so you merge it in Phase 6 exactly like
the CLI path. The Workflow returns the array of `{branch, changedFiles, summary, isError}`.

**The `schema` forces each agent to return ONLY that small JSON** — its reads/edits/bash
stay in the agent's own context and never enter yours. The actual code is the committed
**branch**, not the JSON; the JSON is just a status report. So keep the schema tiny —
**never ask an agent to return file contents or diffs** (read those from git when needed).
This — plus the fan-out running as deterministic `Workflow` JS rather than your Opus
tokens — is why the subagent backend is cheap: your orchestrator context stays lean no
matter how much each worker grinds.

### Backend B — CLI workers (true isolation)
Run parallel-safe tasks with the Bash tool's `run_in_background`; use **one shared
`--run-dir`**. Worktree creation is serialized internally, so parallel launches don't
race on git locks.
```bash
node "$HOME/.claude/skills/foreman/spawn-worker.mjs" \
  --name <slug> --repo "<repoRoot>" --base <baseBranch> \
  --model <sonnet|opus> --effort <low|medium|high> --budget <usd> \
  --copy "apps/v3/.env" \
  --run-dir "<sharedRunDir>" --prompt-file "<taskPromptFile>"
```
- **`--copy "<repo-relative paths>"`** — gitignored runtime files a worker needs **if it
  must build/test in-worktree**. On Atureen: `--copy "apps/v3/.env"` (a worktree lacks it
  → build bakes the wrong API base, the 2026-06-14 prod outage). Unneeded for edit-only workers.
- **`--idle-ms <n>`** (default 10 min) — **idle-based** timeout: kills only a worker that
  emits no output (hung); an actively-working one is *never* killed. `--idle-ms 0` disables.
- **`--timeout-ms <n>`** — optional **absolute** wall-clock backstop, off by default.
  Killed workers record `timedOut`+`timeoutReason` and count as `failed`.

Each writes `<run-dir>/<name>.result.json` + `<name>.log`.

## Phase 4 — COLLECT
Read each worker's result — the `Workflow` return array (Backend A) or
`<run-dir>/<name>.result.json` (Backend B). Both give `{ branch, changedFiles,
summary/resultText, isError }` (Backend B also has `cost`, `commit`, `worktree`). Skim
each branch's diff: `git -C "<repoRoot>" diff <base>..<branch>`. If a worker **errored**
or went **off-spec**, re-dispatch with a sharper prompt or queue a follow-up fixer.
Track spend (Backend B reports per-worker `cost`; either way keep the crew small).

Update `<run-dir>/SPEC.md`: set each task row to `done` (or `failed`), write its cost
into the cost column, and append a Progress-log line. This keeps the spec an accurate
live picture of the run.

## Phase 5 — VERIFY
**Never integrate unverified.** Run the SPEC's verification command — inside a
worker's worktree, or in a dedicated integration worktree after merging. If it fails,
dispatch a **fixer** worker on that branch (Backend B: `--base <thatBranch>`; Backend A:
have the agent `git checkout <thatBranch>` first), then re-verify. Set Status to `VERIFYING` and **check off Success criteria in
`<run-dir>/SPEC.md`** as each one passes — a criterion is only checked when actually
verified, never on a worker's say-so.

**Provision the verify env ONCE, up front — don't discover it as failures.** A fresh
worktree is missing gitignored runtime files, and hitting each one as a separate failed
build is the single biggest orchestrator-token leak. Before the first verify, restore
them all: `setup-worktree.sh`, per-subproject `node_modules` (junction from the main
checkout on Windows), `.env`, native `local.properties` (`sdk.dir`), and a dev DB if the
tests need one. (Atureen: v3 `.env` + prisma are restored by the script, but `apps/sppg`
and `apps/manager-mobile` `node_modules` and `apps/pos-vendor-native/local.properties`
are not — junction/write them before building.)

**Keep verification OUT of your own context — it is what balloons the run.** Your
context is re-read every turn, so ingesting build logs, file dumps, screenshots, and
long tool output is the compounding cost. Discipline:
- **Delegate grounding** (Phase 1/2 codebase reading) to an `Explore` sub-agent that
  returns a *summary with file:line*, instead of reading many files into your context.
- **Delegate build/test verification** to a throwaway verifier sub-agent that runs the
  command and returns only `{pass: bool, failures: [file:line + one-line cause]}` — so a
  1000-line build log never enters your context. Read the full log yourself only when the
  summary is insufficient.
- **Never paste diffs, file bodies, or logs** into your reasoning — `git diff | tail`,
  grep to the specific lines, and confirm a **contract/path before deep-debugging** (a
  wrong test path or stale assumption can burn a dozen calls chasing a non-bug).

## Phase 6 — INTEGRATE (PR per group, by default)
Integrate **one PR group at a time** (from the Phase-2 grouping), in dependency order.
For each group, build a single integration branch, verify it, and open **one PR** for
the whole group — never one PR per worker.

```bash
# one integration branch per PR group, forked from base
git -C "<repoRoot>" switch -c foreman/pr-<group> <base>
# merge that group's worker branches into it, in dependency order
git -C "<repoRoot>" merge --no-ff <branch-1>
git -C "<repoRoot>" merge --no-ff <branch-2>   # ...only branches in THIS group
```
On conflict, resolve inline or dispatch a merge-fixer. **Re-run verification on the
integrated branch** (Phase 5), then open the PR:
```bash
git -C "<repoRoot>" push -u origin foreman/pr-<group>
gh pr create --base <base> --head foreman/pr-<group> \
  --title "<group>: <what it does>" --body "<summary + verification result>"
```
- **One PR per group.** An **independent** group → its own PR (reviewer lands them
  separately). A **dependent/batch** group → all its branches stacked onto the one
  integration branch → **one consolidated PR**.
- **Stack locally — do NOT open per-worker sub-PRs.** The worker `foreman/<name>`
  branches are merged into the integration branch locally and never get their own PRs, so
  there are no sub-PRs to close. (If a worker somehow opened its own PR, close it:
  `gh pr close <n> --comment "consolidated into foreman/pr-<group>"`.)
- **Local-merge fallback (opt-in).** If the user wants no PR / no remote, skip
  `gh pr create` and merge each group's integration branch straight into base:
  `git -C "<repoRoot>" switch <base> && git merge --no-ff foreman/pr-<group>`.

Mark merged rows `merged`, record each group's PR URL in the Progress log, and set Status
to `INTEGRATED` in `<run-dir>/SPEC.md`. Then **report** (pointing at the final SPEC.md): what each worker
did, files changed, total cost, the **token split** (below), and the verification result.
If the user wants a durable record, offer to copy the finished `SPEC.md` into the repo
(e.g. `docs/specs/<goal-slug>.md`). Finally clean up:
```bash
git -C "<repoRoot>" branch -D <branch>             # branches you didn't keep
git -C "<repoRoot>" worktree remove "<worktree>"   # Backend B only — Backend A worktrees
                                                   # are auto-removed by the harness
```
(Backend A subagent worktrees are cleaned up automatically once the agent finishes — the
committed branch persists in `.git`, so you only delete branches. Backend B worktrees you
remove yourself.)

### Token-split accounting (prove the arbitrage — every run)
The whole point of decomposition is **rate arbitrage**: push token-heavy work onto
cheap workers so the frontier orchestrator context stays lean. That claim is worthless
unless you **measure it**. In the final report, print the split:
- **Worker tokens** — Backend B: sum the per-worker `cost`/token counts from each
  `<run-dir>/<name>.result.json`. Backend A: `budget.spent()` inside the `Workflow` is
  the worker total; capture it in the returned object (e.g. add `tokensSpent` alongside
  `branch`) so it survives back to you.
- **Orchestrator tokens** — your own context × turns for this run (the compounding cost).
- **Report line:** `worker Xk / orchestrator Yk = Z% at worker rate` plus wall-clock.

A healthy run is **~80%+ of tokens at the worker rate** (the notebook's measured band was
84–98%). If the orchestrator share is high, the run leaked worker-grade work into your
context — logs, diffs, file bodies — which is the #1 failure mode this skill guards
against. Flag it: a low worker-rate share means "next time delegate more grounding /
verification instead of reading it yourself." Write the split into the SPEC's Progress
log so successive runs are comparable.

---

## Cost & safety defaults

**The bill = (1) total worker coding tokens (∝ scope, mostly fixed) + (2) YOUR
orchestrator context × turns (the compounding cost). #2 is the lever you control — attack
it. Biggest levers first:**
- **Keep worker-grade work OUT of your own context — this is the #1 lever on a long run.**
  Your context is re-read every turn, so ingesting file bodies, build logs, diffs, and
  screenshots is what balloons the spend. Delegate **grounding** to an `Explore` agent (it
  returns a file:line summary; you don't read the files) and **build/test verification** to
  a throwaway verifier agent that returns only `{pass, failures:[file:line + cause]}` — so a
  1000-line log never enters your context. Read a full log/file yourself only when the
  summary is insufficient. **Prefer text inspection** (`inspect_screen`, `read_page`,
  `git diff | tail`, targeted grep) over screenshots — image tokens are expensive; take a
  real screenshot only to judge *visuals*, not to read what's on screen.
- **Right-size model + effort per task** (see the routing note above): default Sonnet
  low/medium, Opus only for genuinely hard slices. A **solo** run can't do this — it pays
  one model's rate for everything — which is a core reason decomposition is cheaper for a
  mixed-difficulty batch. Parking easy tasks on Opus-medium is the most common overpay.
- **Orchestrate only above the break-even.** For a small, uniform task (1–3 files, no hard
  reasoning, no cross-cutting integration) the dispatch+collect+integrate tax exceeds the
  benefit — just do it yourself. Orchestration pays off when the context you'd otherwise
  carry solo gets big enough to hurt (many features; or edits that would overflow one
  context and force lossy compaction). This batch pattern is for the *large* case.
- **Script the mechanical waves as `Workflow` JS, not interactive turns.** The
  dispatch→collect→verify loop over disjoint workers is deterministic; running it as one
  `Workflow` executes the fan-out in cheap JS instead of dozens of Opus orchestrator
  turns. Stay interactive only for judgment (conflict resolution, the schema/mount edits
  you own, the deploy).
- **Split a big run by phase.** Don't drag the coding phase's context through deploy + QA.
  Do code→merge→deploy as one lean pass and heavy QA (emulator/browser, screenshot-heavy)
  as a separate short session — neither carries the other's baggage.
- **Backend A over B for cost.** Subagents (Backend A) reuse this session; each CLI worker
  (Backend B) cold-starts a full Claude Code (re-loads `CLAUDE.md`/`AGENTS.md`, tool
  schemas) — real per-spawn overhead. Default to A; pay for B only when a worker must
  **outlive the session** or be independently chat/steer-able (durability, not savings).
- **Workers use the user's Claude subscription (same auth as this session), NOT a
  separate API key.** On a Max/Pro plan every worker + this orchestrator draw from the
  **same rate-limit pool** — N parallel workers exhaust it ~N× faster. The real
  constraint is the rolling rate limit, **not dollars**. (Backend B: if `ANTHROPIC_API_KEY`
  is set or `--bare` is used, CLI workers bill a metered API account instead.)
- Genuine guard on either backend: **keep the crew small / less parallel**. Default
  **≤ ~4 parallel workers**; go serial if the user is near their limit.
- **Backend B extras:** `--budget 2.0`/worker is a runaway stop (bounds implied token
  cost, not a subscription saving); a **10-min idle timeout** is on by default (kills only
  a truly hung worker, never one actively working); workers run `bypassPermissions`
  (autonomous but **boxed to their worktree** — can't touch the main checkout). Subagents
  (Backend A) are likewise sandboxed to their worktree by `isolation: 'worktree'`.
- Show the user the plan + backend + estimated worker count before spending.

## Alternative: native background worktree agents
The CLI can also make the worktree itself and background the agent:
```bash
claude -w <name> --bg -p "<task>" --model sonnet --permission-mode bypassPermissions
claude agents --json --all      # list/inspect running + finished sessions
```
Prefer `spawn-worker.mjs` when you want captured JSON output, a per-worker cost cap,
an auto-committed branch, and a result file to read. Use `-w --bg` for quick
fire-and-forget agents you'll inspect via `claude agents`.
