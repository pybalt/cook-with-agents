# Spec: Robust recovery hardening (A–J)

Harden the cook-with-agents harness so transport failures, fatals, recovery resume, plating retries, plan-contract drift, and kitchen locks are typed, bounded, and crash-safe. Do not improvise scope beyond this document.

This work builds on already-landed Plan C pieces (opaque run errors recoverable; loop-owned transport budget; cook `send()` dispose-and-rethrow; git reconcile helpers; transport-exhausted forgets child executor). Do not regress those behaviors.

## Non-goals

- Do not implement `cook investigate` / probe feature work here.
- Do not change prompt wording except where this spec explicitly requires Current Step repair.
- Do not invent new providers.

## Architecture base (required)

Introduce provider-agnostic failure taxonomy and explicit recovery intent.

### Error taxonomy

Centralize classification (provider-agnostic helpers under `src/agents/`):

| Class | Meaning | Retry | Terminal |
|-------|---------|-------|----------|
| transport | RecoverableSessionError / node transport | `runWithTransportRetry` only | recovery with transport intent |
| provider-fatal | ProviderFatalError / CursorAgentError fatal | none | `phase=failed`, exit 1 |
| invalid-agent-output | unparseable agent text | one format reprompt max | recovery |
| operational | real FIX / FAIL / BLOCKED | existing fix/replan flows | existing |
| infrastructure | git/worktree/lock failures | none or bounded | recovery or failed per path |

Rule: `runWithTransportRetry` wraps **one** idempotent agent invocation or **one** plating course — never a multi-step pipeline. Never `catch { escalateTransportExhaustion() }` for arbitrary errors.

### RecoveryIntent (persist on SessionState)

```ts
type RecoveryIntent =
  | "continue-rank"
  | "retry-child-audit"
  | "retry-parent-audit"
  | "fix-on-parent"
  | "retry-plating"
  | "replan";

interface RecoveryState {
  intent: RecoveryIntent;
  cause: "transport" | "provider-fatal" | "invalid-agent-output" | "operational" | "infrastructure";
  stepId?: string;
  courseIndex?: number;
  attempts: number;
  madeProgress: boolean;
}
```

`resolveResumeAction` must prefer `session.recovery.intent`. Infer from fields only for legacy sessions lacking `recovery`.

Clear `recovery` only when the targeted operation succeeds.

---

## Letter A — Merge-audit transport ≠ MERGE: FIX

Replace overloaded audit results with a discriminated union:

```ts
type MergeAuditResult =
  | { status: "verdict"; verdict: "PASS" | "FIX" | "ROLLBACK_RANK"; scope: "child" | "parent"; output: string }
  | { status: "invalid-output"; scope: "child" | "parent"; output: string }
  | { status: "transport-exhausted"; scope: "child" | "parent" };
```

Behavior:

- `PASS` → continue
- `FIX` → burn fix attempts (existing)
- `ROLLBACK_RANK` → rollback (existing)
- `invalid-output` → one format reprompt; no code changes; then recovery if still invalid
- `transport-exhausted` → recovery with intent `retry-child-audit` or `retry-parent-audit`; **do not** burn fixAttempts; **do not** route fix-on-child
- fatal → dish failed

Files: `src/loop/merge-audit-stub.ts`, `src/loop/merge-audit.ts`, `src/loop/rank-parallel.ts`, `src/loop/width1-cook-outcome.ts`.

---

## Letter B + G — Parent vs child agent IDs

Split namespaces:

```ts
parentExecutorAgentId?: string;
executorAgentIds?: Record<string, string>;
```

Helpers: `record/resolve/forgetParentExecutorAgentId` and per-step child helpers.

Remove legacy `executorAgentId` fallback that couples parent and child. `forgetExecutorAgentId(stepId)` must never clear parent.

On parent review-fix transport exhaustion: forget parent agent, set `recovery.intent = "fix-on-parent"`.

On cook dispose-for-retry: notify `onSessionIdChange(undefined)` so session.json does not keep a disposed id.

Migration: discard ambiguous legacy `executorAgentId` rather than guessing role (fresh agent is safer).

