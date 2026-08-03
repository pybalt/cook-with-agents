import type { FailureClass } from "../agents/failure-taxonomy.js";
import type { GrillConfig, SessionState } from "../types/types.js";
export interface ProgressFingerprint {
    phase: SessionState["phase"];
    sliceIndex: number;
    iteration: number;
    updatedAt: string;
}
export declare function progressFingerprint(session: SessionState): ProgressFingerprint;
export declare function fingerprintKey(fp: ProgressFingerprint): string;
export declare function planProgressKey(fp: ProgressFingerprint): string;
export type RunnerOutcome = {
    kind: "return";
    exitCode: number;
} | {
    kind: "throw";
    error: unknown;
};
export interface WaitSupervisorState {
    restartsWithoutProgress: number;
    restartsWithoutPlanProgress: number;
    lastFingerprint: string | null;
    lastPlanKey: string | null;
    transportAttempt: number;
}
export declare function createWaitSupervisorState(): WaitSupervisorState;
export declare function computeSupervisorBackoffMs(attempt: number, maxMs?: number): number;
export declare function classifyRunnerOutcome(outcome: RunnerOutcome): FailureClass | "ok";
export declare function classifyWaitOutcome(outcome: RunnerOutcome, session: SessionState): FailureClass | "ok";
export declare function maxRestartsWithoutProgress(config: GrillConfig): number;
export declare function maxRestartsWithoutPlanProgress(config: GrillConfig): number;
export interface SessionProgress {
    progressed: boolean;
    restartsWithoutProgress: number;
    planProgressed: boolean;
    restartsWithoutPlanProgress: number;
}
export declare function recordSessionProgress(state: WaitSupervisorState, session: SessionState): SessionProgress;
export type SupervisorDecision = {
    action: "continue";
} | {
    action: "backoff";
    backoffMs: number;
} | {
    action: "circuit-break";
    message: string;
} | {
    action: "fatal";
    message: string;
};
export declare function decideAfterRunner(config: GrillConfig, state: WaitSupervisorState, session: SessionState, outcome: RunnerOutcome): SupervisorDecision;
