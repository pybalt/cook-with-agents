export interface PlanStep {
  id: string;
  index: number;
  title: string;
  dependsOn: readonly string[];
  done: boolean;
}

export class DagDuplicateStepIdError extends Error {
  readonly name = "DagDuplicateStepIdError";

  constructor(public readonly stepId: string) {
    super(`Duplicate plan step id: ${stepId}`);
  }
}

export class DagUnknownDependencyError extends Error {
  readonly name = "DagUnknownDependencyError";

  constructor(
    public readonly stepId: string,
    public readonly dependencyId: string,
  ) {
    super(`Plan step "${stepId}" depends on unknown step id "${dependencyId}"`);
  }
}

export class DagCycleError extends Error {
  readonly name = "DagCycleError";

  constructor(public readonly stepIds: readonly string[]) {
    super(`Plan step dependency cycle: ${stepIds.join(" -> ")}`);
  }
}

export class DagInvalidPlanError extends Error {
  readonly name = "DagInvalidPlanError";

  constructor(message: string) {
    super(message);
  }
}
