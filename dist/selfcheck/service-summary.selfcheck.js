import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { buildServiceSummaryContent, buildServiceSummaryInput, ensureServiceSummaryForTerminalDish, finalizeDishTerminalState, readServiceSummary, serviceSummaryHarnessPath, writeServiceSummary, } from "../kitchen/service-summary.js";
import { pathFor, saveSession } from "../kitchen/state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`service-summary selfcheck failed: ${message}`);
    }
}
function runForbiddenImportBoundary() {
    const roots = [
        resolve(process.cwd(), "src/kitchen/service-summary.ts"),
        resolve(process.cwd(), "src/kitchen/integrate.ts"),
        resolve(process.cwd(), "src/cli/wait-cli.ts"),
        resolve(process.cwd(), "src/cli/integrate-cli.ts"),
    ];
    const forbiddenPatterns = [
        /\bfrom\s+["'][^"']*\/providers\//,
        /\bfrom\s+["']@cursor\/sdk["']/,
    ];
    for (const filePath of roots) {
        const relPath = relative(resolve(process.cwd(), "src"), filePath).split(sep).join("/");
        const content = readFileSync(filePath, "utf8");
        for (const pattern of forbiddenPatterns) {
            assert(!pattern.test(content), `${relPath} must not match forbidden import ${pattern}`);
        }
    }
}
function makeConfig(cwd) {
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd,
        kitchenDir: ".kitchen-summary-selfcheck",
        testCommand: "true",
        testCommands: ["true"],
        platingCourses: [{ kind: "command", command: "true" }],
        maxIterations: 1,
        maxFixAttemptsPerSlice: 1,
        maxParallelSteps: 4,
        maxTransportRetries: 3,
        persistExecutorSession: true,
        sessionTtlDays: 15,
        maxSessions: 10,
        apiKey: "test",
    };
}
function runServiceSummarySelfcheck() {
    runForbiddenImportBoundary();
    const content = buildServiceSummaryContent({
        dishId: "20260101T000000Z-aaaa",
        phase: "done",
        parentWorktreePath: ".kitchen/dishes/20260101T000000Z-aaaa/trees/parent",
        parentBranch: "dish/20260101T000000Z-aaaa/parent",
        whatChangedLines: [
            "### Completed plan steps",
            "- Step 11: Plate the summary (id: handoff)",
            "",
            "### Parent branch diff (vs source checkout HEAD)",
            "- A\tfeature.txt",
        ],
        lastVerdict: "DONE",
        lastTestExitCode: 0,
        recoveryNotes: "transport retry on implement",
        integrateCommand: "cook integrate 20260101T000000Z-aaaa",
    });
    assert(content.includes("20260101T000000Z-aaaa"), "summary should include dish id");
    assert(content.includes("trees/parent"), "summary should include parent path");
    assert(content.includes("dish/20260101T000000Z-aaaa/parent"), "summary should include parent branch");
    assert(content.includes("## What changed"), "summary should include what changed section");
    assert(content.includes("Step 11: Plate the summary"), "summary should include completed plan steps");
    assert(content.includes("feature.txt"), "summary should include parent diff paths");
    assert(content.includes("Phase: done"), "summary should include phase");
    assert(content.includes("Last verdict: DONE"), "summary should include last verdict");
    assert(content.includes("plating passed"), "summary should include plating outcome");
    assert(content.includes("transport retry on implement"), "summary should include recovery notes");
    assert(content.includes("cook integrate 20260101T000000Z-aaaa"), "summary should include integrate command");
    const cwd = mkdtempSync(join(tmpdir(), "service-summary-selfcheck-"));
    const config = makeConfig(cwd);
    const dishId = "20260101T000000Z-bbbb";
    const session = {
        sessionId: dishId,
        spec: "spec",
        phase: "done",
        iteration: 1,
        sliceIndex: 2,
        fixAttempts: 0,
        parentWorktreePath: `${config.kitchenDir}/dishes/${dishId}/trees/parent`,
        lastVerdict: "DONE",
        lastTestExitCode: 0,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
    };
    try {
        mkdirSync(pathFor(config, dishId, "session.json").replace(/session\.json$/, ""), {
            recursive: true,
        });
        writeFileSync(pathFor(config, dishId, "session.json"), "{}");
        writeFileSync(pathFor(config, dishId, "PLAN.md"), [
            "# Plan",
            "- [x] Step 1: Season the types (id: types)",
            "- [ ] Step 2: Dice the DAG (id: dag) depends_on: [types]",
        ].join("\n"));
        const fromPlan = buildServiceSummaryContent(buildServiceSummaryInput(config, session));
        assert(fromPlan.includes("Step 1: Season the types"), "what changed should list completed plan steps from PLAN.md");
        const firstPath = writeServiceSummary(config, session);
        const firstContent = readFileSync(firstPath, "utf8");
        const secondPath = writeServiceSummary(config, session);
        const secondContent = readFileSync(secondPath, "utf8");
        assert(firstPath === secondPath, "writeServiceSummary should return stable path");
        assert(firstContent === secondContent, "writeServiceSummary should be idempotent");
        session.phase = "failed";
        finalizeDishTerminalState(config, session);
        assert(session.serviceSummaryPath === serviceSummaryHarnessPath(config, dishId), "finalize should set serviceSummaryPath");
        const persisted = JSON.parse(readFileSync(pathFor(config, dishId, "session.json"), "utf8"));
        assert(persisted.serviceSummaryPath === session.serviceSummaryPath, "serviceSummaryPath should persist");
        const readBack = readServiceSummary(config, dishId);
        assert(readBack !== null && readBack.includes("Phase: failed"), "failed summary should be readable");
        assert(readBack !== null && readBack.includes("## What changed"), "written summary should include what changed section");
        rmSync(firstPath, { force: true });
        delete session.serviceSummaryPath;
        session.phase = "done";
        saveSession(config, session);
        const backfilled = ensureServiceSummaryForTerminalDish(config, session);
        assert(backfilled !== null && backfilled.includes("Phase: done"), "ensure should backfill missing terminal summary");
        assert(existsSync(firstPath), "ensure should write SUMMARY.md on disk");
        const backfilledSession = JSON.parse(readFileSync(pathFor(config, dishId, "session.json"), "utf8"));
        assert(backfilledSession.serviceSummaryPath === serviceSummaryHarnessPath(config, dishId), "ensure should persist serviceSummaryPath when backfilling");
    }
    finally {
        const harnessPath = resolve(cwd, config.kitchenDir);
        if (existsSync(harnessPath)) {
            rmSync(harnessPath, { recursive: true, force: true });
        }
        rmSync(cwd, { recursive: true, force: true });
    }
}
runServiceSummarySelfcheck();
//# sourceMappingURL=service-summary.selfcheck.js.map