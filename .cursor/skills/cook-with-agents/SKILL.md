---
name: cook-with-agents
description: >-
  Operate and develop the cook-with-agents CLI harness (parallel DAG kitchen with parent/child
  worktrees, chef/cook/taster agents, merge audits, recovery-by-replan, and Course plating).
  Shipped provider is cursor (Cursor SDK). Use when the user wants to cook a spec, launch a
  chef/cook session, resume or force-restart a dish, dry-run a plan, wait for completion,
  integrate a finished dish, investigate a question with foragers and burners, monitor transport
  recovery, configure plating courses, or debug kitchen.lock / session / worktree issues.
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

**Probes** (`cook investigate`) are a separate, read-only flow. A chef partitions a brief into angles; parallel **foragers** investigate them (`codebase`, `web`, or disposable-sandbox `burner`); the chef synthesizes `FINDINGS.md`. Probes never write to the source checkout — burners patch only ephemeral sandboxes that are destroyed on settlement. Patches under `patches/<angle-id>.diff` are **spikes only — do not apply verbatim**; a later `cook` run must re-derive changes from the verdict.

```
investigate  →  grill (skill)  →  cook
   probe                            dish
FINDINGS.md                      SUMMARY.md
```

Session artifacts live under the **source checkout** kitchen: `.kitchen/dishes/<id>/` with `SPEC.md`, `PLAN.md`, `REVIEW.md`, `session.json`, `run.log`, `SUMMARY.md`, and `trees/parent` + `trees/step-<id>`. Probes live under `.kitchen/probes/<id>/` with `BRIEF.md`, `ANGLES.md`, `findings/`, `patches/`, `FINDINGS.md`, `session.json`, `run.log`, and ephemeral `sandboxes/`.

Cooking never runs in the user's original checkout — only in Dish worktrees under that kitchen.

## Agent workflow (follow this)

1. Launch cook via terminal (`node dist/cli.js` or `npm run cook --`) — never hand-simulate the loop
2. Pick the mode from the table below; use `--dry-run` whenever the user says review/plan only
3. Long or multi-line specs: write them to a `.md` file first, then pass via `--spec-file <path>` (see "Launching")
4. Launch in background; monitor via `cook status`, `cook wait`, or tail `run.log`; report dish id and PLAN path
5. Never commit `CURSOR_API_KEY`, `cook.config.json`, or `.kitchen/`

## Prerequisites

- Built CLI: `npm run build` → `dist/cli.js` (dev alternative: `npm run cook --`)
- `CURSOR_API_KEY` in environment — required for agent runs with the default `cursor` provider (including `--dry-run` and `cook investigate`); **not** needed for `dishes` / `probes` / `status` / `wait` / `integrate` / `--help`
- **Source checkout** via `--cwd` (defaults to process cwd) — the harness records this path and creates the parent worktree under that repo's `.kitchen/dishes/<id>/trees/`

## Choosing a mode

| User intent | Command |
|-------------|---------|
| Full feature / refactor | `cook "<spec>" --cwd <repo> --test <cmd>` or `cook --spec-file spec.md --cwd <repo> --test <cmd>` |
| Scope or plan only, no code changes | `cook "<spec>" --dry-run --cwd <repo>` |
| Architecture review, no implementation | `--dry-run` + spec telling chef to write the review into PLAN.md |
| Continue after crash / interruption | `cook --resume [dishId] --cwd <repo>` |
| Failed dish, or stale rank children to wipe | `cook --resume --force --cwd <repo>` |
| Block until DONE or hard-stop, print summary | `cook wait [dishId] --cwd <repo>` |
| Merge finished parent into source checkout | `cook integrate [dishId] --cwd <repo>` |
| Inspect state | `cook dishes` / `cook status --cwd <repo>` |
| Investigate a question read-only | `cook investigate "<brief>" --cwd <repo>` |
| Investigate from a file (cmd-friendly) | `cook investigate --brief-file <path> --cwd <repo>` |
| Resume an interrupted probe | `cook investigate --resume [probeId] --cwd <repo>` |
| List probes | `cook probes --cwd <repo>` |
| Inspect current probe | `cook status --probe --cwd <repo>` |

There is no `--review-only` flag. Review-without-implement = `--dry-run` with a review-framed spec (the chef writes PLAN.md only; cook never runs).

## Launching

Inline spec (cmd):

