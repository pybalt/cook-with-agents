# Cook with Agents

**A tiny kitchen for long-running agent loops.** You write a detailed spec; a **chef** plans and reviews, a **cook** implements and fixes, and the **plating line** runs your tests until the dish is done.

The harness is **agent-provider agnostic** — the loop, kitchen, and plating pipeline do not care which SDK backs the chef and cook. **The only shipped provider today is [Cursor](https://cursor.com)** (`provider: cursor`, `@cursor/sdk` in `src/providers/cursor/`). You need `CURSOR_API_KEY` for real runs with the default provider.

Not affiliated with any actual restaurant. May contain traces of `grok-4.5`.

## Why "agents" and not "cursor"

The name reflects the architecture: `createAgentProvider()` injects a backend; the CLI and loop speak provider-neutral interfaces. Cursor is the default implementation, not the product identity. Additional providers (HTTP APIs, other SDKs, mocks) plug in under `src/providers/` without renaming the tool.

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
    session.json
    run.log
```

Prompt templates live at repo root in `prompts/` (`chef-plan.txt`, `chef-review.txt`, `cook-implement.txt`, `cook-fix.txt`).

## Commands

| Command | What it does |
|---------|----------------|
| `cook "<spec>"` | Full loop: plan → cook → plate → review → fix |
| `cook --dry-run "<spec>"` | Chef writes PLAN only (scope/review without implementation) |
| `cook --resume` | Reheat the CURRENT dish |
| `cook dishes` / `cook status` | Inspect the rail |
| `--cwd <path>` | Target repo (git worktree-safe — each cwd gets its own `.kitchen/`) |

Specs should be **large and exhaustive** — grill the idea first (`grill-with-me` / `grill-with-docs`), then pass the full output as the cook spec.

## Plating pipeline

```cmd
npm run cook -- "Ship feature X" --test npm run typecheck --test npm test
```

Argv token lists, not shell scripts. Fail-fast on first non-zero exit.

## Source layout

```
src/
  agents/           provider interfaces + createAgentProvider()
  providers/
    cursor/         shipped Cursor SDK adapter
  cli/              entry + dishes/status
  config/           args, loadConfig, help
  kitchen/          state, lock, sessions
  loop/             phase machine
  plating/          test pipeline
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
