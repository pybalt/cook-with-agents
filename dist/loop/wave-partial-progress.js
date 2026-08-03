function mapMergeFailureToOutcome(outcome) {
    switch (outcome.type) {
        case "merge-conflict":
            return { type: "merge-conflict", stepId: outcome.stepId };
        case "merge-recovery-failed":
            return { type: "merge-recovery-failed", stepId: outcome.stepId };
        case "audit-fix":
            return {
                type: "audit-fix",
                stepId: outcome.stepId,
                scope: outcome.scope,
            };
        case "audit-invalid-output":
            return {
                type: "audit-invalid-output",
                stepId: outcome.stepId,
                scope: outcome.scope,
            };
        case "audit-transport-exhausted":
            return {
                type: "audit-transport-exhausted",
                stepId: outcome.stepId,
                scope: outcome.scope,
            };
        case "audit-rollback":
            return {
                type: "audit-rollback",
                stepId: outcome.stepId,
                scope: outcome.scope,
            };
    }
}
export function resolveWavePartialProgress(input) {
    const { earlyOutcome, mergeInput, mergedThisIteration, stepsStillNeedingCook, stepsStillUnmerged, } = input;
    if (mergeInput.kind === "outcome" && mergeInput.outcome.type !== "merged") {
        return mapMergeFailureToOutcome(mergeInput.outcome);
    }
    const waveComplete = stepsStillNeedingCook.length === 0 && stepsStillUnmerged.length === 0;
    if (waveComplete && mergedThisIteration.length > 0) {
        return {
            type: "implemented",
            stepId: mergedThisIteration[0],
            stepIds: [...mergedThisIteration],
        };
    }
    return {
        type: earlyOutcome.type,
        stepId: earlyOutcome.stepId,
        madeProgress: mergedThisIteration.length > 0,
    };
}
//# sourceMappingURL=wave-partial-progress.js.map