```cmd
cd path\to\cook-with-agents
npm run build
set CURSOR_API_KEY=...

node dist/cli.js "Your spec" --cwd path\to\target-repo -H grok-4.5 -c composer-2.5:fast=false --test npm run typecheck --max-iterations 25
```

Spec from file — preferred for anything longer than one sentence:

```cmd
node dist/cli.js --spec-file path\to\MY_SPEC.md --cwd path\to\target-repo --test npm run typecheck
```

`--spec-file` reads the spec from a file (`.md` or plain text). Pass a positional spec or `--spec-file`, not both.

Multi-course plating (repeatable `--test`, order preserved, fail-fast):

```cmd
node dist/cli.js "Spec" --cwd . --test npm run typecheck --test npm test
```

## Probes (`cook investigate`)

Read-only investigation flow — separate from dishes. The chef partitions a brief into **angles**; parallel **foragers** explore them; the chef synthesizes `FINDINGS.md` for a downstream agent.

| Forager source | What it does |
|----------------|--------------|
| `codebase` | Reads the source checkout (read-only); mutation → blocked without reset |
| `web` | Uses provider web search |
| `burner` | Patches a disposable sandbox worktree to test a hypothesis |

Every probe includes at least one `web` angle. If the chef omits one, the harness injects `web-context` automatically.

Foragers **never modify the source checkout**. Codebase foragers snapshot `git status` + `git diff` (excluding `.kitchen/`) before and after the run; any mutation blocks the angle with a clear message but does **not** reset or clean user work.

Burner angles require a focal test (`--test`). The harness records baseline and experiment exit codes, captures `patches/<angle-id>.diff`, then destroys the sandbox. **Patches are spikes only — do not apply verbatim.** A later `cook` run must re-derive changes from the verdict. If sandbox cleanup fails, `sandboxPaths` is retained for reconciliation on next resume; only in-flight sandbox entries survive orphan cleanup.

```cmd
node dist/cli.js investigate "Why does rank scheduling stall?" --cwd path\to\target-repo
node dist/cli.js investigate --brief-file QUESTION.md --cwd path\to\target-repo --test npm run typecheck
node dist/cli.js investigate --resume --cwd path\to\target-repo
node dist/cli.js probes --cwd path\to\target-repo
node dist/cli.js status --probe --cwd path\to\target-repo
```

Typical handoff: `investigate` → grill skill expands `FINDINGS.md` into a spec → `cook` implements it.

## Parent and child worktrees

When a Dish opens, the harness creates a **parent worktree** from `--cwd` under `.kitchen/dishes/<id>/trees/parent`. Each Step in a rank cooks in its own **child worktree** (e.g. `trees/step-<id>`, branch `dish/<id>/step-<id>`), merges into the parent after chef **merge audit**, then the child is deleted.

The harness merges the **committed tip of the child branch** — dirty or untracked files in a child never land. Cook prompts instruct committing (`git add -A` + `git commit`) before finishing; a child with uncommitted work is the most common cause of a merge-audit FIX loop.

Children of a rank all branch from the same parent tip but merge **serially**, so every child after the first sees a stale baseline. Before each child merge audit the harness **auto-rebases the child onto the current parent tip** (committing dirty child work first). A rebase conflict aborts the rebase and routes the step to fix-on-child with the worktree retained — the chef never audits a stale diff, and the conflict reason is handed to the cook as that step's fix feedback.

`ensureChildWorktree` and `ensureParentWorktree` verify both path registration **and** expected branch before reusing an existing worktree — a path with the wrong branch checked out is recreated from scratch.

Merge audit feedback is scoped per step (`child:<id>`, `parent:<id>`, `rebase:<id>`) and reset at the start of every rank wave, so a cook fixing one step never reads a sibling's or a previous wave's audit.

Parallel Steps in the same rank run up to `maxParallelSteps` (default **4**, config + CLI). The scheduler computes ready ranks directly from the `PLAN.md` checklist (`(id: …)` + `depends_on: […]`, done state `[x]`) — no separate section is parsed for scheduling.

### Parent audit with unmerged siblings

When the parent merge audit passes (`MERGE: PASS`) but some wave siblings have **not** yet merged (e.g. one child was transport-exhausted while a sibling already merged and was audited), the harness returns `continue-rank` instead of proceeding to plating. The remaining unmerged siblings resume in the active rank wave without replanning — only after **all** siblings have merged does the dish plate and review.

`kitchen.lock` is scoped to the source checkout (`--cwd`). Stale locks from dead PIDs are reclaimed automatically. Interrupted dishes resume with `cook --resume` without `--force` when policy allows.

