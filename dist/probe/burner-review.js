import { buildBurnerReviewPrompt } from "../prompts/prompts.js";
import { probeHarnessRelativePath } from "./probe-state.js";
export function parseBurnerVerdict(text) {
    const matches = [
        ...text.matchAll(/^\s*BURNER:\s*(CONFIRMED|REJECTED|INCONCLUSIVE)\b/gim),
    ];
    if (matches.length === 0) {
        return null;
    }
    return matches[matches.length - 1][1].toUpperCase();
}
function regressionTestCommands(config) {
    return config.testCommands.slice(1);
}
function formatRegressionSummary(regressionTests, results) {
    if (regressionTests.length === 0) {
        return "(none)";
    }
    if (Object.keys(results).length === 0) {
        return "(skipped)";
    }
    return regressionTests.map((test) => `${test}=${results[test] ?? "?"}`).join(", ");
}
function findBurnerSpec(probe, angleId) {
    const spec = (probe.angles ?? []).find((angle) => angle.id === angleId);
    if (!spec || spec.source !== "burner") {
        throw new Error(`burner angle not found: ${angleId}`);
    }
    return spec;
}
export function buildBurnerReviewPromptForOutcome(config, probe, outcome) {
    const spec = findBurnerSpec(probe, outcome.angleId);
    const findingPath = probeHarnessRelativePath(config, probe.probeId, `findings/${outcome.angleId}.md`);
    const patchPath = outcome.patchPath ??
        probeHarnessRelativePath(config, probe.probeId, `patches/${outcome.angleId}.diff`);
    return buildBurnerReviewPrompt({
        angleId: outcome.angleId,
        hypothesis: spec.hypothesis,
        findingPath,
        patchPath,
        proposedVerdict: outcome.proposedVerdict,
        iterations: outcome.iterations,
        focalTest: spec.test,
        baselineExitCode: outcome.baselineExitCode,
        experimentExitCode: outcome.experimentExitCode,
        regressionSummary: formatRegressionSummary(regressionTestCommands(config), outcome.regressionResults),
    });
}
function applyReviewedVerdict(outcome, verdict) {
    outcome.reviewedVerdict = verdict;
    outcome.discarded = verdict === "REJECTED";
}
async function requestChefVerdict(ports, prompt) {
    const firstOutput = await ports.runChef(prompt);
    const firstVerdict = parseBurnerVerdict(firstOutput);
    if (firstVerdict) {
        return firstVerdict;
    }
    const secondOutput = await ports.runChef(prompt);
    return parseBurnerVerdict(secondOutput);
}
export async function reviewBurner(config, probe, outcome, ports) {
    if (outcome.reviewedVerdict !== undefined) {
        return;
    }
    const prompt = buildBurnerReviewPromptForOutcome(config, probe, outcome);
    let verdict = await requestChefVerdict(ports, prompt);
    if (!verdict) {
        ports.logProbe(config, probe, `burner ${outcome.angleId} — chef verdict missing, recording INCONCLUSIVE`);
        verdict = "INCONCLUSIVE";
    }
    applyReviewedVerdict(outcome, verdict);
    ports.logProbe(config, probe, `burner ${outcome.angleId} — chef says ${verdict}`);
}
export async function reviewBurners(config, probe, ports) {
    const outcomes = probe.burnerOutcomes ?? [];
    if (outcomes.length === 0) {
        return;
    }
    for (const outcome of outcomes) {
        await reviewBurner(config, probe, outcome, ports);
    }
}
//# sourceMappingURL=burner-review.js.map