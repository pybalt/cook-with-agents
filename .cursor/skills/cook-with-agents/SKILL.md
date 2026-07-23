---
name: cook-with-agents
description: >-
  Operate and develop the cook-with-agents CLI harness (pluggable chef/cook agent loop).
  Shipped provider is cursor (Cursor SDK). Use when the user wants to cook a spec, launch
  a chef/cook session, resume or force-restart a dish, dry-run a plan, review a repo
  without implementing, run plating tests, use git worktrees with cook, monitor a running
  kitchen, debug kitchen.lock or session issues, configure providers, or set chef/cook
  models and testCommands.
---

# Cook with Agents

Local CLI that orchestrates **chef** (plan + review) and **cook** (implement + fix) through a **pluggable agent provider**, with automated **plating** (test pipeline) between review cycles.

**Shipped provider:** `cursor` (default) — requires `CURSOR_API_KEY`. The loop and CLI are provider-agnostic; `@cursor/sdk` imports live only under `src/providers/cursor/` (enforced by `provider-contract.selfcheck.ts`).

```
plan (chef) → implement (cook) → plate (tests) → review (chef)
  → PASS: next Step | FAIL: fix (cook) → plate → review
  → DONE: all Steps complete
```

Session artifacts live in the target repo: `.kitchen/dishes/<id>/{SPEC,PLAN,REVIEW}.md`, `session.json`, `run.log`.

## Agent workflow (follow this)

1. Launch cook via terminal (`node dist/cli.js` or `npm run cook --`) — never hand-simulate the loop
2. Pick the mode from the table below; use `--dry-run` whenever the user says review/plan only
3. Long or multi-line specs: write them to a `.md` file first, then pass via shell substitution (see "Launching")
4. Launch in background and monitor via the run output or `cook status`; report the dish id and PLAN path to the user
5. Never commit `CURSOR_API_KEY`, `cook.config.json`, or `.kitchen/`

## Prerequisites

- Built CLI: `npm run build` → `dist/cli.js` (dev alternative: `npm run cook --`)
- `CURSOR_API_KEY` in environment — required for agent runs with the default `cursor` provider (including `--dry-run`); **not** needed for `dishes` / `status` / `--help`
- Target repo via `--cwd` (defaults to process cwd)

## Choosing a mode

| User intent | Command |
|-------------|---------|
| Full feature / refactor | `cook "<spec>" --cwd <repo> --test <cmd>` |
| Scope or plan only, no code changes | `cook "<spec>" --dry-run --cwd <repo>` |
| Architecture review, no implementation | `--dry-run` + spec telling chef to write the review into PLAN.md and end with a "review complete" Current Step |
| Continue after crash / interruption | `cook --resume [dishId] --cwd <repo>` |
| Failed dish, retry the failed step | `cook --resume --force --cwd <repo>` |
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

## Providers

- Config key `provider` (default `cursor`). Only `"cursor"` is shipped today.
- `createAgentProvider(config)` in `src/agents/` — the loop never imports `@cursor/sdk` directly.
- Adding a provider: implement `AgentProvider` under `src/providers/<name>/`, register it in the factory, keep SDK imports inside that folder (the selfcheck fails otherwise).

## Monitoring a run

| Log line | Meaning |
|----------|---------|
| `opening the kitchen — dish <id>` | Session started; artifacts under `.kitchen/dishes/<id>/` |
| `chef says: send it — next course` | Step PASSed, advancing |
| `sent back to the line — cook is fixing the plate` | Review FAILed, fix cycle |
| `grease fire on the line — cook yelled BLOCKED` | Cook blocked; dish fails |
| `service complete — kitchen closed` | DONE, exit 0 |
| `86'd this dish — kitchen stopped` | Failed (max fix attempts or BLOCKED), exit non-zero |

Live state: `cook status --cwd <repo>` (phase, sliceIndex, paths) or tail `.kitchen/dishes/<id>/run.log`.

## Git worktrees

Lock and `.kitchen/` are scoped to `--cwd`, so each worktree is an isolated kitchen:

```cmd
git worktree add ..\repo-wt -b my-branch
node dist/cli.js "Spec" --cwd ..\repo-wt --test npm test
```