Files: `src/types/types.ts`, `src/kitchen/state.ts`, `src/loop/loop.ts`, `src/loop/parent-fix.ts`, `src/providers/cursor/cursor-cook-session.ts`.

---

## Letter C — Resume parent-fix as fix-on-parent

Persist explicit recovery intent (see architecture). Prefer intent over inferring from `currentRankStepIds`.

Legacy fallback only:

1. active child paths or incomplete wave → `continue-rank`
2. `lastVerdict=FAIL` + no children + parent present → `fix-on-parent`
3. else → `replan`

Files: `src/loop/resume-action.ts`, `src/loop/loop.ts`, transport escalation call sites.

---

## Letter D — Plating checkpoint per course

Remove outer `runWithTransportRetry` around the entire plating pipeline.

Persist:

```ts
interface PlatingCheckpoint {
  fingerprint: string; // courses + parent HEAD + slice/rank
  completed: Array<{ index: number; courseId: string; exitCode: number; output: string }>;
  nextIndex: number;
}
```

- Command courses: run once; checkpoint immediately
- Taster: wrap **only that course** in transport retry
- Exhaustion: `recovery.intent = "retry-plating"`, keep completed courses
- Resume: validate fingerprint; continue from `nextIndex`
- Invalidate checkpoint on HEAD/config/course fingerprint change, force, or slice advance
- Clear on full PASS

Document that non-idempotent external commands need their own idempotency (crash between effect and checkpoint cannot be exactly-once).

Files: `src/plating/*`, `src/loop/loop.ts`, `src/kitchen/state.ts`, `src/types/types.ts`.

---

## Letter E — wait is transport-only + circuit breaker

`cook wait` must:

- retry transport with backoff
- exit 1 immediately on provider-fatal / missing session / unrecoverable errors
- track progress `(phase, sliceIndex, iteration, updatedAt)`
- reset restart counter when progress advances
- exit 1 after `maxSupervisorRestartsWithoutProgress` (default 5) with no progress
- never infinite-retry fatals

Config keys: `maxSupervisorRestartsWithoutProgress`, optional `supervisorBackoffMaxMs`.

Files: `src/cli/wait-cli.ts`, `src/config/config.ts`, `src/types/types.ts`.

---

## Letter F — phasePlan/phaseReview fatal handling

Never call `escalateTransportExhaustion` from a catch-all.

Typed agent phase outcomes:

```ts
type AgentPhaseOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "transport-exhausted" }
  | { status: "invalid-output"; output: string };
```

Fatal: set `phase=failed`, finalize, propagate exit 1.

`--dry-run`: fatal during plan returns 1, not 0.

Align `phaseReview` and merge-audit fatal paths with the same taxonomy.

Files: `src/loop/loop.ts`, `src/loop/merge-audit.ts`, `src/agents/errors.ts`.

---

## Letter H — Candidate reconciliation (not auto-cooked)

Harden git reconciliation beyond binary dirty/ahead → cooked.

Introduce candidate delivery:

```ts
reconciledRankStepIds?: string[]; // candidate work after interrupted cook
cookedRankStepIds?: string[];     // agent-complete OR audit-accepted candidate
mergedRankStepIds?: string[];
```

Semantics:

- dirty/ahead after transport → mark **reconciled** (candidate), not cooked
- successful `send()` finalize → cooked
- reconciled candidates go to **child merge audit without re-cook**
- audit PASS → promote cooked and merge
- audit FIX → fix-on-child
- audit transport → retry audit intent, not re-cook
- harness-only commits (`child: sync before rebase`, `parent: sync before merge`) do not qualify as candidate work alone
- empty/trivial diffs do not qualify

On dirty reconcile: commit with identifiable recovery message `cook-recovery: candidate step <id>`, record baseline/candidate SHAs and changed paths in recovery notes.

Files: `src/kitchen/worktrees/lifecycle.ts`, `src/kitchen/worktrees/child-commit.ts`, `src/loop/rank-parallel.ts`, `src/types/types.ts`.

---

## Letter I — Current Step drift is a hard gate

`auditPlanCurrentStepContract` must **block** cook, not only log.

Before implement, continue-rank, and fix:

