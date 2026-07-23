# Spec: Parallel DAG kitchen (parent/child worktrees, recovery, pluggable Courses)

Implement the accepted architecture in this repository (`cook-with-agents-dev`). Domain language: root `CONTEXT.md`. Decision records: `docs/adr/0001-parallel-dag-kitchen.md`, `docs/adr/0002-transport-and-crash-recovery.md`. Operate and evolve the harness per `.cursor/skills/cook-with-agents/SKILL.md`.

This is an end-to-end product change to the kitchen loop — not a spike and not an opaque “agent swarm”. Ship production-grade code.

## Design standard (non-negotiable)

Every Step and every module must satisfy:

- SOLID, GRASP, DRY
- Deliberate abstractions at function, class, file, module, and folder level
- Scalable, decoupled, extensible, understandable structure
- Production fault tolerance: retries/timeouts where I/O warrants them, idempotent worktree ops where possible, graceful cleanup of partial child trees, safe handling of concurrent writers and partial merge failure
- No comments in code — names and structure must be self-explanatory
- Chef MUST FAIL reviews that violate this standard
- Provider contract unchanged: loop/ports never import `@cursor/sdk`; Cursor stays under `src/providers/cursor/`

Encode the above as concrete acceptance criteria on Steps (interfaces, module boundaries, selfchecks), not as vague quality wishes.

## Goal

Replace the single-threaded Step loop with an explicit Step DAG scheduled in ranks, isolated via parent/child git worktrees under the Dish kitchen, with chef merge audits, recovery-by-replan (Dish stays alive), plating as a fail-fast Course pipeline (Command pattern: command + taster courses), Service summary + `cook wait`, and explicit `cook integrate`.

Out of product language: swarm, Agent Swarm, dynamic fan-out without a plan DAG.

## Current baseline (must keep working where not superseded)

Today (sequential):

```
plan (chef) → implement (cook) → plate (argv tests) → review (chef)
  → PASS: next Step | FAIL: fix → plate → review
  → DONE | failed (BLOCKED / max fix)
```

Artifacts: `.kitchen/dishes/<id>/{SPEC,PLAN,REVIEW}.md`, `session.json`, `run.log`.  
`kitchen.lock` single writer per kitchen root.  
`--dry-run`, `--resume`, `--force`, `dishes`, `status` remain.

Supersede: cooking directly in user `--cwd`; single `## Current Step` only; auto-`failed` as the default reaction to merge/plate failure; monolithic `runTests` without a Course extension point.

## Target lifecycle

1. Open Dish → create **Parent worktree** from user `--cwd` under `.kitchen/dishes/<id>/trees/…` (exact folder names may match existing kitchen helpers; keep all Dish trees under that Dish’s kitchen artifacts). Do **not** cook in the user’s original checkout.
2. Chef plans an explicit **DAG** in `PLAN.md`: checklist entries with stable step `id` and `depends_on`; maximize parallel Steps when file/scope-safe. Harness parses the DAG. TUI/GUI (future) is view-only — do not build a plan editor.
3. **Rank** = Steps whose dependencies are satisfied, capped by `maxParallelSteps` (config + CLI, **default 4**).
4. For every Step in a rank (including width = 1): create **Child worktree** → Cook implements/fixes only that Step in the child → **merge audit (child)** by chef → on PASS, merge into parent → delete child. After all merges for the rank: **merge audit (parent)** → **Plating** on parent → chef **review** (existing VERDICT contract).
5. **Recovery** (default path on cook/audit/plate failure): Dish stays alive; return to parent; persist error context for chef; chef replans; relaunch. Default keep already-audited merges; chef may choose rollback of the whole rank. Hard-stop (`failed`) only for exceptional cases (user abort, irrecoverable BLOCKED policy you document, iteration cap) — not for ordinary merge/plate failure.
6. **DONE**: write **Service summary** artifact; leave parent worktree/branch in place; do **not** auto-merge into the original checkout.
7. **`cook wait [dishId]`**: block until Dish settles (DONE or hard-stop), then print/cat the Service summary (exit 0 on DONE, non-zero on hard-stop).
8. **`cook integrate [dishId]`**: explicit merge of parent back into the original checkout; conflicts surfaced clearly; not part of DONE.

