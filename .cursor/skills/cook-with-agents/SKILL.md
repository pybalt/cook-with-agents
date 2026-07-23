---
name: cook-with-agents
description: >-
  Operate and develop the cook-with-agents CLI harness (parallel DAG kitchen with parent/child
  worktrees, chef/cook/taster agents, merge audits, recovery-by-replan, and Course plating).
  Shipped provider is cursor (Cursor SDK). Use when the user wants to cook a spec, launch a
  chef/cook session, resume or force-restart a dish, dry-run a plan, wait for completion,
  integrate a finished dish, monitor transport recovery, configure plating courses, or debug
  kitchen.lock / session / worktree issues.
---

# Cook with Agents

Local CLI that orchestrates a **parallel DAG kitchen**: a **chef** plans an explicit Step DAG and audits merges, **cooks** implement Steps in isolated **child worktrees**, and **plating Courses** run on the **parent worktree** after each rank merges. Ordinary failures enter **recovery-by-replan** (Dish stays alive); transport disconnects retry with bounded backoff.

**Shipped provider:** `cursor` (default) — requires `CURSOR_API_KEY`. The loop and CLI are provider-agnostic; `@cursor/sdk` imports live only under `src/providers/cursor/` (enforced by `provider-contract.selfcheck.ts`).

```
open Dish → parent worktree under .kitchen/dishes/<id>/trees/
chef plans DAG in PLAN.md (checklist with stable ids + depends_on)
for each rank (up to maxParallelSteps):
  child worktree per Step → cook implements + commits → merge audit (child) → merge branch tip to parent → delete child
  merge audit (parent) → plate Courses on parent → review (chef)
  PASS: next rank | FAIL: recovery → chef replans → relaunch
DONE → SUMMARY.md; integrate is explicit (cook integrate)
```

Session artifacts live under the **source checkout** kitchen: `.kitchen/dishes/<id>/` with `SPEC.md`, `PLAN.md`, `REVIEW.md`, `session.json`, `run.log`, `SUMMARY.md`, and `trees/parent` + `trees/step-<id>`.

Cooking never runs in the user's original checkout — only in Dish worktrees under that kitchen.

## Agent workflow (follow this)

1. Launch cook via terminal (`node dist/cli.js` or `npm run cook --`) — never hand-simulate the loop
2. Pick the mode from the table below; use `--dry-run` whenever the user says review/plan only
3. Long or multi-line specs: write them to a `.md` file first, then pass via shell substitution (see "Launching")
4. Launch in background; monitor via `cook status`, `cook wait`, or tail `run.log`; report dish id and PLAN path
5. Never commit `CURSOR_API_KEY`, `cook.config.json`, or `.kitchen/`

## Prerequisites

- Built CLI: `npm run build` → `dist/cli.js` (dev alternative: `npm run cook --`)
- `CURSOR_API_KEY` in environment — required for agent runs with the default `cursor` provider (including `--dry-run`); **not** needed for `dishes` / `status` / `wait` / `integrate` / `--help`
- **Source checkout** via `--cwd` (defaults to process cwd) — the harness records this path and creates the parent worktree under that repo's `.kitchen/dishes/<id>/trees/`

## Choosing a mode

| User intent | Command |
|-------------|---------|
| Full feature / refactor | `cook "<spec>" --cwd <repo> --test <cmd>` |
| Scope or plan only, no code changes | `cook "<spec>" --dry-run --cwd <repo>` |
| Architecture review, no implementation | `--dry-run` + spec telling chef to write the review into PLAN.md |
| Continue after crash / interruption | `cook --resume [dishId] --cwd <repo>` |
| Failed dish, retry the failed step | `cook --resume --force --cwd <repo>` |
| Block until DONE or hard-stop, print summary | `cook wait [dishId] --cwd <repo>` |
| Merge finished parent into source checkout | `cook integrate [dishId] --cwd <repo>` |
| Inspect state | `cook dishes` / `cook status --cwd <repo>` |

There is no `--review-only` flag. Review-without-implement = `--dry-run` with a review-framed spec (the chef writes PLAN.md only; cook never runs).

## Launching

Inline spec (cmd):

```cmd
cd path\to\cook-with-agents
npm run build
set CURSOR_API_KEY=...

node dist/cli.js "Your spec" --cwd path\to\target-repo -H grok-4.5 -c composer-2.5:fast=false --test npm run typecheck --max-iterations 25
```

Spec from file — preferred for anything longer than one sentence (bash / Git Bash):

```bash
export CURSOR_API_KEY=...
cd path/to/cook-with-agents
SPEC=$(cat MY_SPEC.md)
node dist/cli.js "$SPEC" --cwd path/to/target-repo --test npm run typecheck
```

Multi-course plating (repeatable `--test`, order preserved, fail-fast):

```cmd
node dist/cli.js "Spec" --cwd . --test npm run typecheck --test npm test
```

## Parent and child worktrees