Parallel runs on different `--cwd` values never conflict. Same `--cwd` → `kitchen.lock` enforces a single writer (holder pid in the error; stale locks from dead PIDs are reclaimed automatically).

## Models

`-H/--chef` (default `grok-4.5`) plans and reviews; `-c/--cook` (default `composer-2.5:fast=false`) implements and fixes. Format: `id[:param=value]`.

## Plating rules

- Each `--test` / `testCommands` entry is an **argv token list** (tokenized, spawned with `shell: false`)
- No shell syntax: no `&&`, pipes, redirects, or env-var prefixes (`FOO=bar cmd`)
- Fail-fast: first non-zero exit stops remaining courses
- Windows: npm/.cmd shims get a `cmd /c` retry in the child spawn — still not a full shell

## Config file

Optional in target repo (`--cwd`): `cook.config.json` or `.cook.config.json`.

- Keys: `provider`, `chef`, `cook`, `kitchenDir`, `testCommand`, `testCommands`, `maxIterations`, `maxFixAttemptsPerSlice`, `persistExecutorSession`, `sessionTtlDays`, `maxSessions`
- Any CLI `--test` overrides config `testCommands` entirely
- Never store API keys in config — see `cook.config.example.json`

## Prompt / plan contract

- Chef edits only `PLAN.md` (plan phase); review verdict is the **last line**: `VERDICT: PASS`, `VERDICT: FAIL`, or `VERDICT: DONE`
- Cook implements only the `## Current Step` section of PLAN.md; a blocked cook starts its summary with `BLOCKED:` → dish fails
- Prompts enforce the house design standard: SOLID/GRASP/DRY, abstractions at function/class/file/module level, production-grade fault-tolerant design, self-explanatory code without comments — the chef FAILs reviews on violations
- Templates: `prompts/chef-plan.txt`, `chef-review.txt`, `cook-implement.txt`, `cook-fix.txt` — placeholders and the design standard are contract-checked by `src/selfcheck/prompts-plating.selfcheck.ts`

## Resume phases

| Saved phase | `--resume` behavior |
|-------------|---------------------|
| plan / implement | re-plan + implement current step |
| test / review / fix | continue plating loop, no re-implement |
| done | print completion, exit 0 |
| failed | print reason, exit non-zero unless `--force` |

## Writing good specs

Cook with Agents is built for **detailed, expanded specs implemented end to end** — one big, exhaustive prompt, not a trimmed-down ticket. Do not carve things "out of scope" to keep the spec small; if it belongs to the feature, spell it out.

- **Recommended flow**: run a grill session first (skill `grill-with-me` or `grill-with-docs`) to expand the idea into an exhaustive, unambiguous spec — then pass the entire output as the cook spec (via spec file)
- Cover everything: behavior, edge cases, error handling, file/module placement, naming, tests — the chef plans from what is written, not from what you meant
- Ask for Steps with objective acceptance criteria; cite the real plating commands the pipeline runs
- For refactors: incremental steps with green typecheck at every step
- For review-only dry-runs: instruct the chef to write the review sections into PLAN.md and leave no open implementation steps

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
| `kitchen already has a service in progress (pid N)` | Another live cook on same `--cwd` | Wait, kill pid N if stale, or use a different `--cwd`/worktree |
| `Agent … already has active run` on resume | Stale executor agent in session.json | `--resume --force`, or delete `executorAgentId` from `session.json` |
| Plating ENOENT on Windows | npm shim not directly spawnable | Automatic `cmd /c` retry; keep commands argv-safe |
| Rename/delete of repo folder blocked | Hung node/bash from an old run | Find via `wmic`/`Get-CimInstance` matching the repo path; kill, retry |

## Source layout

```
src/
  agents/           provider interfaces + createAgentProvider()
  providers/
    cursor/         shipped Cursor SDK adapter (only place for @cursor/sdk)
  cli/              entry + dishes/status subcommands
  config/           args, loadConfig, help text
  kitchen/          state, lock, secrets, session paths
  loop/             phase machine, resume, signal shutdown
  plating/          test pipeline, spawn, child process
  prompts/          template load + fill + plating vars
  selfcheck/        contract tests wired into npm run typecheck
  types/
prompts/            chef/cook prompt templates (repo root)
```
