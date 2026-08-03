import type { Phase, SessionState, Verdict } from "./types/types.js";
export type LoopEntry = "new-slice" | "test-cycle";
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
}
export declare function resolveResumeAction(input: ResumeInput): ResumeAction;
export declare function formatResumeFailureMessage(reviewBody: string, session: Pick<SessionState, "lastVerdict" | "fixAttempts" | "sliceIndex">, maxFixAttemptsPerSlice: number): string;