## PLAN.md / chef–cook contract changes

### DAG declaration (human-readable, parseable)

- Checklist form with step ids and dependencies, e.g.  
  `- [ ] Step 1: … (id: types)`  
  `- [ ] Step 2: … (id: auth) depends_on: [types]`
- Replace sole `## Current Step` with a ready-set the harness understands (e.g. `## Ready Steps` listing the current rank, or equivalent documented contract). Cooks receive exactly one Step assignment each; parallel cooks do not share a child.
- Chef must prefer diamonds/wide ranks over linear chains when Steps do not write the same files.
- Keep funny kitchen Step names + real descriptions (existing prompt style).
- Review verdict last line unchanged: `VERDICT: PASS` | `FAIL` | `DONE`.
- Add merge-audit chef outputs with an explicit machine-readable last-line (or equivalent) contract, e.g.  
  `MERGE: PASS` | `MERGE: FIX` | `MERGE: ROLLBACK_RANK`  
  Document parsing rules and selfcheck them. Default recovery path for failed child audit is FIX on that child; ROLLBACK_RANK is chef discretion; do not introduce a merge verdict that auto-kills the Dish for ordinary failures.

### Prompts

Update `prompts/` templates and plating vars as needed:

- `chef-plan.txt` — DAG + maximize parallelism + worktree-aware file scoping
- New or extended chef prompts for **merge audit (child)** and **merge audit (parent)**
- `chef-review.txt` — still post-plating on parent
- `cook-implement.txt` / `cook-fix.txt` — child worktree cwd; one Step only
- New **taster** prompt template for agent Courses (verify only; no product implementation)
- Design standard blocks remain contract-checked by selfchecks

## Modules / placement (suggested; chef may refine if clearer)

Preserve provider isolation. Prefer extending existing folders over dumping flat files.

| Concern | Placement guidance |
|---------|-------------------|
| Domain terms | Keep `CONTEXT.md` authoritative; do not invent swarm synonyms |
| ADR | Already at `docs/adr/0001-parallel-dag-kitchen.md` — keep consistent |
| DAG parse + rank schedule | New focused module under `src/` (e.g. `src/dag/` or under `kitchen/`) — pure functions, no SDK imports |
| Worktree lifecycle | Under `src/kitchen/` (create parent/child, merge, delete, rollback rank) — idempotent cleanup |
| Session state | Extend `session.json` / types for parent path, child paths by step id, rank id, merge audit state, recovery notes |
| Loop | `src/loop/` becomes rank-aware; resume must restore mid-rank safely |
| Plating Courses | Refactor `src/plating/`: `Course` command interface `execute(ctx) → result`; built-ins `CommandCourse` (argv) and `TasterCourse` (agent); registry; pipeline fail-fast. Loop must not special-case each future course kind |
| Taster role | Provider-facing port (e.g. `runTaster` or session) parallel to chef/cook; Cursor adapter only under `src/providers/cursor/` |
| CLI | `wait`, `integrate`; config `maxParallelSteps`; help text; dishes/status show parent/rank |
| Selfchecks | Extend `src/selfcheck/` for DAG parse, course registry, worktree helpers (mocked/fs temp), resume actions, prompts contract, provider contract |
| Skill | Update `.cursor/skills/cook-with-agents/SKILL.md` to describe the new loop, wait/integrate, Courses, worktrees under dish kitchen — do not leave the skill describing only the old sequential model |

## Plating / Courses

- Pipeline runs **only on the parent** after the rank’s successful merges (and parent merge audit).
- Course kinds shipped in core:
  1. **command** — existing argv token list behavior (`shell: false`, fail-fast, Windows npm shim retry)
  2. **taster** — agent course: brief + parent cwd → pass/fail + evidence; **must not** implement product code