## Providers

- Config key `provider` (default `cursor`). Only `"cursor"` is shipped today.
- `createAgentProvider(config)` in `src/agents/` — the loop never imports `@cursor/sdk` directly.
- Each provider implements `classifyProviderError` → recoverable or fatal under `src/providers/<name>/`.
- All agent calls are wrapped with `withAgentDeadline` (default **45 min**, configurable via `agentDeadlineMs`). On timeout the harness cancels the agent run and throws a recoverable error — the late `run()` promise rejection is absorbed silently so it never triggers an unhandled rejection.
- Adding a provider: implement `AgentProvider` under `src/providers/<name>/`, register it in the factory, keep SDK imports inside that folder (the selfcheck fails otherwise).

## Monitoring a run

| Log line | Meaning |
|----------|---------|
| `opening the kitchen — dish <id>` | Session started; parent worktree created |
| `rank <id> — cooking N step(s)` | Parallel rank started |
| `child worktree ready for step <id>` | Child created for a Step |
| `merge audit (child)` / `merge audit (parent)` | Chef auditing before/after rank merge |
| `parent merge audit passed with unmerged siblings […] — continuing rank` | Audit passed but not all wave steps merged yet; rank continues without plating |
| `chef says: send it — next course` | Review PASS, advancing |
| `sent back to the line — cook is fixing the plate` | Review FAIL, fix cycle |
| `fixing review issues on parent worktree` | Review fix running on the parent branch (fix-on-parent) |
| `rebased step <id> onto parent before merge audit` | Child was stale after a sibling merged; auto-rebased |
| `force teardown removed rank children: …` | `--resume --force` wiped rank child worktrees |
| `recovery — dish stays alive` | Ordinary failure; chef will replan |
| `transport stall — retrying` | Recoverable provider error; bounded retries |
| `grease fire on the line — cook yelled BLOCKED` | Cook blocked (may hard-stop per policy) |
| `service complete — kitchen closed` | DONE, `SUMMARY.md` written, exit 0 |
| `86'd this dish — kitchen stopped` | Hard-stop (safety cap or unrecoverable BLOCKED) |
| `service summary written to …` | `SUMMARY.md` path on terminal state |
| `forager <id> mutated source checkout — blocked without restoring user work` | Codebase forager dirtied checkout; angle blocked but user files left intact |
| `opening recon — probe <id>` | Probe session started |
| `chef is scouting angles` | Chef writing `ANGLES.md` |
| `injected mandatory web angle — chef omitted one` | Harness added `web-context` (every probe needs a web angle) |
| `forager <id> [codebase\|web] heading out` | Forager dispatched for an angle |
| `burner <id> — baseline exit=<n>` | Harness recorded focal test baseline in sandbox |
| `burner <id> — chef says <verdict>` | Chef issued final burner verdict |
| `burner <id> — sandbox cleanup failed: …` | Sandbox removal failed; path retained for next reconcile |
| `foragers back from the field — chef synthesizing` | All foragers done; synthesis starting |
| `recon complete — findings at …` | Probe DONE; `FINDINGS.md` path |
| `burner <id> — sandbox killed` | Ephemeral sandbox worktree destroyed |
| `probe went cold — …` | Probe failed; sandboxes torn down |

Live state: `cook status --cwd <repo>` (phase, rank, parent path, summary path, recovery notes) or `cook status --probe` for the current probe, or tail `.kitchen/dishes/<id>/run.log` / `.kitchen/probes/<id>/run.log`.

## Models

`-H/--chef` (default `grok-4.5`) plans, reviews, and merge-audits; `-c/--cook` (default `composer-2.5:fast=false`) implements and fixes. Optional `--forager` model for investigate (defaults to cook). Optional taster model in config (defaults to cook). Format: `id[:param=value]`.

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

