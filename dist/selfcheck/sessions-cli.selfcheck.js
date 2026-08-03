import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildStatusSummary, formatDishesList, formatStatusSummary, toDishListRows, } from "../cli/sessions-cli.js";
import { listSessionSummaries, loadSession, pathFor, sessionDir, writeCurrentSessionId, } from "../kitchen/state.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`sessions-cli selfcheck failed: ${message}`);
    }
}
const DISH_A = "20260101T000000Z-aaaa";
const DISH_B = "20260101T000001Z-bbbb";
function makeConfig(cwd) {
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd,
        kitchenDir: ".kitchen-sessions-selfcheck",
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
function runSessionsCliSelfcheck() {
    const cwd = mkdtempSync(join(tmpdir(), "cook-dishes-cli-selfcheck-"));
    const config = makeConfig(cwd);
    const mtime = Date.now() - 60_000;
    try {
        assert(formatDishesList([]) === "(no dishes)", "empty dishes list should use dish wording");
        touchDish(config, DISH_A, {
            sessionId: DISH_A,
            phase: "test",
            lastVerdict: "FAIL",
            sliceIndex: 1,
            iteration: 2,
            parentWorktreePath: `${config.kitchenDir}/dishes/${DISH_A}/trees/parent`,
            currentRankId: "types",
        }, mtime);
        touchDish(config, DISH_B, {
            sessionId: DISH_B,
            phase: "done",
            lastVerdict: "DONE",
            sliceIndex: 3,
            iteration: 4,
            serviceSummaryPath: `${config.kitchenDir}/dishes/${DISH_B}/SUMMARY.md`,
        }, mtime + 1000);
        writeCurrentSessionId(config, DISH_B);
        const summaries = listSessionSummaries(config);
        assert(summaries.length === 2, "expected two dish summaries");
        const current = summaries.find((entry) => entry.isCurrent);
        assert(current?.id === DISH_B, "CURRENT dish should be marked");
        const formatted = formatDishesList(toDishListRows(summaries));
        assert(formatted.includes(DISH_A), "dishes list should include first dish");
        assert(formatted.includes(DISH_B), "dishes list should include CURRENT dish");
        assert(formatted.includes("* "), "CURRENT dish should be marked with *");
        assert(formatted.includes("phase=test"), "dishes list should include phase");
        assert(formatted.includes("lastVerdict=FAIL"), "dishes list should include lastVerdict");
        assert(formatted.includes("parent="), "dishes list should include parent path when present");
        assert(formatted.includes("rank=types"), "dishes list should include rank id when present");
        assert(formatted.includes("summary="), "dishes list should include summary path when present");
        assert(!formatted.includes("no sessions"), "dishes list must not use sessions empty copy");
        const status = {
            dishId: DISH_B,
            phase: "done",
            sliceIndex: 3,
            lastVerdict: "DONE",
            iteration: 4,
            parentWorktreePath: `${config.kitchenDir}/dishes/${DISH_B}/trees/parent`,
            serviceSummaryPath: `${config.kitchenDir}/dishes/${DISH_B}/SUMMARY.md`,
            currentRankId: "handoff",
            currentRankStepIds: ["handoff", "docs"],
            specPath: `${config.kitchenDir}/dishes/${DISH_B}/SPEC.md`,
            planPath: `${config.kitchenDir}/dishes/${DISH_B}/PLAN.md`,
            reviewPath: `${config.kitchenDir}/dishes/${DISH_B}/REVIEW.md`,
            sessionPath: `${config.kitchenDir}/dishes/${DISH_B}/session.json`,
        };
        const statusText = formatStatusSummary(status);
        assert(statusText.includes("dish=20260101T000001Z-bbbb"), "status should include dish id");
        assert(statusText.includes("phase=done"), "status should include phase");
        assert(statusText.includes("sliceIndex=3"), "status should include sliceIndex");
        assert(statusText.includes("lastVerdict=DONE"), "status should include lastVerdict");
        assert(statusText.includes("parentWorktreePath="), "status should include parent path when present");
        assert(statusText.includes("currentRankId=handoff"), "status should include current rank id when present");
        assert(statusText.includes("currentRankStepIds=handoff,docs"), "status should include rank step ids when present");
        assert(statusText.includes("serviceSummaryPath="), "status should include summary path when present");
        assert(statusText.includes("sessionJson="), "status should include session path");
        assert(statusText.includes("/dishes/"), "status paths should use dishes layout");
        assert(!statusText.includes("session="), "status should use dish= not session=");
        const loaded = loadSession(config);
        assert(loaded?.sessionId === DISH_B, "loadSession should read CURRENT dish");
        const built = buildStatusSummary(config, loaded);
        assert(built.specPath.includes("/dishes/"), "buildStatusSummary should use dishes paths");
        assert(!existsSync(join(resolve(cwd, config.kitchenDir), "sessions")), "kitchen layout must not create sessions directory");
    }
    finally {
        const harnessPath = resolve(cwd, config.kitchenDir);
        if (existsSync(harnessPath)) {
            rmSync(harnessPath, { recursive: true, force: true });
        }
        rmSync(cwd, { recursive: true, force: true });
    }
}
runSessionsCliSelfcheck();
//# sourceMappingURL=sessions-cli.selfcheck.js.map