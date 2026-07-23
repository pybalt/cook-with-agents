---
status: accepted
---

# Explicit DAG kitchen with parent/child worktrees and pluggable plating courses

Cook-with-agents stays a long-lived Dish loop (minutes to hours), but Steps become an explicit DAG so independent work can cook in parallel. We rejected opaque “agent swarm” orchestration: the chef authors a parseable plan DAG; the harness schedules ranks. Isolation is always parent + child git worktrees under the Dish kitchen; plating and integrate stay parent-centric; recovery replans instead of auto-killing the Dish. Implementation must follow the house design standard in the cook-with-agents skill: SOLID, GRASP, DRY, deliberate abstractions at function/class/file/module level, production-grade fault tolerance, and self-explanatory code without comments.

## Considered options (rejected)

- **Kimi-style dynamic swarm** — model-internal fan-out without a durable DAG. Rejected: breaks resume, review, and plating contracts tied to `PLAN.md`.
- **Same-cwd file partitioning** — rejected: races with `kitchen.lock` and sibling writers.
- **Cloud VM per Step as default** — deferred; may appear later as a provider mode, not the core kitchen shape.
- **Auto-fail Dish on merge/plate failure** — rejected for long sessions; default is Recovery + chef replan.
- **Playwright/MCP baked into core plating** — rejected; Taster ships as a role + course contract only; stacks compose later via new Course commands.
- **Command pattern across the whole phase machine** — rejected as ceremony; Command pattern applies to **plating Courses** only. Chef/Cook remain roles behind existing provider ports.

## Shape (SOLID / GRASP)

Boundaries map to stable responsibilities; new verification styles extend plating without editing the loop.

| Module responsibility | GRASP / SOLID note |
|----------------------|--------------------|
| **Chef** — plan DAG (max safe parallelism), merge audit, post-plate review | SRP; Information Expert for plan/audit/verdict |
| **Cook** — implement/fix one assigned Step in a child worktree | SRP; Protected Variation behind `CookSessionPort` / provider |
| **Taster** — run an agent plating course; never implement product code | SRP; ships without a fixed tool megazord |
| **Course (Command)** — `execute(ctx) → pass/fail + evidence` | OCP / Protected Variation: register `CommandCourse`, `TasterCourse`, later packs |
| **Plating pipeline** — ordered fail-fast over Courses on the **parent** after rank merge | Controller for verification; does not know Step cooking |
| **Rank scheduler** — ready Steps ∩ concurrency ceiling (default 4) | Pure scheduling; no provider imports |
| **Worktree lifecycle** — create parent from `--cwd`; child per Step; merge; delete child | High Cohesion under kitchen; Indirection so loop does not shell git ad hoc |
| **Recovery** — return to parent, keep error context, chef chooses keep vs rollback rank, replan; **transport** retries then replan | Fault tolerance; Dish stays alive; hard-stop exceptional |
| **Transport recovery** — classify SDK/network errors; bounded retry; resumable interrupt | Protected Variation in provider; loop catches `RecoverableSessionError` |
| **Integrate** — explicit user action parent → original checkout | Not part of DONE side effects |
| **Service summary + `cook wait`** — durable handoff; waiters block then read summary | Pure Fabrication for cross-agent handoff |

Provider rule unchanged: loop/ports never import `@cursor/sdk`; adapters stay under `src/providers/<name>/`.

## Lifecycle (ordered)

1. Open Dish → create **Parent worktree** from user `--cwd` under `.kitchen/dishes/<id>/…` (not the user’s checkout).
2. Chef plans **DAG** in `PLAN.md` (checklist + step ids + `depends_on`); maximize parallel Steps when safe.
3. For each **Rank** (ready Steps, ≤ `maxParallelSteps`, default 4): spawn **Child worktree** per Step (also when width = 1) → Cook → **merge audit** (per child, then parent) → merge into parent → delete children → **Plating** on parent → chef review.
4. On failure: **Recovery** (default keep audited merges; chef may rollback rank) → replan → relaunch. Do not auto-`failed` for ordinary merge/plate misses.
5. On DONE: write **Service summary**; leave parent in place; **`cook wait`** surfaces it; **`cook integrate`** merges back when the user asks.
6. TUI/GUI, if any, is **view-only** over parsed DAG / session state.

## Consequences

- `PLAN.md` contract grows from a single `## Current Step` to a DAG plus ready-set scheduling; prompts and selfchecks must enforce ids/`depends_on` and the design standard on every Step.
- `kitchen.lock` and cook cwd bind to the **parent** (and each child while cooking), not the user’s original checkout.
- `runTests` evolves into a Course registry/pipeline; argv command courses remain the default path; Taster courses are opt-in configuration.
- Resume, signal shutdown, and session artifacts must track rank/child worktree ids so crash recovery can reclaim or delete trees safely.
- Parallelism is explicit and testable; opaque swarm behavior stays out of the product language (see `CONTEXT.md`).
