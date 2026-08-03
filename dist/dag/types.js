export class DagDuplicateStepIdError extends Error {
    stepId;
    name = "DagDuplicateStepIdError";
    constructor(stepId) {
        super(`Duplicate plan step id: ${stepId}`);
        this.stepId = stepId;
    }
}
export class DagUnknownDependencyError extends Error {
    stepId;
    dependencyId;
    name = "DagUnknownDependencyError";
    constructor(stepId, dependencyId) {
        super(`Plan step "${stepId}" depends on unknown step id "${dependencyId}"`);
        this.stepId = stepId;
        this.dependencyId = dependencyId;
    }
}
export class DagCycleError extends Error {
    stepIds;
    name = "DagCycleError";
    constructor(stepIds) {
        super(`Plan step dependency cycle: ${stepIds.join(" -> ")}`);
        this.stepIds = stepIds;
    }
}
export class DagInvalidPlanError extends Error {
    name = "DagInvalidPlanError";
    constructor(message) {
        super(message);
    }
}
//# sourceMappingURL=types.js.map