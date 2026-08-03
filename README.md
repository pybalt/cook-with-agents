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
  CURRENT              dish pointer
  CURRENT_PROBE        probe pointer (independent from CURRENT)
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
  probes/<id>/
    BRIEF.md
    ANGLES.md
    findings/<angle-id>.md
    patches/<angle-id>.diff
    FINDINGS.md
    session.json
    run.log
    sandboxes/<angle-id>/   ephemeral burner worktrees (absent on a settled probe)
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
| `cook investigate "<brief>"` | Open a read-only probe: chef plans angles, foragers investigate, chef synthesizes `FINDINGS.md` |
| `cook investigate --brief-file <path>` | Same as investigate, reading the brief from disk (cmd-friendly) |
| `cook investigate --resume [probeId]` | Reheat an interrupted probe |
| `cook probes` | List probes under `.kitchen/probes/` (id, mtime, phase); marks current |
| `cook status --probe` | Inspect the current probe (phase, findings path) |
| `--cwd <path>` | Source checkout (kitchen artifacts and lock scoped here) |

Specs should be **large and exhaustive** — grill the idea first (`grill-with-me` / `grill-with-docs`), then pass the full output as the cook spec.

## Probes (`cook investigate`)

A **probe** is a read-only investigation session. It answers a question without landing code in your source checkout — foragers read the tree and the web; burners patch only disposable sandbox worktrees that are destroyed when the probe settles.

Composable pipeline:

```
investigate  →  grill (skill)  →  cook
   probe                            dish
FINDINGS.md                      SUMMARY.md
```

1. **plan-angles** — chef reads `BRIEF.md` and writes `ANGLES.md`
2. **forage** — parallel foragers explore angles
3. **review-burners** — chef reviews burner diffs and issues final verdicts (skipped when no burners)
4. **synthesize** — chef writes token-efficient `FINDINGS.md` for a downstream agent
5. **done** — sandboxes are gone; findings path is printed

Three forager sources:

| Source | Role |
|--------|------|
| `codebase` | Trace code, cite `path:line` refs — no pasted content |
| `web` | Search upstream docs, SDK behavior, changelogs (provider web search) |
| `burner` | Patch a sandbox to test a hypothesis; harness records baseline/experiment exit codes and a diff |

Every probe includes at least one **web** angle. If the chef omits one, the harness injects `web-context` automatically.

**Burner** angles test hypotheses in ephemeral `sandboxes/<angle-id>/` worktrees. The harness records baseline and experiment test exit codes and captures `patches/<angle-id>.diff` as evidence — the user's checkout is never written to. Burner angles require a focal `--test` (the first `--test` token list); without one, planned burners are dropped. Patches under `patches/` are evidence spikes, not merge candidates — re-derive the fix from `FINDINGS.md` in a `cook` run.

`cook probes` and `cook status --probe` load without `CURSOR_API_KEY`, like `cook dishes` and `cook status`.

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
  probe/            investigate phase machine, forager pool, burner sandboxes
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

## Monitoring

Tail `.kitchen/dishes/<id>/run.log` or `.kitchen/probes/<id>/run.log`, or use `cook status`, `cook status --dish`, or `cook status --probe`.

| Log line | Meaning |
|----------|---------|
| `opening the kitchen — dish <id>` | Dish session started |
| `rank <id> — cooking N step(s)` | Parallel rank started |
| `chef says: send it — next course` | Review PASS |
| `sent back to the line — cook is fixing the plate` | Review FAIL |
| `transport stall — retrying` | Recoverable provider error |
| `service complete — kitchen closed` | DONE |
| `opening recon — probe <id>` | Probe session started |
| `chef is scouting angles` | Chef writing `ANGLES.md` |
| `angles ready — N foragers (…)` | Parsed angle plan |
| `injected mandatory web angle — chef omitted one` | Harness added `web-context` |
| `no focal test — burner angles dropped` | No focal `--test`; burners removed |
| `forager <id> [codebase\|web] heading out` | Non-burner forager started |
| `burner <id> — lighting the sandbox at <path>` | Sandbox worktree created |
| `burner <id> — baseline exit=<n>` | Focal test before forager |
| `burner <id> — experiment exit=<n>, regression <summary>` | Focal/regression after forager |
| `burner <id> — sandbox killed` | Sandbox destroyed |
| `foragers back from the field — chef synthesizing` | Entering synthesis |
| `recon complete — findings at <path>` | Probe DONE |
| `probe went cold — <reason>` | Probe failed |

## Troubleshooting

| Symptom | Cause | Action |
|---------|-------|--------|
| `kitchen already has a service in progress (pid N)` | Another live cook or probe on same `--cwd` | Wait, or kill pid N if stale |
| `transport stall — retrying` then recovery | Provider disconnect | `cook --resume` or `cook investigate --resume` |
| Merge audit FIX loops on one step | Child work uncommitted | Commit in the child worktree before finishing |
| Child worktree cannot be created for a step | Step branch still checked out by a stale worktree | `git worktree list`, remove the stale entry, then `git worktree prune` |
| `provider "<id>" has no web search` on investigate | Provider lacks web search | Use `cursor` or another provider with `webSearch: true` |
| `cook status --probe` exits 1 naming `CURRENT_PROBE` | No current probe | Run `cook investigate` or pass a probe id to `--resume` |
| `cook probes` prints `(no probes)` | No probes under `.kitchen/probes/` | Expected on a fresh kitchen |
| Burner angles missing from `ANGLES.md` | No focal `--test` on `cook investigate` | Pass `--test <focal>`; first `--test` is the burner focal test |
| Dirty source checkout; burners see stale code | Sandboxes branch from committed `HEAD` | Commit or stash before investigating |
| Orphan `sandboxes/*` after interrupted probe | Crash mid-forage | `cook investigate --resume`; `--force` replans |
| Every forager returned `FORAGE: BLOCKED` | All angles blocked | Probe ends `failed`; read `run.log` and `blockedAngleIds` in session |
| Tempted to `git apply patches/*.diff` | Patch is spike evidence only | Re-derive the fix from `FINDINGS.md` in a `cook` run — never apply verbatim |

## Requirements

- Node ≥ 22.13
- `CURSOR_API_KEY` for agent runs with the default `cursor` provider
- A verifiable plating command in the target repo

### Dependency audit

`npm audit --omit=dev` may report a low-severity advisory in `undici` pulled in by `@cursor/sdk`. There is no safe override without replacing the SDK; treat it as a known transitive dependency until the SDK updates.

---

*If the chef names a step "mise en place the mutex" — feature, not bug.*