- Do **not** ship Playwright MCP or any browser stack out of the box.
- Extension philosophy: new verification styles = new Course command registrations (megazord later), without editing the phase machine.
- Config/CLI: keep `--test` for command courses; define a clear, documented way to declare taster courses (config shape and/or flags) without breaking existing `--test` users. CLI `--test` still overrides config command courses when present.

## Worktrees & lock

- Parent + children live under the Dish kitchen (recommended: `.kitchen/dishes/<id>/trees/parent` and `.kitchen/dishes/<id>/trees/step-<id>` or equivalent cohesive layout).
- After successful audited merge, delete the child worktree and branch debris safely.
- On crash/signal: cancel active agent runs; best-effort remove orphan children; leave parent consistent; session must be resumable.
- `kitchen.lock`: single writer semantics for the active kitchen root used by the Dish (parent-centric). Document behavior vs user `--cwd`.
- Git operations must be robust on Windows (paths, worktree remove, locks).

## Concurrency

- `maxParallelSteps` default **4**, configurable via config file and CLI.
- Scheduler never starts more than the ceiling even if the ready set is larger; remaining ready Steps form subsequent ranks or continue as slots free — pick one clear policy, document it, selfcheck it. Prefer: run up to N from the ready set per rank wave; after merge/plate/review of that wave, recompute ready set (standard DAG schedule).

## Recovery & failure

- Ordinary failures → Recovery + replan (Dish alive).
- Chef chooses keep vs `ROLLBACK_RANK` when appropriate; default keep merges that already passed child audit.
- Preserve useful behavior for true BLOCKED from cook (document whether BLOCKED still hard-stops or enters recovery — prefer recovery with chef replan unless the cook declares an unrecoverable BLOCKED; if you keep hard-stop for BLOCKED, document and selfcheck).
- `maxIterations` / fix attempt caps still apply as safety rails; exhausting them may hard-stop — document.
- `--resume` / `--force` updated for rank/worktree phases; failed hard-stop still requires `--force` to restart as today unless you deliberately change it (document).

### Transport and crash recovery (ADR-0002)

Real incident: productive run died on Step 5 with `ConnectError: read ECONNRESET` — process exited, `run.log` froze for ~40 minutes, stale `kitchen.lock`, `phase=implement` with no `failed`. This must not happen again.

Requirements:

- **Provider error contract** (ADR-0002, provider-agnostic): each adapter implements `classifyProviderError(err) → recoverable | fatal` under `src/providers/<name>/`, throwing `RecoverableSessionError` or `ProviderFatalError`. Loop and kitchen **never** import vendor SDK types or classify transport themselves. Optional shared `isNodeTransportFailure` in `src/agents/` (no SDK) for providers to reuse.
- **Cursor adapter**: map transport class (`ECONNRESET`, `ETIMEDOUT`, `ConnectError`, aborted read/write, HTTP/2 stream reset) plus existing recoverable cases (agent busy, stale agent). Chef and cook both route through `classifyProviderError`; cook may recreate agent after recoverable failure (pattern already started in dev).
- **Loop**: catch **only** `RecoverableSessionError`; log a visible kitchen line (e.g. transport stall / retrying); persist `session.recoveryNotes` and `updatedAt`; bounded in-turn retries (config `maxTransportRetries`, default **3**, with backoff); do **not** allow uncaught vendor errors to kill the Node process mid-phase without persisting resumable state and releasing the lock.
- **Escalation**: after retries exhaust → Recovery (retry same Step/phase and child worktree if still valid) → then chef replan with error context. Default keep parent progress. Hard-stop only at safety caps or explicit unrecoverable BLOCKED.
- **Interrupted Dish**: dead lock-holder PID → reclaim `kitchen.lock`. `cook --resume` on interrupted phases (`plan`, `implement`, `test`, `review`, `fix`) without `--force`. On resume: cancel orphan agent runs; drop stale `executorAgentId` when agent resume fails recoverably.
- **Observability**: log each transport retry; on resumable harness exit write a final `run.log` line so silence is not mistaken for progress. `cook status` should surface last recovery note when present.
- **Selfchecks**: synthetic transport errors classified as recoverable via provider contract; loop retry budget without `@cursor/sdk` in loop modules; resume from interrupted `implement` without `--force`; lock reclaim when PID dead (mock or temp).

