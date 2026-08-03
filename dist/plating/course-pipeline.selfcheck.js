import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCommandCourses } from "../plating/course-registry.js";
import { parseFailedCourseFromCombined, runCoursePipeline, } from "../plating/course-pipeline.js";
const platingDir = join(dirname(fileURLToPath(import.meta.url)), "..", "plating");
const FORBIDDEN_IMPORTS = [
    "../loop/",
    "../providers/",
    "@cursor/sdk",
    "../dag/",
    "../kitchen/worktrees/",
];
function assert(condition, message) {
    if (!condition) {
        throw new Error(`course-pipeline selfcheck failed: ${message}`);
    }
}
class StubPassCourse {
    kind = "stub-pass";
    label = "stub-pass";
    execute(_ctx) {
        return {
            pass: true,
            exitCode: 0,
            evidence: "stub ok",
            stdout: "stub ok",
            stderr: "",
        };
    }
}
class StubFailCourse {
    kind = "stub-fail";
    label = "stub-fail";
    execute(_ctx) {
        return {
            pass: false,
            exitCode: 2,
            evidence: "stub failed",
            stdout: "",
            stderr: "stub failed",
        };
    }
}
function assertPlatingImportBoundary() {
    const modules = [
        "course.ts",
        "command-course.ts",
        "course-registry.ts",
        "course-pipeline.ts",
    ];
    for (const moduleName of modules) {
        const source = readFileSync(join(platingDir, moduleName), "utf8");
        for (const forbidden of FORBIDDEN_IMPORTS) {
            assert(!source.includes(forbidden), `${moduleName} must not import ${forbidden}`);
        }
    }
}
function makeConfig(testCommands) {
    return {
        chef: { id: "test" },
        cook: { id: "test" },
        cwd: process.cwd(),
        kitchenDir: ".kitchen",
        testCommand: testCommands[0] ?? "npm test",
        testCommands,
        maxIterations: 1,
        maxFixAttemptsPerSlice: 1,
        maxParallelSteps: 4,
        persistExecutorSession: true,
        sessionTtlDays: 15,
        maxSessions: 10,
        apiKey: "test",
    };
}
function runCoursePipelineSelfcheck() {
    assertPlatingImportBoundary();
    const testCommands = ["npm run typecheck", "npm test", "npm run lint"];
    const config = makeConfig(testCommands);
    const registryCourses = buildCommandCourses(config.testCommands);
    assert(registryCourses.length === 3, "registry should map each test command to a course");
    assert(registryCourses.every((course) => course.kind === "command"), "registry courses should be command courses");
    assert(registryCourses.every((course, index) => course.label === testCommands[index]), "registry course labels should match test commands");
    const emptyResult = runCoursePipeline([], { cwd: process.cwd() });
    assert(emptyResult.exitCode === 0, "empty course list should exit 0");
    assert(emptyResult.combined === "", "empty course list should have empty combined output");
    const allPass = runCoursePipeline([
        new StubPassCourse(),
        new StubPassCourse(),
        new StubPassCourse(),
    ], { cwd: process.cwd() });
    assert(allPass.exitCode === 0, "all-pass pipeline should exit 0");
    assert(!allPass.combined.includes("(stopped — remaining commands not run)"), "all-pass pipeline should not include stopped line");
    const executions = [];
    const failFastCourses = [
        {
            kind: "tracked",
            label: "npm run typecheck",
            execute() {
                executions.push("npm run typecheck");
                return {
                    pass: true,
                    exitCode: 0,
                    evidence: "typecheck ok",
                    stdout: "typecheck ok",
                    stderr: "",
                };
            },
        },
        {
            kind: "tracked",
            label: "npm test",
            execute() {
                executions.push("npm test");
                return {
                    pass: false,
                    exitCode: 1,
                    evidence: "tests failed",
                    stdout: "",
                    stderr: "tests failed",
                };
            },
        },
        {
            kind: "tracked",
            label: "npm run lint",
            execute() {
                executions.push("npm run lint");
                return {
                    pass: true,
                    exitCode: 0,
                    evidence: "lint ok",
                    stdout: "lint ok",
                    stderr: "",
                };
            },
        },
    ];
    const failFast = runCoursePipeline(failFastCourses, { cwd: process.cwd() });
    assert(failFast.exitCode === 1, "fail-fast pipeline should return first failure exit code");
    assert(executions.length === 2, "fail-fast pipeline should stop after course 2");
    assert(executions[2] === undefined, "course 3 must not run after fail-fast");
    assert(failFast.combined.includes("[2/3]"), "combined should include failing course header");
    assert(failFast.combined.includes("(stopped — remaining commands not run)"), "combined should note remaining commands were skipped");
    assert(!failFast.combined.includes("[3/3]"), "combined must not include course 3 header");
    const failed = parseFailedCourseFromCombined(failFast.combined);
    assert(failed?.index === 2, "failed course index should be 2");
    assert(failed?.total === 3, "failed course total should be 3");
    assert(failed?.command === "npm test", "failed course command should be npm test");
    const stubPipeline = runCoursePipeline([new StubPassCourse(), new StubFailCourse()], { cwd: process.cwd() });
    assert(stubPipeline.exitCode === 2, "stub fail course should propagate exit code");
    assert(stubPipeline.combined.includes("stub-pass"), "stub courses should appear in combined headers without editing pipeline module");
    const passFalseExitZeroExecutions = [];
    const passFalseExitZeroCourses = [
        {
            kind: "tracked",
            label: "course-one",
            execute() {
                passFalseExitZeroExecutions.push("course-one");
                return {
                    pass: true,
                    exitCode: 0,
                    evidence: "ok",
                    stdout: "ok",
                    stderr: "",
                };
            },
        },
        {
            kind: "tracked",
            label: "course-two",
            execute() {
                passFalseExitZeroExecutions.push("course-two");
                return {
                    pass: false,
                    exitCode: 0,
                    evidence: "logical failure",
                    stdout: "",
                    stderr: "logical failure",
                };
            },
        },
        {
            kind: "tracked",
            label: "course-three",
            execute() {
                passFalseExitZeroExecutions.push("course-three");
                return {
                    pass: true,
                    exitCode: 0,
                    evidence: "never run",
                    stdout: "never run",
                    stderr: "",
                };
            },
        },
    ];
    const passFalseExitZero = runCoursePipeline(passFalseExitZeroCourses, { cwd: process.cwd() });
    assert(passFalseExitZero.exitCode === 1, "pass false with exit 0 should fail pipeline with exit 1");
    assert(passFalseExitZeroExecutions.length === 2, "pipeline should stop after pass false with exit 0");
    assert(passFalseExitZeroExecutions[2] === undefined, "course 3 must not run after pass false");
    assert(passFalseExitZero.combined.includes("(stopped — remaining commands not run)"), "pass false with exit 0 should include stopped line");
}
runCoursePipelineSelfcheck();
//# sourceMappingURL=course-pipeline.selfcheck.js.map