- Dish keys: `provider`, `chef`, `cook`, `taster`, `kitchenDir`, `testCommand`, `testCommands`, `platingCourses`, `maxIterations`, `maxFixAttemptsPerSlice`, `maxParallelSteps` (default **4**), `maxTransportRetries` (default **3**), `persistExecutorSession`, `sessionTtlDays`, `maxSessions`, `agentDeadlineMs` (default **2 700 000** = 45 min)
- Probe keys: `forager`, `maxParallelForagers` (default **4**), `maxBurners` (default **2**), `maxBurnerIterations` (default **5**)
- Supervisor keys (`wait` / `integrate`): `maxSupervisorRestartsWithoutProgress` (default **5**, `0` disables restarts), `maxSupervisorRestartsWithoutPlanProgress` (default **10**), `supervisorBackoffMaxMs` (default unset — backoff grows unbounded)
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
- **Explicit accept (preferred):** chef runs `cook accept merge …` or `cook accept review --verdict …` via Shell before the text line. That writes `.kitchen/dishes/<id>/accept.json`; the harness treats the signal as authoritative (advances even if the agent reply is truncated). Text `MERGE:` / `VERDICT:` remains a backup.
- Cook blocked: summary starts with `BLOCKED:`

### Fix modes

Two different failures produce two different fixes — do not confuse them:

| Trigger | Where the cook runs | Mechanism |
|---------|--------------------|-----------|
| Merge audit `MERGE: FIX` on a child, before the rank finishes merging | The failing **child worktree**, retained | `cook-merge-audit-fix.txt`; the child is re-audited, rebased, and merged |
| Review `VERDICT: FAIL` after plating | The **parent worktree** | `cook-fix.txt`; the cook commits directly on the parent branch and the dish re-plates — no child is re-spawned |

Review FAIL happens only after the whole rank merged and its children were deleted, so there is nothing to fix on a child. `--resume` distinguishes them: a retained child for `currentRankId` resumes `fix-on-child`, otherwise the dish resumes `fix-on-parent`.

### Recovery

Ordinary cook/merge/plate failures → recovery (Dish alive, chef replans, default keep audited merges). Transport failures (`ECONNRESET`, timeouts, etc.) → bounded `maxTransportRetries` with backoff, then recovery — never silent stall.

The `cook wait` supervisor classifies a dish that stops with `phase === "recovery"` as **ok** (exit 0) — not as a fatal operational failure — so the supervisor retries instead of circuit-breaking. Only a non-recovery non-zero exit is treated as operational failure.

Prompts enforce the house design standard: SOLID/GRASP/DRY, abstractions at function/class/file/module level, production-grade fault-tolerant design, self-explanatory code without comments — the chef FAILs reviews on violations.

Templates: `prompts/chef-plan.txt`, `chef-review.txt`, `chef-merge-audit-child.txt`, `chef-merge-audit-parent.txt`, `cook-implement.txt`, `cook-fix.txt`, `cook-merge-audit-fix.txt`, `taster-course.txt` — contract-checked by `src/selfcheck/prompts-plating.selfcheck.ts`.

## Handoff: wait and integrate

- **DONE** writes `SUMMARY.md` (what changed, parent branch/path, plating outcome, integrate command). Parent worktree stays in place.
- `cook wait [dishId]` blocks until phase is `done` or `failed`, prints `SUMMARY.md`, exit 0 on DONE. If a settled dish is missing `SUMMARY.md` (e.g. finished under an older harness), `wait` backfills it and updates `serviceSummaryPath` in `session.json`
- `cook integrate [dishId]` merges the parent branch into the original source checkout; conflicts surfaced clearly; not automatic on DONE

## Resume phases

### Dish

| Saved phase | `--resume` behavior |
|-------------|---------------------|
| plan / implement / rank | restore rank/worktree state, continue current Step(s) |
| merge-audit / test / review / recovery | continue from saved phase without re-implementing completed work |
| fix | retained child for `currentRankId` → `fix-on-child`; otherwise → `fix-on-parent` (review fix on the parent branch) |
| done | print completion + summary path, exit 0 |
| failed | print reason, exit non-zero unless `--force` |

`--force` from any resumable phase tears down **every** rank child worktree (session-tracked and reconciled from `trees/step-*` on disk), clears rank tracking, and replans from the PLAN checklist. Audited merges already in the parent are kept.

### Probe

| Saved phase | `--resume` behavior |
|-------------|---------------------|
| plan-angles | replan angles from `BRIEF.md` |
| forage | re-run only angles with no report |
| review-burners | re-review burners without a final verdict |
| synthesize | re-synthesize from existing reports; no forager runs |
| done | print findings path, exit 0 |
| failed | print reason, exit non-zero unless `--force` |

`cook investigate --resume --force` destroys every sandbox on disk or in session state, clears angle progress, and replans from `BRIEF.md`.

Interrupted dishes (dead lock-holder PID, transport exhaustion) reclaim stale `kitchen.lock` and resume without `--force` when safe. Interrupted probes reconcile sandboxes from `sandboxPaths` keys (in-flight only; planned angles without a sandbox entry are treated as orphans).