1. compute scheduler wave
2. parse `## Current Step`
3. require exact id set match
4. require non-empty body per wave step (Files + Acceptance Criteria present)
5. compare optional persisted scope hash

On drift:

```ts
session.recovery = { intent: "replan", cause: "operational", attempts: 0, madeProgress: false };
```

Do not run cooks.

`phasePlan` must **not** skip chef with “plan already ready” when drift exists; run a focused Current Step repair (or full replan), then re-validate. Cap repair attempts; if still invalid → failed with clear notes.

Files: `src/dag/parse-current-step.ts`, `src/loop/loop.ts`, `src/prompts/prompts.ts`, `prompts/chef-plan.txt` (only strengthen Current Step refresh rule).

---

## Letter J — kitchen.lock v2

Structured lock JSON:

```json
{
  "version": 2,
  "ownerToken": "uuid",
  "pid": 1234,
  "dishId": "...",
  "cwd": "...",
  "startedAt": "...",
  "heartbeatAt": "..."
}
```

Rules:

- exclusive create acquire
- heartbeat only if ownerToken matches
- release only by same token
- dead PID → reclaim
- legacy plain-PID file still readable (migrate on acquire)
- corrupt lock: reclaim only if safely abandoned; else fail closed
- **never** steal a lock solely because heartbeat expired while PID is alive (risk of dual cooks)
- suspected hung (live PID + stale heartbeat): cooperative shutdown request + grace; exit 1; takeover only via explicit `--takeover-stale`

Loop must refresh heartbeat while running.

Files: `src/kitchen/lock.ts`, `src/loop/loop.ts`, `src/cli/wait-cli.ts`, `src/cli.ts`, `src/config/config.ts`.

---

## Same-iteration partial progress (required with H)

After cook early-exit:

1. reconcile all wave children to candidates/cooked
2. run audit/merge for ready/candidate siblings that qualify
3. if all accepted → return implemented even if stream failed
4. if partial → return progress-preserving outcome and continue-rank for remaining only
5. invalidate only the failed step’s agent
6. do not burn a no-progress recovery iteration when merges landed

---

## Acceptance criteria

- No fatal enters transport retry.
- No transport is treated as MERGE: FIX.
- No nested retry budgets.
- No disposed agent id remains persisted.
- Recovery always has explicit intent (or safe legacy fallback).
- Candidate work is never re-cooked before audit.
- Candidate work never merges without audit PASS.
- Completed plating courses are not re-run because a later course fails transport.
- `cook wait` exits on fatal; circuit-breaks transport without progress.
- Current Step drift blocks execution until repaired.
- Live locks are never stolen implicitly.
- Crash/restart recovers from session.json for each critical transition.
- `npm run typecheck` passes (all selfchecks).

## Required selfchecks (add/extend)

- Merge audit: PASS/FIX/ROLLBACK/invalid/transport/fatal for child and parent
- Parent fix: transport clears parent agent; resume → fix-on-parent
- Resume matrix for every RecoveryIntent
- Candidate reconcile: dirty, committed, harness-only, empty, repeated
- Parallel wave: sibling success + sibling transport → same-iteration merge of ready sibling
- Plating checkpoint: resume, fingerprint drift, fail-fast
- Wait: fatal one-shot exit 1; transport bounded; progress resets counter
- Plan contract: stale ids / empty scope block; repair success path
- Lock: legacy, dead PID, corrupt, heartbeat ownership, wrong-owner release

## Implementation order (chef must encode as Step DAG)

1. Error taxonomy + RecoveryIntent persistence
2. A merge-audit outcomes
3. B/G parent/child agent IDs
4. C resume-by-intent
5. H candidate reconciliation
6. Same-iteration partial progress
7. F fatal handling plan/review/dry-run
8. E wait circuit breaker
9. D plating checkpoints
10. I Current Step hard gate
11. J lock v2 + heartbeat
12. Selfchecks + docs in skill/README only if needed for new CLI flags (`--takeover-stale`, wait config keys)

## Constraints

- Keep provider SDK imports under `src/providers/cursor/` only.
- Conventional code style of the repo; English identifiers; no drive-by refactors.
- Small focused commits inside child worktrees.
- Update help/selfchecks for any new CLI/config keys.
