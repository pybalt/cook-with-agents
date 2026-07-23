# Cook with Agents

Local kitchen harness that plans, implements, plates, and reviews work through chef, cook, and taster agents. Domain terms for the parallel DAG kitchen live here; architectural decisions live in `docs/adr/`.

## Language

**Dish**:
A single cooking session for one spec, with its own kitchen artifacts and lifecycle.
_Avoid_: Job, run, ticket

**Step**:
A discrete unit of work in the plan; the atom the kitchen schedules. Steps may declare dependencies on other Steps and form an explicit DAG.
_Avoid_: Task, ticket, subagent, swarm node

**DAG**:
The explicit dependency graph of Steps for a Dish. Parallelism means independent Steps (no path between them) may cook concurrently. Declared in the plan as a human-readable checklist with step ids and depends_on; the harness parses it. Any TUI/GUI is view-only over that graph or session state — it does not edit the plan.
_Avoid_: Swarm, Agent Swarm, dynamic fan-out, plan UI editor

**Chef**:
The agent that plans the DAG (maximizing parallel Steps when safe), reviews plated work, and audits merges from Child worktrees into the Parent worktree.
_Avoid_: Orchestrator, planner (as product terms)

**Cook**:
The agent that implements or fixes exactly the Step(s) assigned to it for a turn.
_Avoid_: Worker, subagent (as product terms)

**Plating**:
The ordered pipeline of courses run against the Parent worktree after a rank has been merged. A course is either a command or a Taster run. Fail-fast across courses.
_Avoid_: CI, verify step, per-child test as the Dish gate, baking a specific E2E stack into the core

**Taster**:
The agent role that executes an agent plating course: verify behavior without implementing product code. The core ships the role and course abstraction only — not a particular browser/MCP stack. Extra capabilities (browser, server bring-up, Playwright, etc.) plug in later and compose, rather than living in the harness by default.
_Avoid_: QA agent with fixed tools, Playwright-out-of-the-box, megazord-in-core

**Course**:
One unit in the plating pipeline. Built-in kinds are command (argv) and taster (agent). New kinds register as additional course commands without changing the kitchen loop.
_Avoid_: Hard-coded special cases in the phase machine for each new verification style

**Rank**:
The set of Steps whose dependencies are already satisfied and that may cook concurrently, up to a configured concurrency ceiling (default 4). A rank merges into the Parent worktree as a unit before plating.
_Avoid_: Batch, wave, swarm round, unbounded fan-out

**Kitchen lock**:
The single-writer guard for a given working directory while a service is in progress.
_Avoid_: Mutex, flock (as product terms)

**Parent worktree**:
The durable workspace for a Dish, always created fresh from the user-provided repo (`--cwd`) when the Dish opens — not the user’s original checkout. Lives under that Dish’s kitchen artifacts. Successful Step work merges here; child worktrees hang off this parent.
_Avoid_: Main repo, root cwd, cooking directly in the user’s checkout, sibling clones outside the kitchen

**Child worktree**:
An ephemeral workspace where a Step cooks in isolation — used for every Step, including when only one Step is ready. Lives under the same Dish kitchen artifacts as the parent. After a successful, chef-audited merge into the Parent worktree, it is deleted.
_Avoid_: Subagent cwd, scratch tree, temp clone, sibling clones outside the kitchen

**Merge audit**:
Two chef checks around landing work: (1) each Child worktree before it merges into the parent; (2) the Parent worktree after the rank’s merges and before plating. Covers conflicts, scope drift, and sibling interference. Distinct from post-plating review.
_Avoid_: Code review (alone), PR review

**Recovery**:
When a child, merge audit, plate, or **transport** failure occurs, the Dish stays alive. The kitchen returns to the Parent worktree, keeps error context for the chef, and retries or replans before relaunching Steps. For merge/plate failures the chef chooses whether to keep already-audited merges or roll back the whole rank (default: keep). For transport failures (SDK disconnect, network reset, aborted stream) the harness retries the same phase with bounds, then escalates to replan — not a silent stall and not an automatic hard-stop. Hard-stop of a Dish is exceptional.
_Avoid_: Auto-fail, abort session, kill on merge fail, silent death after ECONNRESET

**Transport failure**:
A transient infrastructure error between the harness and the agent provider (e.g. connection reset, timeout, aborted HTTP/2 stream). Classified separately from a wrong implementation or a failed plate. Recoverable by default.
_Avoid_: Treating network blips as BLOCKED, conflating with merge audit failure

**Provider error contract**:
Each agent provider maps vendor failures to `RecoverableSessionError` or `ProviderFatalError` via a single classifier under `src/providers/<name>/`. The loop reacts only to those types — never to SDK-specific errors.
_Avoid_: ConnectError handling in the loop, per-vendor retry branches in `src/loop/`

**Interrupted Dish**:
A Dish whose harness process stopped unexpectedly while `phase` is not `done` or `failed` — stale lock, dead PID, or resumable exit after transport exhaustion. Resumed with `cook --resume` without `--force` when policy allows.
_Avoid_: Zombie session, assuming silence means still cooking

**Integrate**:
An explicit, user-triggered action that merges a finished Dish’s Parent worktree back into the original checkout. Not automatic on DONE.
_Avoid_: Auto-merge, land, ship (as the default close)

**Service summary**:
A durable handoff written when a Dish finishes (DONE or hard-stop), for the user or a waiting agent: what changed, where the Parent worktree/branch lives, plating outcome, and how to integrate. Consumed by reading the artifact or via `cook wait`, which blocks until the Dish settles and then surfaces the summary.
_Avoid_: Chat-only goodbye, ephemeral log tail, notify-only without a file
