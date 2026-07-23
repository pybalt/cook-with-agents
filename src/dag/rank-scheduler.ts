import type { PlanStep } from "./types.js";

function toCompletedSet(completedIds: ReadonlySet<string> | readonly string[]): Set<string> {
  return completedIds instanceof Set ? new Set(completedIds) : new Set(completedIds);
}

export function isStepCompleted(
  step: PlanStep,
  completedIds: ReadonlySet<string> | readonly string[],
): boolean {
  const completed = toCompletedSet(completedIds);
  return step.done || completed.has(step.id);
}

function dependenciesSatisfied(
  step: PlanStep,
  stepsById: ReadonlyMap<string, PlanStep>,
  completedIds: ReadonlySet<string> | readonly string[],
): boolean {
  return step.dependsOn.every((dependencyId) => {
    const dependency = stepsById.get(dependencyId);
    if (!dependency) {
      return false;
    }
    return isStepCompleted(dependency, completedIds);
  });
}

export function listReadySteps(
  steps: readonly PlanStep[],
  completedIds: ReadonlySet<string> | readonly string[],
): PlanStep[] {
  const stepsById = new Map(steps.map((step) => [step.id, step]));
  return steps.filter(
    (step) =>
      !isStepCompleted(step, completedIds) &&
      dependenciesSatisfied(step, stepsById, completedIds),
  );
}

export function selectReadyRank(
  steps: readonly PlanStep[],
  completedIds: ReadonlySet<string> | readonly string[],
  maxParallelSteps: number,
): PlanStep[] {
  if (!Number.isInteger(maxParallelSteps) || maxParallelSteps < 1) {
    throw new RangeError("maxParallelSteps must be an integer >= 1");
  }

  return listReadySteps(steps, completedIds).slice(0, maxParallelSteps);
}

export function selectNextRankWave(
  steps: readonly PlanStep[],
  completedIds: ReadonlySet<string> | readonly string[],
  maxParallelSteps: number,
): PlanStep[] {
  return selectReadyRank(steps, completedIds, maxParallelSteps);
}
