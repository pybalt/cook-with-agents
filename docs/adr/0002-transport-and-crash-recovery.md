---
status: accepted
---

# Transport and crash recovery for long Dish sessions

Long Dishes (minutes to hours) must survive transient agent-provider / network failures (e.g. `ECONNRESET`, `ConnectError`, aborted streams) and abrupt harness death without leaving a silent stall (`phase=implement`, stale `kitchen.lock`, dead PID). We extend **Recovery** beyond merge/plate semantics: classify transport failures as recoverable at the **provider boundary**, retry with bounds inside the loop, persist enough context to resume, and treat `--resume` on an interrupted Dish as the normal path — not `--force`.

## Considered options (rejected)

- **Fail the Dish on any SDK disconnect** — rejected: too brittle for long sessions; matches what happened when the productive run died at Step 5 with no log line after `cook is cooking`.
- **Only manual restart** — rejected: user must notice a 40-minute stall and know to `--resume`; harness should make interruption obvious and resumable.
- **Infinite retry on transport** — rejected: bounded retries + backoff, then Recovery (retry same Step/phase or chef replan), then optional hard-stop only at safety caps.
- **Cursor-specific retry logic in the loop** — rejected: violates provider isolation; loop must not import `@cursor/sdk` or branch on `ConnectError`.

## Provider error contract (provider-agnostic)

The loop and kitchen speak only **`RecoverableSessionError`** and **`ProviderFatalError`** (`src/agents/errors.ts`). Vendor SDK types never cross the provider boundary.

Each shipped provider implements a single classification entry point under `src/providers/<name>/` (name is illustrative; Cursor may keep `cursor-errors.ts`):

```ts
type ProviderErrorKind = "recoverable" | "fatal";

function classifyProviderError(err: unknown): ProviderErrorKind;
```

Rules:

| Outcome | When | What the provider throws |
|---------|------|---------------------------|
| **recoverable** | Transient transport, stale session, agent busy, or other safe-to-retry conditions | `RecoverableSessionError` (message preserves cause) |
| **fatal** | Auth, invalid config, unrecoverable agent state, or non-retryable vendor errors | `ProviderFatalError` |

Chef and cook paths **must** route all caught errors through `classifyProviderError` before rethrowing. The loop **must not** duplicate vendor-specific classification.

Optional shared helper in `src/agents/` (no SDK imports): e.g. `isNodeTransportFailure(err)` — detects generic Node/network signals (`ECONNRESET`, `ETIMEDOUT`, `ECONNREFUSED`, `EPIPE`, aborted read/write). Providers **may** use it inside their classifier; the loop **must not** depend on it directly — only on thrown error types.

Adding a new provider means implementing `classifyProviderError` for that vendor’s errors, not changing loop retry policy.

## Shape

| Layer | Behavior |
|-------|----------|
| **Provider adapter** | `classifyProviderError` maps vendor + shared transport heuristics → `RecoverableSessionError` \| `ProviderFatalError`. Cursor maps at minimum: transport class (`ConnectError`, stream reset, …), agent busy, stale agent. Cook may recreate agent session after recoverable failure (existing pattern). Chef must use the same classifier (today chef is fatal-only — fix as part of this ADR). |
| **Loop** | Catch **only** `RecoverableSessionError`: log a kitchen line (transport stall), persist `session.recoveryNotes` + `updatedAt`, release lock on exit paths, do **not** leave process dying uncaught mid-phase. Bounded in-turn retries (configurable default, e.g. 3 with backoff) before escalating to Recovery. Never import vendor SDK types. |
| **Recovery (transport)** | Dish stays alive. Retry the same phase/Step assignment (same child worktree if still valid). If retries exhaust, chef replan with error context — same philosophy as merge/plate Recovery (default keep parent progress). |
| **Crash / `--resume`** | If holder PID in `kitchen.lock` is dead, reclaim lock. Resume from saved `phase` without `--force` when the Dish was interrupted (not `failed`). On resume, cancel orphan agent runs; recreate cook session when `executorAgentId` is stale. Harness concern — fully provider-agnostic. |
| **Observability** | Log transport recovery attempts; `run.log` line when harness exits resumably after transport failure so silence is not mistaken for progress. |

## Consequences

- Refactor Cursor’s `isRecoverableCursorError` into `classifyProviderError`; extend with transport class; wire chef through the same path.
- Selfcheck: provider contract documents that adapters classify errors; synthetic transport errors map to recoverable; loop selfcheck catches `RecoverableSessionError` retry path without `@cursor/sdk` imports.
- Session schema gains durable transport/recovery notes (may reuse `recoveryNotes` from parallel-kitchen work).
- Productive harness must be updated when this ships; until then, `--resume` after crash is the manual workaround.
- `cook wait` should treat resumable interruption as not DONE (keep blocking or exit with clear “interrupted, run --resume”).
