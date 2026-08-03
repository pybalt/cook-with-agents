import { buildForagerCodebasePrompt, buildForagerWebPrompt, } from "../prompts/prompts.js";
import { probeHarnessRelativePath } from "./probe-state.js";
import { parseForageVerdict, } from "./probe-ports.js";
function maxParallelForagers(config) {
    return config.maxParallelForagers ?? 4;
}
function findingRelativePath(config, probeId, angleId) {
    return probeHarnessRelativePath(config, probeId, `findings/${angleId}.md`);
}
async function runBoundedParallel(items, limit, worker) {
    if (items.length === 0) {
        return [];
    }
    const results = new Array(items.length);
    let nextIndex = 0;
    async function runWorker() {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= items.length) {
                return;
            }
            results[index] = await worker(items[index]);
        }
    }
    const workerCount = Math.min(limit, items.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return results;
}
async function runCodebaseOrWebAngle(config, probe, spec, ports) {
    const findingPath = findingRelativePath(config, probe.probeId, spec.id);
    const cwd = probe.sourceCheckoutPath;
    if (spec.source !== "codebase" && spec.source !== "web") {
        throw new Error(`expected codebase or web angle, got ${spec.source}`);
    }
    let prompt;
    if (spec.source === "codebase") {
        ports.logProbe(config, probe, `forager ${spec.id} [codebase] heading out`);
        prompt = buildForagerCodebasePrompt({
            cwd,
            angleId: spec.id,
            angleBrief: spec.brief,
            angleRefs: (spec.refs ?? []).join(", "),
            findingPath,
        });
    }
    else {
        ports.logProbe(config, probe, `forager ${spec.id} [web] heading out`);
        prompt = buildForagerWebPrompt({
            cwd,
            angleId: spec.id,
            angleBrief: spec.brief,
            angleQueries: (spec.queries ?? []).join(", "),
            findingPath,
        });
    }
    let runResult;
    try {
        runResult = await ports.runForager({ spec, prompt, cwd, findingPath });
    }
    catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
        return { angleId: spec.id, status: "blocked", reason };
    }
    const output = runResult.output.trim();
    if (!output) {
        const reason = "no agent output";
        ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
        return { angleId: spec.id, status: "blocked", reason };
    }
    const verdict = parseForageVerdict(output);
    if (verdict === null) {
        const reason = "missing FORAGE verdict";
        ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
        return { angleId: spec.id, status: "blocked", reason };
    }
    if (verdict === "BLOCKED") {
        return { angleId: spec.id, status: "blocked", reason: "FORAGE: BLOCKED" };
    }
    const reportBody = runResult.reportBody.trim();
    if (!reportBody) {
        const reason = "empty angle report";
        ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
        return { angleId: spec.id, status: "blocked", reason };
    }
    ports.writeAngleReport(config, probe, spec.id, reportBody);
    return { angleId: spec.id, status: "completed" };
}
async function runBurnerAngle(config, probe, spec, ports) {
    try {
        const result = await ports.runBurner({ config, probe, spec });
        const reportBody = result.reportBody.trim();
        if (!reportBody) {
            const reason = "empty burner report";
            ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
            return { angleId: spec.id, status: "blocked", reason };
        }
        ports.writeAngleReport(config, probe, spec.id, reportBody);
        return { angleId: spec.id, status: "completed" };
    }
    catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        ports.logProbe(config, probe, `forager ${spec.id} came back empty — ${reason}`);
        return { angleId: spec.id, status: "blocked", reason };
    }
}
async function runAngle(config, probe, spec, ports) {
    if (spec.source === "burner") {
        return runBurnerAngle(config, probe, spec, ports);
    }
    return runCodebaseOrWebAngle(config, probe, spec, ports);
}
export async function runForagerPool(config, probe, specs, ports) {
    const outcomes = await runBoundedParallel(specs, maxParallelForagers(config), (spec) => runAngle(config, probe, spec, ports));
    const completedAngleIds = [];
    const blockedAngleIds = [];
    for (const outcome of outcomes) {
        if (outcome.status === "completed") {
            completedAngleIds.push(outcome.angleId);
            continue;
        }
        blockedAngleIds.push(outcome.angleId);
    }
    probe.completedAngleIds = [
        ...(probe.completedAngleIds ?? []),
        ...completedAngleIds,
    ];
    probe.blockedAngleIds = [
        ...(probe.blockedAngleIds ?? []),
        ...blockedAngleIds,
    ];
    return { completedAngleIds, blockedAngleIds };
}
//# sourceMappingURL=forager-pool.js.map