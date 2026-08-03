export interface PlanStep {
    id: string;
    index: number;
    title: string;
    dependsOn: readonly string[];
    done: boolean;
}
export declare class DagDuplicateStepIdError extends Error {
    readonly stepId: string;
    readonly name = "DagDuplicateStepIdError";
    constructor(stepId: string);
}
export declare class DagUnknownDependencyError extends Error {
    readonly stepId: string;
    readonly dependencyId: string;
    readonly name = "DagUnknownDependencyError";
    constructor(stepId: string, dependencyId: string);
}
export declare class DagCycleError extends Error {
    readonly stepIds: readonly string[];
    readonly name = "DagCycleError";
    constructor(stepIds: readonly string[]);
}
export declare class DagInvalidPlanError extends Error {
    readonly name = "DagInvalidPlanError";
    constructor(message: string);
}
