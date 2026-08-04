import {
  DagCycleError,
  DagDuplicateStepIdError,
  DagInvalidPlanError,
  DagUnknownDependencyError,
  type PlanStep,
} from "./types.js";

const CHECKLIST_LINE =
  /^-\s*\[(x| )\]\s*Step\s+(\d+)\s*:\s*(.+)$/i;

const CURRENT_STEP_HEADING = /^##\s+Current Step\s*$/im;

export const STEP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

function checklistBody(planMarkdown: string): string {
  const splitAt = planMarkdown.search(CURRENT_STEP_HEADING);
  return splitAt >= 0 ? planMarkdown.slice(0, splitAt) : planMarkdown;
}

function syntheticStepId(index: number): string {
  return `step-${index}`;
}

function parseDependsOnList(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parseChecklistTail(tail: string): {
  title: string;
  explicitId?: string;
  dependsOn: string[];
} {
  let working = tail.trim();
  const dependsOn: string[] = [];
  let explicitId: string | undefined;

  for (;;) {
    const depMatch = working.match(/\s+depends_on:\s*\[([^\]]*)\]\s*$/i);
    if (depMatch) {
      dependsOn.push(...parseDependsOnList(depMatch[1] ?? ""));
      working = working.slice(0, depMatch.index).trimEnd();
      continue;
    }
    const idMatch = working.match(/\s*\(id:\s*([^\s)]+)\)\s*$/i);
    if (idMatch) {
      explicitId = idMatch[1]!.trim();
      working = working.slice(0, idMatch.index).trimEnd();
      continue;
    }
    break;
  }

  return { title: working, explicitId, dependsOn };
}

function applyLegacyLinearDependencies(steps: PlanStep[]): PlanStep[] {
  return steps.map((step, position) => {
    if (step.dependsOn.length > 0 || position === 0) {
      return step;
    }
    return {
      ...step,
      dependsOn: [steps[position - 1]!.id],
    };
  });
}

function assertValidExplicitStepIds(explicitIds: readonly string[]): void {
  const invalid = explicitIds.filter((id) => !STEP_ID_PATTERN.test(id));
  if (invalid.length > 0) {
    throw new DagInvalidPlanError(
      `Invalid plan step id(s): ${invalid.join(", ")} — step ids must match ${STEP_ID_PATTERN.source}`,
    );
  }
}

function assertUniqueIds(steps: PlanStep[]): void {
  const seen = new Set<string>();
  for (const step of steps) {
    if (seen.has(step.id)) {
      throw new DagDuplicateStepIdError(step.id);
    }
    seen.add(step.id);
  }
}

function assertUniqueIndices(steps: PlanStep[]): void {
  const seen = new Set<number>();
  for (const step of steps) {
    if (seen.has(step.index)) {
      throw new DagInvalidPlanError(`Duplicate plan step index: ${step.index}`);
    }
    seen.add(step.index);
  }
}

function assertKnownDependencies(steps: PlanStep[]): void {
  const ids = new Set(steps.map((step) => step.id));
  for (const step of steps) {
    for (const dependencyId of step.dependsOn) {
      if (!ids.has(dependencyId)) {
        throw new DagUnknownDependencyError(step.id, dependencyId);
      }
    }
  }
}

function assertAcyclic(steps: PlanStep[]): void {
  const ids = new Set(steps.map((step) => step.id));
  const adjacency = new Map<string, string[]>();
  for (const id of ids) {
    adjacency.set(id, []);
  }
  for (const step of steps) {
    for (const dependencyId of step.dependsOn) {
      adjacency.get(dependencyId)!.push(step.id);
    }
  }

  const state = new Map<string, "unvisited" | "visiting" | "visited">();
  for (const id of ids) {
    state.set(id, "unvisited");
  }

  const stack: string[] = [];

  const visit = (id: string): void => {
    const current = state.get(id);
    if (current === "visiting") {
      const cycleStart = stack.indexOf(id);
      const cycle =
        cycleStart >= 0 ? [...stack.slice(cycleStart), id] : [...stack, id];
      throw new DagCycleError(cycle);
    }
    if (current === "visited") {
      return;
    }
    state.set(id, "visiting");
    stack.push(id);
    for (const next of adjacency.get(id) ?? []) {
      visit(next);
    }
    stack.pop();
    state.set(id, "visited");
  };

  for (const id of ids) {
    if (state.get(id) === "unvisited") {
      visit(id);
    }
  }
}

export function parsePlanDag(planMarkdown: string): PlanStep[] {
  const body = checklistBody(planMarkdown);
  const parsed: PlanStep[] = [];
  const explicitIds: string[] = [];
  let hasExplicitId = false;

  for (const line of body.split(/\r?\n/)) {
    const match = line.match(CHECKLIST_LINE);
    if (!match) {
      continue;
    }

    const done = match[1]!.toLowerCase() === "x";
    const index = Number(match[2]);
    if (!Number.isInteger(index) || index < 0) {
      throw new DagInvalidPlanError(`Invalid step index in checklist line: ${line}`);
    }

    const tail = parseChecklistTail(match[3]!);
    if (tail.explicitId) {
      hasExplicitId = true;
      explicitIds.push(tail.explicitId);
    }

    const id = tail.explicitId ?? syntheticStepId(index);
    parsed.push({
      id,
      index,
      title: tail.title,
      dependsOn: tail.dependsOn,
      done,
    });
  }

  if (parsed.length === 0) {
    throw new DagInvalidPlanError("Plan has no checklist steps");
  }

  assertValidExplicitStepIds(explicitIds);

  parsed.sort((a, b) => a.index - b.index);

  const steps = hasExplicitId ? parsed : applyLegacyLinearDependencies(parsed);
  assertUniqueIds(steps);
  assertUniqueIndices(steps);
  assertKnownDependencies(steps);
  assertAcyclic(steps);
  return steps;
}