When a Dish opens, the harness creates a **parent worktree** from `--cwd` under `.kitchen/dishes/<id>/trees/parent`. Each Step in a rank cooks in its own **child worktree** (e.g. `trees/step-<id>`, branch `dish/<id>/step-<id>`), merges into the parent after chef **merge audit**, then the child is deleted.

The harness merges the **committed tip of the child branch** — dirty or untracked files in a child never land. Cook prompts instruct committing (`git add -A` + `git commit`) before finishing; a child with uncommitted work is the most common cause of a merge-audit FIX loop.

Parallel Steps in the same rank run up to `maxParallelSteps` (default **4**, config + CLI). The scheduler computes ready ranks directly from the `PLAN.md` checklist (`(id: …)` + `depends_on: […]`, done state `[x]`) — no separate section is parsed for scheduling.

`kitchen.lock` is scoped to the source checkout (`--cwd`). Stale locks from dead PIDs are reclaimed automatically. Interrupted dishes resume with `cook --resume` without `--force` when policy allows.

## Providers

- Config key `provider` (default `cursor`). Only `"cursor"` is shipped today.
- `createAgentProvider(config)` in `src/agents/` — the loop never imports `@cursor/sdk` directly.
- Each provider implements `classifyProviderError` → recoverable or fatal under `src/providers/<name>/`.
- Adding a provider: implement `AgentProvider` under `src/providers/<name>/`, register it in the factory, keep SDK imports inside that folder (the selfcheck fails otherwise).

## Monitoring a run

| Log line | Meaning |
|----------|---------|
| `opening the kitchen — dish <id>` | Session started; parent worktree created |
| `rank <id> — cooking N step(s)` | Parallel rank started |
| `child worktree ready for step <id>` | Child created for a Step |
| `merge audit (child)` / `merge audit (parent)` | Chef auditing before/after rank merge |
| `chef says: send it — next course` | Review PASS, advancing |
| `sent back to the line — cook is fixing the plate` | Review FAIL, fix cycle |
| `recovery — dish stays alive` | Ordinary failure; chef will replan |
| `transport stall — retrying` | Recoverable provider error; bounded retries |
| `grease fire on the line — cook yelled BLOCKED` | Cook blocked (may hard-stop per policy) |
| `service complete — kitchen closed` | DONE, `SUMMARY.md` written, exit 0 |
| `86'd this dish — kitchen stopped` | Hard-stop (safety cap or unrecoverable BLOCKED) |
| `service summary written to …` | `SUMMARY.md` path on terminal state |

Live state: `cook status --cwd <repo>` (phase, rank, parent path, summary path, recovery notes) or tail `.kitchen/dishes/<id>/run.log`.

## Models

`-H/--chef` (default `grok-4.5`) plans, reviews, and merge-audits; `-c/--cook` (default `composer-2.5:fast=false`) implements and fixes. Optional taster model in config (defaults to cook). Format: `id[:param=value]`.

## Plating Courses

Plating runs **only on the parent worktree** after the rank's merges and parent merge audit. Courses are a fail-fast pipeline:

| Kind | Config shape | Behavior |
|------|--------------|----------|
| `command` | `{ "kind": "command", "command": "<argv string>" }` | Tokenized argv, `shell: false`, Windows npm shim retry |
| `taster` | `{ "kind": "taster", "brief": "…", "label": "…" }` | Agent verifies only — must not implement product code |

- CLI `--test` overrides config **command** courses when any `--test` is passed; config **taster** courses are kept
- Without `--test`, config `platingCourses` applies; legacy `testCommand` / `testCommands` map to command courses
- No shell syntax: no `&&`, pipes, redirects, or env-var prefixes (`FOO=bar cmd`)

## Config file

Optional in source checkout (`--cwd`): `cook.config.json` or `.cook.config.json`.

- Keys: `provider`, `chef`, `cook`, `taster`, `kitchenDir`, `testCommand`, `testCommands`, `platingCourses`, `maxIterations`, `maxFixAttemptsPerSlice`, `maxParallelSteps` (default **4**), `maxTransportRetries` (default **3**), `persistExecutorSession`, `sessionTtlDays`, `maxSessions`
- Never store API keys in config — see `cook.config.example.json`

## Prompt / plan contract

### DAG in PLAN.md

- Checklist with stable step ids and dependencies, e.g.  
  `- [ ] Step 1: … (id: types)`  
  `- [ ] Step 2: … (id: auth) depends_on: [types]`
- The scheduler derives ready ranks from this checklist (`parsePlanDag` + `selectReadyRank`); once any step has an explicit id, a step without `depends_on` is a root and may start immediately in parallel
- `## Current Step` holds Files + acceptance criteria for the step(s) about to cook (grouped by id when several are ready); the harness clears it on DONE. A `## Ready Steps` section is informative only — nothing parses it
- Each cook receives exactly one Step assignment in its own child worktree and must commit before finishing

### Verdicts

