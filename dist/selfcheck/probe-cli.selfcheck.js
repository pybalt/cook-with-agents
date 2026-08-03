import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildProbeStatusSummary, formatDishesList, formatProbeStatusSummary, formatProbesList, formatStatusSummary, investigateWebSearchError, printProbeStatus, resolveStatusKind, toProbeListRows, } from "../cli/probes-cli.js";
import { buildStatusSummary, toDishListRows, } from "../cli/sessions-cli.js";
import { listSessionSummaries, loadSession, pathFor, sessionDir, writeCurrentSessionId, } from "../kitchen/state.js";
import { initProbe, listProbeSummaries, saveProbe, } from "../probe/probe-state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`probe-cli selfcheck failed: ${message}`);
    }
}
const DISH_A = "20260101T000000Z-aaaa";
const DISH_B = "20260101T000001Z-bbbb";
function makeConfig(cwd, kitchenDir = ".kitchen-probe-cli-selfcheck") {
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd,
        kitchenDir,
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
function touchDish(config, dishId, state, mtimeMs) {
    const dir = sessionDir(config, dishId);
    mkdirSync(dir, { recursive: true });
    const sessionPath = pathFor(config, dishId, "session.json");
    writeFileSync(sessionPath, JSON.stringify(state));
    const mtime = new Date(mtimeMs);
    utimesSync(dir, mtime, mtime);
    utimesSync(sessionPath, mtime, mtime);
}
function runProbeCliSelfcheck() {
    assert(formatProbesList([]) === "(no probes)", "empty probes list should use probe wording");
    const webSearchError = investigateWebSearchError("fake", { webSearch: false });
    assert(webSearchError ===
        'provider "fake" has no web search; cook investigate requires it', "investigate should refuse providers without web search");
    assert(investigateWebSearchError("cursor", { webSearch: true }) === null, "investigate should accept providers with web search");
    const cwd = mkdtempSync(join(tmpdir(), "cook-probe-cli-selfcheck-"));
    const config = makeConfig(cwd);
    const baseMtime = Date.now() - 120_000;
    try {
        touchDish(config, DISH_A, {
            sessionId: DISH_A,
            phase: "test",
            lastVerdict: "FAIL",
            sliceIndex: 1,
            iteration: 2,
            updatedAt: new Date(baseMtime).toISOString(),
        }, baseMtime);
        touchDish(config, DISH_B, {
            sessionId: DISH_B,
            phase: "done",
            lastVerdict: "DONE",
            sliceIndex: 3,
            iteration: 4,
            updatedAt: new Date(baseMtime + 1000).toISOString(),
        }, baseMtime + 1000);
        writeCurrentSessionId(config, DISH_B);
        const dishSummaries = listSessionSummaries(config);
        const dishFormatted = formatDishesList(toDishListRows(dishSummaries));
        assert(dishFormatted.includes(DISH_A), "dishes list should include first dish");
        assert(dishFormatted.includes("* "), "CURRENT dish should be marked with *");
        assert(dishFormatted.includes("phase=test"), "dishes list should include phase");
        assert(dishFormatted.includes("lastVerdict=FAIL"), "dishes list should include lastVerdict");
        assert(!dishFormatted.includes("no sessions"), "dishes list must not use sessions empty copy");
        const dishStatus = {
            dishId: DISH_B,
            phase: "done",
            sliceIndex: 3,
            lastVerdict: "DONE",
            iteration: 4,
            specPath: `${config.kitchenDir}/dishes/${DISH_B}/SPEC.md`,
            planPath: `${config.kitchenDir}/dishes/${DISH_B}/PLAN.md`,
            reviewPath: `${config.kitchenDir}/dishes/${DISH_B}/REVIEW.md`,
            sessionPath: `${config.kitchenDir}/dishes/${DISH_B}/session.json`,
        };
        const dishStatusText = formatStatusSummary(dishStatus);
        assert(dishStatusText.includes("dish=20260101T000001Z-bbbb"), "status should include dish id");
        assert(dishStatusText.includes("phase=done"), "status should include phase");
        assert(dishStatusText.includes("sessionJson="), "status should include session path");
        assert(!dishStatusText.includes("probe="), "dish status should not include probe=");
        const probe = initProbe(config, "trace auth redirect loop");
        probe.angles = [
            { id: "code", source: "codebase", brief: "trace handler" },
            { id: "web", source: "web", brief: "oauth docs" },
        ];
        probe.completedAngleIds = ["code"];
        probe.blockedAngleIds = [];
        probe.findingsPath = `${config.kitchenDir}/probes/${probe.probeId}/FINDINGS.md`;
        probe.updatedAt = new Date(baseMtime + 60_000).toISOString();
        saveProbe(config, probe);
        const probeSummaries = listProbeSummaries(config);
        assert(probeSummaries.length === 1, "expected one probe summary");
        const probeFormatted = formatProbesList(toProbeListRows(probeSummaries));
        assert(probeFormatted.includes(probe.probeId), "probes list should include probe id");
        assert(probeFormatted.includes("* "), "CURRENT probe should be marked with *");
        assert(probeFormatted.includes("phase=plan-angles"), "probes list should include phase");
        assert(probeFormatted.includes("brief=trace auth redirect loop"), "probes list should include brief");
        assert(!probeFormatted.includes("no dishes"), "probes list must not use dishes empty copy");
        const probeStatus = buildProbeStatusSummary(config, probe);
        const probeStatusText = formatProbeStatusSummary(probeStatus);
        assert(probeStatusText.includes(`probe=${probe.probeId}`), "probe status should include probe id");
        assert(probeStatusText.includes("phase=plan-angles"), "probe status should include phase");
        assert(probeStatusText.includes("anglesPlanned=2"), "probe status should include planned angle count");
        assert(probeStatusText.includes("anglesCompleted=1"), "probe status should include completed angle count");
        assert(probeStatusText.includes("anglesBlocked=0"), "probe status should include blocked angle count");
        assert(probeStatusText.includes("findings="), "probe status should include findings path");
        assert(probeStatusText.includes("sessionJson="), "probe status should include session path");
        assert(probeStatusText.includes("/probes/"), "probe status paths should use probes layout");
        assert(!probeStatusText.includes("dish="), "probe status should not include dish=");
        assert(resolveStatusKind(config) === "probe", "status should resolve to probe when probe updatedAt is newer than dish");
        const newerDish = loadSession(config);
        newerDish.updatedAt = new Date(baseMtime + 180_000).toISOString();
        writeFileSync(pathFor(config, DISH_B, "session.json"), JSON.stringify(newerDish));
        assert(resolveStatusKind(config) === "dish", "status should resolve to dish when dish updatedAt is newer than probe");
        const forcedProbeConfig = {
            ...config,
            command: "status",
            resume: false,
            force: false,
            dryRun: false,
            spec: "",
            statusKind: "probe",
        };
        assert(printProbeStatus(forcedProbeConfig) === 0, "status --probe should succeed when CURRENT_PROBE exists");
        const missingProbeConfig = makeConfig(mkdtempSync(join(tmpdir(), "cook-probe-cli-missing-")), ".kitchen-probe-cli-missing");
        const missingProbeDir = resolve(missingProbeConfig.cwd, missingProbeConfig.kitchenDir);
        try {
            mkdirSync(missingProbeDir, { recursive: true });
            const missingProbeStatusConfig = {
                ...missingProbeConfig,
                command: "status",
                resume: false,
                force: false,
                dryRun: false,
                spec: "",
                statusKind: "probe",
            };
            assert(printProbeStatus(missingProbeStatusConfig) === 1, "status --probe should exit 1 when CURRENT_PROBE is missing");
        }
        finally {
            if (existsSync(missingProbeDir)) {
                rmSync(missingProbeDir, { recursive: true, force: true });
            }
            rmSync(missingProbeConfig.cwd, { recursive: true, force: true });
        }
        const loadedDish = loadSession(config);
        assert(loadedDish?.sessionId === DISH_B, "loadSession should still read CURRENT dish");
        const builtDishStatus = buildStatusSummary(config, loadedDish);
        assert(builtDishStatus.specPath.includes("/dishes/"), "buildStatusSummary should still use dishes paths");
    }
    finally {
        const harnessPath = resolve(cwd, config.kitchenDir);
        if (existsSync(harnessPath)) {
            rmSync(harnessPath, { recursive: true, force: true });
        }
        rmSync(cwd, { recursive: true, force: true });
    }
}
runProbeCliSelfcheck();
//# sourceMappingURL=probe-cli.selfcheck.js.map