Config: add `maxTransportRetries` (default 3) alongside `maxParallelSteps`.

## CLI & UX

- `cook wait [dishId]` — block + surface Service summary
- `cook integrate [dishId]` — merge parent → original checkout
- `cook status` / `dishes` — show phase, rank, parent path, summary path when present
- Service summary path e.g. `.kitchen/dishes/<id>/SUMMARY.md` with: what changed, parent branch/path, plating outcome, how to integrate, dish id
- Log lines may keep kitchen voice; add clear lines for rank start, child create/merge/delete, merge audit, recovery, summary written

## Config keys (add; keep backward compatible defaults)

- `maxParallelSteps` (default 4)
- Plating course list supporting command and taster entries (document schema in example config)
- Existing keys remain meaningful; map `testCommands` into command courses

## Testing / plating for THIS dish (while implementing the feature)

While cooking this change set in `cook-with-agents-dev`, plating courses must include at least:

1. `npm run typecheck`
2. Any existing selfcheck entrypoints already wired through typecheck/build — keep green
3. Prefer `npm run build` if not already covered

Acceptance: all new DAG/worktree/course/resume behaviors covered by selfchecks under `src/selfcheck/` so `npm run typecheck` (or the repo’s established selfcheck gate) fails if contracts regress.

## Incremental delivery

Plan Steps so the repo typechecks green after each Step. Suggested decomposition (chef may rename with kitchen humor; keep dependencies explicit):

1. Types + session fields + config `maxParallelSteps` + help stubs (no behavior break)
2. DAG parse + rank scheduler (pure) + selfchecks
3. Worktree lifecycle module + selfchecks (temp git repos)
4. Course command interface + CommandCourse extracting current argv plating + pipeline selfchecks
5. Loop integration: parent creation on Dish open; single-Step ranks through child→audit stubs→merge→plate (sequential-equivalent path green)
6. Transport error contract: provider-agnostic `classifyProviderError` + shared `isNodeTransportFailure` (no SDK) + config `maxTransportRetries` per ADR-0002
7. Loop transport retries + resumable interrupt + stale-lock reclaim (no silent ECONNRESET death) per ADR-0002
8. Chef merge-audit prompts + wiring; recovery path (keep default)
9. Parallel ranks up to ceiling; session/resume/signal cleanup; interrupted-Dish resume without `--force`
10. TasterCourse + provider port + prompt (no Playwright); config schema
11. `SUMMARY.md`, `cook wait`, `cook integrate`
12. Skill + example config + README touch-up for the new model

Maximize parallelism in the plan where Steps truly do not collide (e.g. pure DAG module vs worktree module after shared types).

## Explicit non-goals (this dish)

- Shipping Playwright MCP / browser megazord packs
- Cloud-VM-per-Step as default runtime
- TUI/GUI editor for the DAG (view-only later is fine; do not build editor now)
- Kimi-style learned swarm inside the model
- Applying Command pattern to the entire chef/cook phase machine

## Done means

- A Dish can plan a DAG, cook parallel Steps in child worktrees, merge with chef audits, plate via Course pipeline on parent, recover via replan, **survive transport disconnects and harness interruption without silent stall**, emit Service summary, support `cook wait` and `cook integrate`
- Sequential width-1 dishes use the same child→merge→delete lifecycle
- Provider selfcheck still passes
- Skill documents the new behavior
- `CONTEXT.md` and ADR remain consistent with the implementation (update only if implementation forces a domain clarification; prefer code matching the docs)