- Review (post-plating): last line `VERDICT: PASS` | `VERDICT: FAIL` | `VERDICT: DONE`
- Merge audit: last line `MERGE: PASS` | `MERGE: FIX` | `MERGE: ROLLBACK_RANK`
- Cook blocked: summary starts with `BLOCKED:`

### Recovery

Ordinary cook/merge/plate failures → recovery (Dish alive, chef replans, default keep audited merges). Transport failures (`ECONNRESET`, timeouts, etc.) → bounded `maxTransportRetries` with backoff, then recovery — never silent stall.

Prompts enforce the house design standard: SOLID/GRASP/DRY, abstractions at function/class/file/module level, production-grade fault-tolerant design, self-explanatory code without comments — the chef FAILs reviews on violations.

Templates: `prompts/chef-plan.txt`, `chef-review.txt`, `chef-merge-audit-child.txt`, `chef-merge-audit-parent.txt`, `cook-implement.txt`, `cook-fix.txt`, `taster-course.txt` — contract-checked by `src/selfcheck/prompts-plating.selfcheck.ts`.

## Handoff: wait and integrate

- **DONE** writes `SUMMARY.md` (what changed, parent branch/path, plating outcome, integrate command). Parent worktree stays in place.
- `cook wait [dishId]` blocks until phase is `done` or `failed`, prints `SUMMARY.md`, exit 0 on DONE. If a settled dish is missing `SUMMARY.md` (e.g. finished under an older harness), `wait` backfills it and updates `serviceSummaryPath` in `session.json`
- `cook integrate [dishId]` merges the parent branch into the original source checkout; conflicts surfaced clearly; not automatic on DONE

## Resume phases

| Saved phase | `--resume` behavior |
|-------------|---------------------|
| plan / implement / rank | restore rank/worktree state, continue current Step(s) |
| merge-audit / test / review / fix / recovery | continue from saved phase without re-implementing completed work |
| done | print completion + summary path, exit 0 |
| failed | print reason, exit non-zero unless `--force` |

Interrupted dishes (dead lock-holder PID, transport exhaustion) reclaim stale `kitchen.lock` and resume without `--force` when safe.

## Writing good specs

Cook with Agents is built for **detailed, expanded specs implemented end to end** — one big, exhaustive prompt, not a trimmed-down ticket.

- **Recommended flow**: run a grill session first (skill `grill-with-me` or `grill-with-docs`) to expand the idea into an exhaustive spec — then pass the entire output as the cook spec
- Cover behavior, edge cases, error handling, file/module placement, naming, tests — the chef plans a DAG from what is written
- Ask for Steps with objective acceptance criteria and stable ids; cite real plating commands
- For refactors: incremental steps with green typecheck at every step; maximize parallel Steps when files do not collide

## Smoke verification (after harness changes)

```cmd
npm run build
npm run typecheck
node dist/cli.js --help
node dist/cli.js dishes
node dist/cli.js status
node dist/cli.js "Smoke: verify kitchen opens" --dry-run --cwd .
```

All must exit 0 (`--dry-run` needs `CURSOR_API_KEY`; it prints the PLAN path).

## Troubleshooting

| Symptom | Cause | Action |
|---------|-------|--------|
| `CURSOR_API_KEY is required` | Key not in env | Export/set it before agent runs |
| `kitchen already has a service in progress (pid N)` | Another live cook on same `--cwd` | Wait, kill pid N if stale |
| `Agent … already has active run` on resume | Stale executor agent in session.json | `--resume --force`, or clear `executorAgentId` |
| Run.log frozen, phase stuck | Transport disconnect / crash | `cook --resume`; check `recoveryNotes` in status |
| Plating ENOENT on Windows | npm shim not directly spawnable | Automatic `cmd /c` retry; keep commands argv-safe |
| Integrate conflict | Diverged source checkout | Resolve conflicts manually; parent worktree left intact |
| Integrate refused: dirty source checkout | Uncommitted/untracked files in `--cwd` | Commit, stash, or gitignore them (e.g. stray log files), then retry |
| Merge audit FIX loops on one step | Child work uncommitted, or child based on stale parent baseline | Check `git -C trees/step-<id> status` and `git log parent..child`; cook prompts now enforce commit + rebase |
| `SUMMARY.md` missing on settled dish | Dish finished under older harness | `cook wait <id>` backfills the summary |

## Source layout

```
src/
  agents/           provider interfaces + createAgentProvider()
  providers/
    cursor/         shipped Cursor SDK adapter (only place for @cursor/sdk)
  cli/              entry + dishes/status/wait/integrate
  config/           args, loadConfig, help text
  dag/              PLAN.md DAG parse + rank scheduler
  kitchen/          state, lock, worktrees, integrate, service summary
  loop/             rank-aware phase machine, transport retry, resume
  plating/          Course interface, CommandCourse, TasterCourse, pipeline
  prompts/          template load + fill + plating vars
  selfcheck/        contract tests wired into npm run typecheck
  types/
prompts/            chef/cook/taster prompt templates (repo root)
docs/adr/           architectural decision records
```
