import type { SessionUsage } from "./usage.js";
export type ProbePhase = "plan-angles" | "forage" | "review-burners" | "synthesize" | "done" | "failed";
export type ForagerSource = "codebase" | "web" | "burner";
type ForagerSpecShared = {
    id: string;
    brief: string;
};
export type ForagerSpec = (ForagerSpecShared & {
    source: "codebase";
    refs?: string[];
}) | (ForagerSpecShared & {
    source: "web";
    queries?: string[];
}) | (ForagerSpecShared & {
    source: "burner";
    hypothesis: string;
    test: string;
    maxIterations: number;
});
export type BurnerVerdict = "CONFIRMED" | "REJECTED" | "INCONCLUSIVE";
export interface BurnerOutcome {
    angleId: string;
    proposedVerdict: BurnerVerdict;
    reviewedVerdict?: BurnerVerdict;
    iterations: number;
    baselineExitCode: number;
    experimentExitCode: number;
    regressionResults: Record<string, number>;
    patchPath?: string;
    discarded: boolean;
}
export interface ProbeSessionState {
    probeId: string;
    brief: string;
    phase: ProbePhase;
    angles?: ForagerSpec[];
    completedAngleIds?: string[];
    blockedAngleIds?: string[];
    burnerOutcomes?: BurnerOutcome[];
    sandboxPaths?: Record<string, string>;
    findingsPath?: string;
    sourceCheckoutPath: string;
    startedAt: string;
    updatedAt: string;
    usage?: SessionUsage;
}
export {};
