import type { Phase, RecoveryIntent, RecoveryState, SessionState, Verdict } from "../types/types.js";
export type LoopEntry = "new-slice" | "test-cycle" | "fix-on-child" | "fix-on-parent" | "continue-rank";
export type ResumeAction = {
    type: "exit";
    exitCode: 0;
    message: string;
} | {
    type: "exit";
    exitCode: 1;
    message: string;
} | {
    type: "run";
    entry: LoopEntry;
};
export interface ResumeInput {
    phase: Phase;
    lastVerdict?: Verdict;
    force: boolean;
    failureMessage: string;
    recovery?: RecoveryState;
    currentRankId?: string;
    currentRankStepIds?: string[];
    childWorktreePaths?: Record<string, string>;
    parentWorktreePath?: string;
}
export declare function loopEntryFromRecoveryIntent(intent: RecoveryIntent): LoopEntry;
export declare function resolveResumeAction(input: ResumeInput): ResumeAction;
export declare function formatResumeFailureMessage(reviewBody: string, session: Pick<SessionState, "lastVerdict" | "fixAttempts" | "sliceIndex">, maxFixAttemptsPerSlice: number): string;
