import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderFatalError, RecoverableSessionError } from "../agents/errors.js";
import { applyCliTestCommandsToPlatingCourses, resolvePlatingCourses, } from "../config/config.js";
import { buildTasterCoursePrompt, tasterCoursePrompt } from "../prompts/prompts.js";
import { runCoursePipeline } from "../plating/course-pipeline.js";
import { TasterCourse } from "../plating/taster-course.js";
import { parseTasteVerdict } from "../plating/taster-verdict.js";
const platingDir = join(dirname(fileURLToPath(import.meta.url)), "..", "plating");
function assert(condition, message) {
    if (!condition) {
        throw new Error(`taster-course selfcheck failed: ${message}`);
    }
}
function makeConfig(platingCourses) {
    const testCommands = platingCourses
        .filter((course) => course.kind === "command")
        .map((course) => course.command);
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd: process.cwd(),
        kitchenDir: ".kitchen",
        testCommand: testCommands[0] ?? "npm test",
        testCommands: testCommands.length > 0 ? testCommands : ["npm test"],
        platingCourses,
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
async function runTasterCourseSelfcheck() {
    assert(tasterCoursePrompt.includes("do not edit") || tasterCoursePrompt.includes("Do not edit"), "taster prompt must forbid editing product code");
    assert(tasterCoursePrompt.includes("TASTE: PASS") && tasterCoursePrompt.includes("TASTE: FAIL"), "taster prompt must require TASTE verdict last line");
    assert(tasterCoursePrompt.includes("{{brief}}") && tasterCoursePrompt.includes("{{cwd}}"), "taster prompt must include brief and cwd placeholders");
    const filled = buildTasterCoursePrompt("verify exports compile", "/tmp/parent");
    assert(filled.includes("verify exports compile"), "filled taster prompt should include brief");
    assert(filled.includes("/tmp/parent"), "filled taster prompt should include cwd");
    assert(parseTasteVerdict("notes\nTASTE: pass") === "PASS", "verdict parser should accept PASS");
    assert(parseTasteVerdict("notes\nTASTE: FAIL") === "FAIL", "verdict parser should accept FAIL");
    assert(parseTasteVerdict("no verdict") === null, "missing verdict should parse null");
    assert(parseTasteVerdict("TASTE: MAYBE") === null, "unknown verdict should parse null");
    const passCourse = new TasterCourse("brief", "smoke", async () => "ok\nTASTE: PASS");
    const passResult = await passCourse.execute({ cwd: process.cwd() });
    assert(passResult.pass && passResult.exitCode === 0, "TASTE: PASS should pass course");
    const failCourse = new TasterCourse("brief", "smoke", async () => "bad\nTASTE: FAIL");
    const failResult = await failCourse.execute({ cwd: process.cwd() });
    assert(!failResult.pass && failResult.exitCode === 1, "TASTE: FAIL should fail course");
    const missingCourse = new TasterCourse("brief", "smoke", async () => "no verdict line");
    const missingResult = await missingCourse.execute({ cwd: process.cwd() });
    assert(!missingResult.pass && missingResult.exitCode === 1, "missing verdict should fail course");
    let recoverablePropagated = false;
    const recoverableCourse = new TasterCourse("brief", "smoke", async () => {
        throw new RecoverableSessionError("transport reset");
    });
    try {
        await recoverableCourse.execute({ cwd: process.cwd() });
    }
    catch (err) {
        recoverablePropagated = err instanceof RecoverableSessionError;
    }
    assert(recoverablePropagated, "RecoverableSessionError must propagate from taster runner");
    let fatalPropagated = false;
    const fatalCourse = new TasterCourse("brief", "smoke", async () => {
        throw new ProviderFatalError("invalid api key");
    });
    try {
        await fatalCourse.execute({ cwd: process.cwd() });
    }
    catch (err) {
        fatalPropagated = err instanceof ProviderFatalError;
    }
    assert(fatalPropagated, "ProviderFatalError must propagate from taster runner");
    const executions = [];
    const pipeline = await runCoursePipeline([
        new TasterCourse("first", "taster-one", async () => {
            executions.push("one");
            return "TASTE: PASS";
        }),
        new TasterCourse("second", "taster-two", async () => {
            executions.push("two");
            return "TASTE: FAIL";
        }),
        new TasterCourse("third", "taster-three", async () => {
            executions.push("three");
            return "TASTE: PASS";
        }),
    ], { cwd: process.cwd() });
    assert(pipeline.exitCode === 1, "pipeline should fail on taster FAIL");
    assert(executions.length === 2, "pipeline should fail-fast after taster FAIL");
    assert(executions[2] === undefined, "third taster must not run after fail-fast");
    const cliMerged = applyCliTestCommandsToPlatingCourses([
        { kind: "command", command: "npm run lint" },
        { kind: "taster", brief: "verify api" },
        { kind: "command", command: "npm test" },
    ], ["npm run typecheck"]);
    assert(cliMerged.length === 2 &&
        cliMerged[0]?.kind === "command" &&
        cliMerged[0].command === "npm run typecheck" &&
        cliMerged[1]?.kind === "taster", "CLI --test should replace command entries and preserve tasters");
    const legacy = resolvePlatingCourses({
        fileTestCommands: ["npm run typecheck", "npm test"],
    });
    assert(legacy.length === 2 && legacy.every((course) => course.kind === "command"), "absent platingCourses should map legacy testCommands");
    const modules = ["taster-course.ts", "taster-verdict.ts", "course-registry.ts"];
    for (const moduleName of modules) {
        const source = readFileSync(join(platingDir, moduleName), "utf8");
        assert(!source.includes("@cursor/sdk"), `${moduleName} must not import @cursor/sdk`);
        assert(!source.includes("../providers/"), `${moduleName} must not import providers`);
    }
    const config = makeConfig([
        { kind: "command", command: "npm run typecheck" },
        { kind: "taster", brief: "verify wiring", label: "wiring taster" },
    ]);
    assert(config.platingCourses.length === 2, "makeConfig platingCourses length");
}
await runTasterCourseSelfcheck();
//# sourceMappingURL=taster-course.selfcheck.js.map