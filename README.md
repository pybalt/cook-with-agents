# Cook with Agents

**A parallel DAG kitchen for long-running agent loops.** You write a detailed spec; a **chef** plans an explicit Step DAG and audits merges, **cooks** implement Steps in isolated child worktrees, and **plating Courses** verify the parent worktree after each rank lands.

The harness is **agent-provider agnostic** — the loop, kitchen, DAG scheduler, worktrees, and plating pipeline do not care which SDK backs the chef, cook, and taster. **The only shipped provider today is [Cursor](https://cursor.com)** (`provider: cursor`, `@cursor/sdk` in `src/providers/cursor/`). You need `CURSOR_API_KEY` for real runs with the default provider.

Not affiliated with any actual restaurant. May contain traces of `grok-4.5`.

## Why "agents" and not "cursor"

The name reflects the architecture: `createAgentProvider()` injects a backend; the CLI and loop speak provider-neutral interfaces. Cursor is the default implementation, not the product identity. Additional providers plug in under `src/providers/` without renaming the tool.

## Quick start

```cmd
npm install
npm run build

set CURSOR_API_KEY=your_key_here

npm run cook -- "Add retry logic to the webhook client" -H grok-4.5 -c composer-2.5:fast=false --test npm run typecheck
```

Copy `cook.config.example.json` → `cook.config.json` for defaults. The example sets `"provider": "cursor"`.

## Providers

| Provider | Status | Auth |
|----------|--------|------|
| `cursor` | Shipped, default | `CURSOR_API_KEY` |

```json
{
  "provider": "cursor",
  "chef": { "id": "grok-4.5" },
  "cook": { "id": "composer-2.5", "params": [{ "id": "fast", "value": "false" }] }
}
```

Future providers will use the same `provider` key. Only `cursor` exists in this repo today.

## Kitchen layout

```
.kitchen/
  CURRENT
  kitchen.lock
  dishes/<id>/
    SPEC.md
    PLAN.md
    REVIEW.md
    SUMMARY.md
    session.json
    run.log
    trees/
      parent/           durable Dish workspace (cooking happens here, not in --cwd)
      step-<id>/        ephemeral child worktrees (one per Step in a rank)
```

When a Dish opens, the harness creates the **parent worktree** from your `--cwd` source checkout under `trees/parent`. Steps cook in child worktrees, merge into the parent after chef merge audits, then children are deleted. On DONE, `SUMMARY.md` records what changed and how to integrate.

Prompt templates live at repo root in `prompts/` (`chef-plan.txt`, `chef-review.txt`, `chef-merge-audit-child.txt`, `chef-merge-audit-parent.txt`, `cook-implement.txt`, `cook-fix.txt`, `taster-course.txt`).

## Commands

| Command | What it does |
|---------|----------------|
| `cook "<spec>"` | Full DAG loop: plan → rank(s) of child cooks → merge audits → plate → review → recovery on failure |
| `cook --dry-run "<spec>"` | Chef writes PLAN only (scope/review without implementation) |
| `cook --resume [dishId]` | Reheat an interrupted or paused dish |
| `cook wait [dishId]` | Block until DONE or hard-stop, then print `SUMMARY.md` |
| `cook integrate [dishId]` | Merge finished parent branch into the original source checkout |
| `cook dishes` / `cook status` | Inspect dishes (phase, rank, parent path, summary path) |
| `--cwd <path>` | Source checkout (kitchen artifacts and lock scoped here) |

Specs should be **large and exhaustive** — grill the idea first (`grill-with-me` / `grill-with-docs`), then pass the full output as the cook spec.

## Plating Courses

Plating runs on the **parent worktree** after each rank merges. Courses are a fail-fast pipeline:

```cmd
npm run cook -- "Ship feature X" --test npm run typecheck --test npm test
```

Config `platingCourses` supports:

- **command** — `{ "kind": "command", "command": "npm run typecheck" }` (argv token list, `shell: false`)
- **taster** — `{ "kind": "taster", "brief": "Verify login works", "label": "login smoke" }` (agent verifies only)

CLI `--test` overrides config command courses when present; taster courses from config are kept.

## Parallel ranks and recovery

- `PLAN.md` declares a DAG with step ids and `depends_on`; `## Ready Steps` is the current rank
- Up to `maxParallelSteps` (default **4**) Steps cook concurrently per rank
- Ordinary failures enter **recovery-by-replan** (Dish stays alive); transport disconnects retry with `maxTransportRetries` (default **3**) before escalating

## Source layout

```
src/
  agents/           provider interfaces + createAgentProvider()
  providers/
    cursor/         shipped Cursor SDK adapter
  cli/              entry + dishes/status/wait/integrate
  config/           args, loadConfig, help
  dag/              PLAN.md DAG parse + rank scheduler
  kitchen/          state, lock, worktrees, integrate, service summary
  loop/             rank-aware phase machine, transport retry, resume
  plating/          Course interface, CommandCourse, TasterCourse, pipeline
  prompts/          template fill
  selfcheck/        contract tests (npm run typecheck)
```

## Smoke test

```cmd
npm run build
npm run typecheck
node dist/cli.js --help
node dist/cli.js dishes
set CURSOR_API_KEY=...
node dist/cli.js "Smoke: one step" --dry-run --cwd .
```

## Requirements

- Node ≥ 22.13
- `CURSOR_API_KEY` for agent runs with the default `cursor` provider
- A verifiable plating command in the target repo

---

*If the chef names a step "mise en place the mutex" — feature, not bug.*
