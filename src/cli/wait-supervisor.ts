import { classifyFailure } from "../agents/failure-taxonomy.js";
import { LockHeldError } from "../kitchen/lock.js";
import { transportBackoffMs } from "../loop/transport-retry.js";
import type { FailureClass } from "../agents/failure-taxonomy.js";
import type { GrillConfig, SessionState } from "../types/types.js";

export const LOCK_BUSY_BACKOFF_MS = 1000;

export interface ProgressFingerprint {
  phase: SessionState["phase"];
  sliceIndex: number;
  iteration: number;
  updatedAt: string;
}

export function progressFingerprint(session: SessionState): ProgressFingerprint {
  return {
    phase: session.phase,
    sliceIndex: session.sliceIndex,
    iteration: session.iteration,
    updatedAt: session.updatedAt,
  };
}

export function fingerprintKey(fp: ProgressFingerprint): string {
  return `${fp.phase}:${fp.sliceIndex}:${fp.iteration}`;
}

export function planProgressKey(fp: ProgressFingerprint): string {
  return String(fp.sliceIndex);
}

export type RunnerOutcome =
  | { kind: "return"; exitCode: number }
  | { kind: "throw"; error: unknown };

export interface WaitSupervisorState {
  restartsWithoutProgress: number;
  restartsWithoutPlanProgress: number;
  lastFingerprint: string | null;
  lastPlanKey: string | null;
  transportAttempt: number;
}

export function createWaitSupervisorState(): WaitSupervisorState {
  return {
    restartsWithoutProgress: 0,
    restartsWithoutPlanProgress: 0,
    lastFingerprint: null,
    lastPlanKey: null,
    transportAttempt: 0,
  };
}

export function computeSupervisorBackoffMs(attempt: number, maxMs?: number): number {
  const base = transportBackoffMs(attempt);
  if (maxMs !== undefined && maxMs > 0) {
    return Math.min(base, maxMs);
  }
  return base;
}

export function classifyRunnerOutcome(outcome: RunnerOutcome): FailureClass | "ok" {
  if (outcome.kind === "throw") {
    return classifyFailure(outcome.error);
  }
  if (outcome.exitCode !== 0) {
    return "operational";
  }
  return "ok";
}

export function isLockBusyOutcome(outcome: RunnerOutcome): boolean {
  return outcome.kind === "throw" && outcome.error instanceof LockHeldError;
}

export function classifyWaitOutcome(
  outcome: RunnerOutcome,
  session: SessionState,
): FailureClass | "ok" {
  if (isLockBusyOutcome(outcome)) {
    return "ok";
  }
  if (session.phase === "recovery") {
    if (session.recovery?.cause === "transport") {
      return "transport";
    }
    if (outcome.kind === "return") {
      return "ok";
    }
  }
  const runnerClass = classifyRunnerOutcome(outcome);
  if (runnerClass !== "ok") {
    return runnerClass;
  }
  if (session.recovery?.cause === "transport") {
    return "transport";
  }
  return "ok";
}

export function maxRestartsWithoutProgress(config: GrillConfig): number {
  return config.maxSupervisorRestartsWithoutProgress ?? 5;
}

export function maxRestartsWithoutPlanProgress(config: GrillConfig): number {
  return config.maxSupervisorRestartsWithoutPlanProgress ?? 10;
}

export interface SessionProgress {
  progressed: boolean;
  restartsWithoutProgress: number;
  planProgressed: boolean;
  restartsWithoutPlanProgress: number;
}

export function recordSessionProgress(
  state: WaitSupervisorState,
  session: SessionState,
): SessionProgress {
  const snapshot = progressFingerprint(session);
  const fp = fingerprintKey(snapshot);
  const planKey = planProgressKey(snapshot);

  if (state.lastFingerprint === null) {
    state.lastFingerprint = fp;
    state.lastPlanKey = planKey;
    return {
      progressed: false,
      restartsWithoutProgress: 0,
      planProgressed: false,
      restartsWithoutPlanProgress: 0,
    };
  }

  if (planKey !== state.lastPlanKey) {
    state.lastPlanKey = planKey;
    state.restartsWithoutPlanProgress = 0;
  } else {
    state.restartsWithoutPlanProgress += 1;
  }
  const planProgressed = state.restartsWithoutPlanProgress === 0;

  if (fp !== state.lastFingerprint) {
    state.lastFingerprint = fp;
    state.restartsWithoutProgress = 0;
    state.transportAttempt = 0;
    return {
      progressed: true,
      restartsWithoutProgress: 0,
      planProgressed,
      restartsWithoutPlanProgress: state.restartsWithoutPlanProgress,
    };
  }

  state.restartsWithoutProgress += 1;
  return {
    progressed: false,
    restartsWithoutProgress: state.restartsWithoutProgress,
    planProgressed,
    restartsWithoutPlanProgress: state.restartsWithoutPlanProgress,
  };
}

export type SupervisorDecision =
  | { action: "continue" }
  | { action: "backoff"; backoffMs: number }
  | { action: "circuit-break"; message: string }
  | { action: "fatal"; message: string };

function circuitBreakMessage(config: GrillConfig): string {
  const max = maxRestartsWithoutProgress(config);
  return `cook wait: exceeded maxSupervisorRestartsWithoutProgress (${max}) without session progress`;
}

function planCircuitBreakMessage(config: GrillConfig): string {
  const max = maxRestartsWithoutPlanProgress(config);
  return `cook wait: exceeded maxSupervisorRestartsWithoutPlanProgress (${max}) — the dish kept iterating without completing a plan step`;
}

function fatalMessage(outcome: RunnerOutcome, failureClass: FailureClass): string {
  if (outcome.kind === "throw") {
    const detail = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    return `cook wait: unrecoverable ${failureClass} error: ${detail}`;
  }
  return `cook wait: resume runner exited ${outcome.exitCode} (${failureClass})`;
}

export function decideAfterRunner(
  config: GrillConfig,
  state: WaitSupervisorState,
  session: SessionState,
  outcome: RunnerOutcome,
): SupervisorDecision {
  if (isLockBusyOutcome(outcome)) {
    return {
      action: "backoff",
      backoffMs: LOCK_BUSY_BACKOFF_MS,
    };
  }

  const progress = recordSessionProgress(state, session);
  const max = maxRestartsWithoutProgress(config);
  const planMax = maxRestartsWithoutPlanProgress(config);
  const failureClass = classifyWaitOutcome(outcome, session);

  if (failureClass === "transport") {
    if (progress.restartsWithoutProgress > max) {
      return { action: "circuit-break", message: circuitBreakMessage(config) };
    }
    if (progress.restartsWithoutPlanProgress > planMax) {
      return { action: "circuit-break", message: planCircuitBreakMessage(config) };
    }
    state.transportAttempt += 1;
    return {
      action: "backoff",
      backoffMs: computeSupervisorBackoffMs(state.transportAttempt, config.supervisorBackoffMaxMs),
    };
  }

  if (failureClass !== "ok") {
    return { action: "fatal", message: fatalMessage(outcome, failureClass) };
  }

  if (progress.restartsWithoutProgress > max) {
    return { action: "circuit-break", message: circuitBreakMessage(config) };
  }

  if (progress.restartsWithoutPlanProgress > planMax) {
    return { action: "circuit-break", message: planCircuitBreakMessage(config) };
  }

  return { action: "continue" };
}
