import { readFileSync } from "node:fs";
import { resolve } from "node:path";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`probe-types selfcheck failed: ${message}`);
    }
}
function readRepoFile(relativePath) {
    return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}
function assertContains(source, needle, label) {
    assert(source.includes(needle), `${label}: on-disk file must include ${JSON.stringify(needle)}`);
}
function assertCodebaseRejectsHypothesis() {
    const codebase = {
        id: "rank-state",
        brief: "inspect rank state",
        source: "codebase",
        refs: ["src/loop/rank-width1.ts"],
    };
    assert(codebase.source === "codebase", "codebase ForagerSpec should narrow on source");
}
function runProbeTypesSelfcheck() {
    const probeSource = readRepoFile("src/types/probe.ts");
    const typesSource = readRepoFile("src/types/types.ts");
    assertContains(probeSource, '"plan-angles"', "probe.ts ProbePhase plan-angles");
    assertContains(probeSource, '"forage"', "probe.ts ProbePhase forage");
    assertContains(probeSource, '"review-burners"', "probe.ts ProbePhase review-burners");
    assertContains(probeSource, '"synthesize"', "probe.ts ProbePhase synthesize");
    assertContains(probeSource, '"done"', "probe.ts ProbePhase done");
    assertContains(probeSource, '"failed"', "probe.ts ProbePhase failed");
    assertContains(probeSource, '"codebase"', "probe.ts ForagerSource codebase");
    assertContains(probeSource, '"web"', "probe.ts ForagerSource web");
    assertContains(probeSource, '"burner"', "probe.ts ForagerSource burner");
    assertContains(probeSource, "source: \"codebase\"", "probe.ts ForagerSpec codebase source");
    assertContains(probeSource, "refs?: string[]", "probe.ts ForagerSpec codebase refs");
    assertContains(probeSource, "source: \"web\"", "probe.ts ForagerSpec web source");
    assertContains(probeSource, "queries?: string[]", "probe.ts ForagerSpec web queries");
    assertContains(probeSource, "source: \"burner\"", "probe.ts ForagerSpec burner source");
    assertContains(probeSource, "hypothesis: string", "probe.ts ForagerSpec burner hypothesis");
    assertContains(probeSource, "test: string", "probe.ts ForagerSpec burner test");
    assertContains(probeSource, "maxIterations: number", "probe.ts ForagerSpec burner maxIterations");
    assertContains(probeSource, '"CONFIRMED"', "probe.ts BurnerVerdict CONFIRMED");
    assertContains(probeSource, '"REJECTED"', "probe.ts BurnerVerdict REJECTED");
    assertContains(probeSource, '"INCONCLUSIVE"', "probe.ts BurnerVerdict INCONCLUSIVE");
    assertContains(probeSource, "angleId: string", "probe.ts BurnerOutcome angleId");
    assertContains(probeSource, "proposedVerdict: BurnerVerdict", "probe.ts BurnerOutcome proposedVerdict");
    assertContains(probeSource, "reviewedVerdict?: BurnerVerdict", "probe.ts BurnerOutcome reviewedVerdict");
    assertContains(probeSource, "iterations: number", "probe.ts BurnerOutcome iterations");
    assertContains(probeSource, "baselineExitCode: number", "probe.ts BurnerOutcome baselineExitCode");
    assertContains(probeSource, "experimentExitCode: number", "probe.ts BurnerOutcome experimentExitCode");
    assertContains(probeSource, "regressionResults: Record<string, number>", "probe.ts BurnerOutcome regressionResults");
    assertContains(probeSource, "patchPath?: string", "probe.ts BurnerOutcome patchPath");
    assertContains(probeSource, "discarded: boolean", "probe.ts BurnerOutcome discarded");
    assertContains(probeSource, "probeId: string", "probe.ts ProbeSessionState probeId");
    assertContains(probeSource, "brief: string", "probe.ts ProbeSessionState brief");
    assertContains(probeSource, "phase: ProbePhase", "probe.ts ProbeSessionState phase");
    assertContains(probeSource, "angles?: ForagerSpec[]", "probe.ts ProbeSessionState angles");
    assertContains(probeSource, "completedAngleIds?: string[]", "probe.ts ProbeSessionState completedAngleIds");
    assertContains(probeSource, "blockedAngleIds?: string[]", "probe.ts ProbeSessionState blockedAngleIds");
    assertContains(probeSource, "burnerOutcomes?: BurnerOutcome[]", "probe.ts ProbeSessionState burnerOutcomes");
    assertContains(probeSource, "sandboxPaths?: Record<string, string>", "probe.ts ProbeSessionState sandboxPaths");
    assertContains(probeSource, "findingsPath?: string", "probe.ts ProbeSessionState findingsPath");
    assertContains(probeSource, "sourceCheckoutPath: string", "probe.ts ProbeSessionState sourceCheckoutPath");
    assertContains(probeSource, "startedAt: string", "probe.ts ProbeSessionState startedAt");
    assertContains(probeSource, "updatedAt: string", "probe.ts ProbeSessionState updatedAt");
    assertContains(probeSource, "usage?: SessionUsage", "probe.ts ProbeSessionState usage");
    assert(!probeSource.includes("types.js"), "probe.ts must not import dish types");
    assert(!typesSource.includes("probe.js"), "types.ts must not import probe types");
    assertContains(typesSource, '"investigate"', "types.ts GrillCommand investigate");
    assertContains(typesSource, '"probes"', "types.ts GrillCommand probes");
    assertContains(typesSource, "forager?: ModelConfig", "types.ts GrillConfig forager");
    assertContains(typesSource, "maxParallelForagers?: number", "types.ts GrillConfig maxParallelForagers");
    assertContains(typesSource, "maxBurners?: number", "types.ts GrillConfig maxBurners");
    assertContains(typesSource, "maxBurnerIterations?: number", "types.ts GrillConfig maxBurnerIterations");
    assertContains(typesSource, "probeId?: string", "types.ts GrillRunOptions probeId");
    assertContains(typesSource, "briefFile?: string", "types.ts GrillRunOptions briefFile");
    assertContains(typesSource, 'statusKind?: "dish" | "probe"', "types.ts GrillRunOptions statusKind");
    assertCodebaseRejectsHypothesis();
}
runProbeTypesSelfcheck();
//# sourceMappingURL=probe-types.selfcheck.js.map