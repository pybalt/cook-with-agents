import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildBurnerReviewPromptForOutcome, parseBurnerVerdict, reviewBurner, reviewBurners, } from "../probe/burner-review.js";
import { initProbe } from "../probe/probe-state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`burner-review selfcheck failed: ${message}`);
    }
}
function makeConfig(rootCwd, kitchenDir) {
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd: rootCwd,
        kitchenDir,
        testCommand: "npm run typecheck",
        testCommands: ["npm run typecheck", "npm test"],
        platingCourses: [{ kind: "command", command: "npm run typecheck" }],
        maxIterations: 1,
        maxFixAttemptsPerSlice: 1,
        maxParallelSteps: 4,
        maxTransportRetries: 3,
        persistExecutorSession: false,
        sessionTtlDays: 15,
        maxSessions: 10,
        apiKey: "test",
    };
}
function makeBurnerOutcome(overrides) {
    return {
        angleId: "rank-id-fix",
        proposedVerdict: "CONFIRMED",
        iterations: 2,
        baselineExitCode: 1,
        experimentExitCode: 0,
        regressionResults: { "npm test": 0 },
        patchPath: ".kitchen/probes/test/patches/rank-id-fix.diff",
        discarded: false,
        ...overrides,
    };
}
function makeProbeWithBurner(config) {
    const probe = initProbe(config, "burner review selfcheck");
    probe.sourceCheckoutPath = config.cwd;
    probe.angles = [
        {
            id: "rank-id-fix",
            source: "burner",
            brief: "brief",
            hypothesis: "currentRankId unset for parallel waves",
            test: "npm run typecheck",
            maxIterations: 5,
        },
    ];
    return probe;
}
function runParseBurnerVerdictSelfcheck() {
    assert(parseBurnerVerdict("noise\nBURNER: CONFIRMED\n") === "CONFIRMED", "should parse BURNER CONFIRMED");
    assert(parseBurnerVerdict("BURNER: rejected\nlater\nBURNER: REJECTED") === "REJECTED", "last BURNER line wins");
    assert(parseBurnerVerdict("no verdict") === null, "missing verdict is null");
}
function runImportBoundarySelfcheck() {
    const source = readFileSync(resolve(process.cwd(), "src/probe/burner-review.ts"), "utf8");
    assert(!source.includes("../loop/"), "burner-review must not import from src/loop/");
}
function runPromptExcludesDiffContentSelfcheck() {
    const root = mkdtempSync(join(tmpdir(), "cook-burner-review-prompt-"));
    const kitchenDir = ".kitchen-burner-review-prompt";
    const config = makeConfig(root, kitchenDir);
    const probe = makeProbeWithBurner(config);
    const secretDiff = "+++SECRET_DIFF_LINE_DO_NOT_LEAK+++";
    const secretReport = "function leakedSecret() { return true; }";
    const probeDirectory = resolve(root, kitchenDir, "probes", probe.probeId);
    mkdirSync(join(probeDirectory, "findings"), { recursive: true });
    mkdirSync(join(probeDirectory, "patches"), { recursive: true });
    writeFileSync(join(probeDirectory, "findings", "rank-id-fix.md"), secretReport);
    writeFileSync(join(probeDirectory, "patches", "rank-id-fix.diff"), secretDiff);
    const prompt = buildBurnerReviewPromptForOutcome(config, probe, makeBurnerOutcome({
        patchPath: `${kitchenDir}/probes/${probe.probeId}/patches/rank-id-fix.diff`,
    }));
    assert(!prompt.includes(secretDiff), "review prompt must not contain diff content");
    assert(!prompt.includes(secretReport), "review prompt must not contain report content");
    assert(prompt.includes(`${kitchenDir}/probes/${probe.probeId}/findings/rank-id-fix.md`), "review prompt must include finding path");
    assert(prompt.includes(`${kitchenDir}/probes/${probe.probeId}/patches/rank-id-fix.diff`), "review prompt must include patch path");
    rmSync(root, { recursive: true, force: true });
}
async function runChefOverridesProposalSelfcheck() {
    const root = mkdtempSync(join(tmpdir(), "cook-burner-review-override-"));
    const config = makeConfig(root, ".kitchen-burner-review-override");
    const probe = makeProbeWithBurner(config);
    const outcome = makeBurnerOutcome({ proposedVerdict: "CONFIRMED", discarded: false });
    probe.burnerOutcomes = [outcome];
    await reviewBurner(config, probe, outcome, {
        async runChef() {
            return "assessment: focal discriminates\nrationale: patch weakened tests\nBURNER: REJECTED";
        },
        logProbe() { },
    });
    assert(outcome.reviewedVerdict === "REJECTED", "chef verdict must override proposal");
    assert(outcome.discarded === true, "REJECTED reviewed verdict must set discarded");
    rmSync(root, { recursive: true, force: true });
}
async function runMissingVerdictRetrySelfcheck() {
    const root = mkdtempSync(join(tmpdir(), "cook-burner-review-retry-"));
    const config = makeConfig(root, ".kitchen-burner-review-retry");
    const probe = makeProbeWithBurner(config);
    const outcome = makeBurnerOutcome();
    probe.burnerOutcomes = [outcome];
    let chefCalls = 0;
    const logs = [];
    await reviewBurner(config, probe, outcome, {
        async runChef() {
            chefCalls += 1;
            return "no verdict here";
        },
        logProbe(_config, _probe, message) {
            logs.push(message);
        },
    });
    assert(chefCalls === 2, "missing verdict must retry chef once");
    assert(outcome.reviewedVerdict === "INCONCLUSIVE", "still missing verdict records INCONCLUSIVE");
    assert(logs.some((line) => line.includes("chef verdict missing")), "missing verdict must be logged");
    assert(logs.some((line) => line.includes("chef says INCONCLUSIVE")), "final INCONCLUSIVE must be logged");
    rmSync(root, { recursive: true, force: true });
}
async function runSkipWhenNoBurnersSelfcheck() {
    const root = mkdtempSync(join(tmpdir(), "cook-burner-review-skip-"));
    const config = makeConfig(root, ".kitchen-burner-review-skip");
    const probe = makeProbeWithBurner(config);
    probe.burnerOutcomes = [];
    let chefCalls = 0;
    await reviewBurners(config, probe, {
        async runChef() {
            chefCalls += 1;
            return "BURNER: CONFIRMED";
        },
        logProbe() { },
    });
    assert(chefCalls === 0, "reviewing must be skipped when no burners ran");
    rmSync(root, { recursive: true, force: true });
}
async function runResumeSkipsReviewedSelfcheck() {
    const root = mkdtempSync(join(tmpdir(), "cook-burner-review-resume-"));
    const config = makeConfig(root, ".kitchen-burner-review-resume");
    const probe = makeProbeWithBurner(config);
    const reviewed = makeBurnerOutcome({
        angleId: "already-reviewed",
        reviewedVerdict: "CONFIRMED",
    });
    const pending = makeBurnerOutcome({ angleId: "rank-id-fix" });
    probe.burnerOutcomes = [reviewed, pending];
    probe.angles = [
        ...(probe.angles ?? []),
        {
            id: "already-reviewed",
            source: "burner",
            brief: "brief",
            hypothesis: "already done",
            test: "npm run typecheck",
            maxIterations: 3,
        },
    ];
    let chefCalls = 0;
    await reviewBurners(config, probe, {
        async runChef() {
            chefCalls += 1;
            return "BURNER: REJECTED";
        },
        logProbe() { },
    });
    assert(chefCalls === 1, "resume must review only burners without a final verdict");
    assert(reviewed.reviewedVerdict === "CONFIRMED", "already reviewed outcome must be unchanged");
    assert(pending.reviewedVerdict === "REJECTED", "pending outcome must be reviewed");
    rmSync(root, { recursive: true, force: true });
}
async function runBurnerReviewSelfcheck() {
    runParseBurnerVerdictSelfcheck();
    runImportBoundarySelfcheck();
    runPromptExcludesDiffContentSelfcheck();
    await runChefOverridesProposalSelfcheck();
    await runMissingVerdictRetrySelfcheck();
    await runSkipWhenNoBurnersSelfcheck();
    await runResumeSkipsReviewedSelfcheck();
}
void runBurnerReviewSelfcheck();
//# sourceMappingURL=burner-review.selfcheck.js.map