import { DagCycleError, DagDuplicateStepIdError, DagInvalidPlanError, DagUnknownDependencyError, } from "./types.js";
const CHECKLIST_LINE = /^-\s*\[(x| )\]\s*Step\s+(\d+)\s*:\s*(.+)$/i;
const CURRENT_STEP_HEADING = /^## Current Step\s*$/im;
function checklistBody(planMarkdown) {
    const splitAt = planMarkdown.search(CURRENT_STEP_HEADING);
    return splitAt >= 0 ? planMarkdown.slice(0, splitAt) : planMarkdown;
}
function syntheticStepId(index) {
    return `step-${index}`;
}
function parseDependsOnList(raw) {
    return raw
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
}
function parseChecklistTail(tail) {
    let working = tail.trim();
    const dependsOn = [];
    const depMatch = working.match(/\s+depends_on:\s*\[([^\]]*)\]\s*$/i);
    if (depMatch) {
        dependsOn.push(...parseDependsOnList(depMatch[1] ?? ""));
        working = working.slice(0, depMatch.index).trimEnd();
    }
    const idMatch = working.match(/\s*\(id:\s*([^\s)]+)\)\s*$/i);
    let explicitId;
    if (idMatch) {
        explicitId = idMatch[1].trim();
        working = working.slice(0, idMatch.index).trimEnd();
    }
    return { title: working, explicitId, dependsOn };
}
function applyLegacyLinearDependencies(steps) {
    return steps.map((step, position) => {
        if (step.dependsOn.length > 0 || position === 0) {
            return step;
        }
        return {
            ...step,
            dependsOn: [steps[position - 1].id],
        };
    });
}
function assertUniqueIds(steps) {
    const seen = new Set();
    for (const step of steps) {
        if (seen.has(step.id)) {
            throw new DagDuplicateStepIdError(step.id);
        }
        seen.add(step.id);
    }
}
function assertKnownDependencies(steps) {
    const ids = new Set(steps.map((step) => step.id));
    for (const step of steps) {
        for (const dependencyId of step.dependsOn) {
            if (!ids.has(dependencyId)) {
                throw new DagUnknownDependencyError(step.id, dependencyId);
            }
        }
    }
}
function assertAcyclic(steps) {
    const ids = new Set(steps.map((step) => step.id));
    const adjacency = new Map();
    for (const id of ids) {
        adjacency.set(id, []);
    }
    for (const step of steps) {
        for (const dependencyId of step.dependsOn) {
            adjacency.get(dependencyId).push(step.id);
        }
    }
    const state = new Map();
    for (const id of ids) {
        state.set(id, "unvisited");
    }
    const stack = [];
    const visit = (id) => {
        const current = state.get(id);
        if (current === "visiting") {
            const cycleStart = stack.indexOf(id);
            const cycle = cycleStart >= 0 ? [...stack.slice(cycleStart), id] : [...stack, id];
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
export function parsePlanDag(planMarkdown) {
    const body = checklistBody(planMarkdown);
    const parsed = [];
    let hasExplicitId = false;
    for (const line of body.split(/\r?\n/)) {
        const match = line.match(CHECKLIST_LINE);
        if (!match) {
            continue;
        }
        const done = match[1].toLowerCase() === "x";
        const index = Number(match[2]);
        if (!Number.isInteger(index) || index < 0) {
            throw new DagInvalidPlanError(`Invalid step index in checklist line: ${line}`);
        }
        const tail = parseChecklistTail(match[3]);
        if (tail.explicitId) {
            hasExplicitId = true;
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
    parsed.sort((a, b) => a.index - b.index);
    const steps = hasExplicitId ? parsed : applyLegacyLinearDependencies(parsed);
    assertUniqueIds(steps);
    assertKnownDependencies(steps);
    assertAcyclic(steps);
    return steps;
}
//# sourceMappingURL=parse-plan-dag.js.map