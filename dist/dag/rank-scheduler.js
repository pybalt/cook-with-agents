function toCompletedSet(completedIds) {
    return completedIds instanceof Set ? new Set(completedIds) : new Set(completedIds);
}
export function isStepCompleted(step, completedIds) {
    const completed = toCompletedSet(completedIds);
    return step.done || completed.has(step.id);
}
function dependenciesSatisfied(step, stepsById, completedIds) {
    return step.dependsOn.every((dependencyId) => {
        const dependency = stepsById.get(dependencyId);
        if (!dependency) {
            return false;
        }
        return isStepCompleted(dependency, completedIds);
    });
}
export function listReadySteps(steps, completedIds) {
    const stepsById = new Map(steps.map((step) => [step.id, step]));
    return steps.filter((step) => !isStepCompleted(step, completedIds) &&
        dependenciesSatisfied(step, stepsById, completedIds));
}
export function selectReadyRank(steps, completedIds, maxParallelSteps) {
    if (!Number.isInteger(maxParallelSteps) || maxParallelSteps < 1) {
        throw new RangeError("maxParallelSteps must be an integer >= 1");
    }
    return listReadySteps(steps, completedIds).slice(0, maxParallelSteps);
}
export function selectNextRankWave(steps, completedIds, maxParallelSteps) {
    return selectReadyRank(steps, completedIds, maxParallelSteps);
}
//# sourceMappingURL=rank-scheduler.js.map