### Reclaiming the lock

`kitchen.lock` v2 records `ownerToken`, `pid`, `cwd`, `startedAt`, and `heartbeatAt`; both the dish loop and the probe loop heartbeat while they hold it. All lock mutations (heartbeat, long-op, release) are serialized through a filesystem-based **mutation guard** (`kitchen.lock.mut` directory) that prevents race conditions between the main thread and the heartbeat worker. A dead holder PID is reclaimed automatically. When the holder PID is still live but the heartbeat is stale, the challenger requests cooperative shutdown (POSIX SIGTERM with a grace wait); pass `--takeover-stale` to become owner once that shutdown clears the stale entry. On Windows there is no cooperative signal: without `--takeover-stale` the challenger fails fast with a lock-held error, and with it the stale holder is force-terminated. A live holder with a fresh heartbeat is never stolen, even with `--takeover-stale`.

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
| `kitchen already has a service in progress (pid N)` | Another live cook on same `--cwd` | Wait, kill pid N if stale, or `--takeover-stale` |
| `Agent … already has active run` on resume | Stale executor agent in session.json | `--resume --force`, or clear `executorAgentId` |
| Run.log frozen, phase stuck | Transport disconnect / crash | `cook --resume`; check `recoveryNotes` in status |
| Plating ENOENT on Windows | npm shim not directly spawnable | Automatic `cmd /c` retry; keep commands argv-safe |
| Integrate conflict | Diverged source checkout | Resolve conflicts manually; parent worktree left intact |
| Integrate refused: dirty source checkout | Uncommitted/untracked files in `--cwd` | Commit, stash, or gitignore them (e.g. stray log files), then retry |
| Integrate refused: branch changed | Source checkout branch differs from when dish opened | Switch back to the original branch, then retry |
| Merge audit FIX loops on one step | Child work uncommitted, or rebase onto the current parent conflicted | Check `git -C trees/step-<id> status` and `git log parent..child`; the harness auto-rebases before each child audit, so a repeated FIX means a real conflict or uncommitted work |
| Orphan `trees/step-*` left after an interrupted rank | Children retained by fix-on-child, then abandoned | `cook --resume --force` tears down every rank child and replans from the PLAN checklist |
| Dish fails with `Branch "…" is already checked out at "…"` | A checkout **outside** the kitchen holds that step branch, so its worktree cannot be created. Squatters inside the kitchen are reclaimed automatically; external ones are never touched | Free the branch as the message says — `git worktree remove` that checkout if disposable, or switch it to another branch — then `--resume` |
| `kitchen.lock` holder is alive but idle | Holder crashed without releasing; heartbeat is stale | Re-run with `--takeover-stale` to take ownership after cooperative shutdown |
| `exceeded maxSupervisorRestartsWithoutPlanProgress` | The dish kept iterating but never completed a plan step — usually the chef replanning the same step forever | Read `PLAN.md` and `run.log` for the stuck step; settle it by hand or narrow the step, then `--resume`. Raising the budget only prolongs the spin |
| `SUMMARY.md` missing on settled dish | Dish finished under older harness | `cook wait <id>` backfills the summary |
| `cook investigate` needs web search | Provider lacks `webSearch` capability | Use the default `cursor` provider |
| Probe stuck after transport exhaustion | Provider disconnect during forage/synthesis | `cook investigate --resume [probeId]`; check `recoveryNotes` in `cook status --probe` |
| Burner angles dropped | No focal test (`--test`) supplied | Pass `--test <cmd>` when burners are needed; patches are spikes only — never apply verbatim |
| `FINDINGS.md` references a patch | Burner diff is evidence, not a plan | Re-derive the change from the verdict in a later `cook` run; do not cherry-pick `patches/*.diff` |
| Forager `mutated source checkout — blocked` | Codebase forager wrote to `--cwd` during forage | Angle is auto-blocked; user files are left intact (no reset). Fix the forager prompt or report body |
| Agent call deadline exceeded | Agent took > 45 min (or custom `agentDeadlineMs`) | The run is cancelled; recoverable. Increase `agentDeadlineMs` in config if expected workload is large |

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
  probe/            investigate phase machine, forager pool, burner sandboxes
  prompts/          template load + fill + plating vars
  selfcheck/        contract tests wired into npm run typecheck
  types/
prompts/            chef/cook/taster prompt templates (repo root)
```
