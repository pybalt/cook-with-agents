export type SalvageableCookEarlyOutcome = {
    type: "transport-exhausted";
    stepId: string;
    madeProgress: boolean;
} | {
    type: "cook-failed";
    stepId: string;
    madeProgress: boolean;
};
export type WavePartialMergeInput = {
    kind: "no-ready";
} | {
    kind: "outcome";
    outcome: WavePartialMergeOutcome;
};
export type WavePartialMergeOutcome = {
    type: "merged";
} | {
    type: "audit-fix";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-invalid-output";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-transport-exhausted";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-rollback";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "merge-conflict";
    stepId: string;
} | {
    type: "merge-recovery-failed";
    stepId: string;
};
export type WavePartialCookOutcome = {
    type: "implemented";
    stepId: string;
    stepIds: string[];
} | {
    type: "merge-conflict";
    stepId: string;
} | {
    type: "merge-recovery-failed";
    stepId: string;
} | {
    type: "audit-fix";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-invalid-output";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-transport-exhausted";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "audit-rollback";
    stepId: string;
    scope: "child" | "parent";
} | {
    type: "transport-exhausted";
    stepId: string;
    madeProgress: boolean;
} | {
    type: "cook-failed";
    stepId: string;
    madeProgress: boolean;
};
export type WavePartialProgressInput = {
    earlyOutcome: SalvageableCookEarlyOutcome;
    mergeInput: WavePartialMergeInput;
    mergedThisIteration: readonly string[];
    stepsStillNeedingCook: readonly string[];
    stepsStillUnmerged: readonly string[];
};
export declare function resolveWavePartialProgress(input: WavePartialProgressInput): WavePartialCookOutcome;
