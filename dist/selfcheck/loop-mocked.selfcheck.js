import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RecoverableSessionError, ProviderFatalError } from "../agents/errors.js";
import { runGrillLoop } from "../loop/loop.js";
import { loadSession, pathFor } from "../kitchen/state.js";
import { stubChildMergeAudit, stubParentMergeAudit, } from "../loop/merge-audit-stub.js";
function assert(condition, message) {
    if (!condition) {
        throw new Error(`loop-mocked selfcheck failed: ${message}`);
    }
}
function mockPlanForSlice(sliceIndex) {
    if (sliceIndex === 0) {
        return [
            "# Plan",
            "- [ ] Step 0: mise en place",
            "- [ ] Step 1: sear the file",
            "",
            "## Current Step",
            "Step 0: mise en place",
            "Files: src/example.ts",
            "Acceptance criteria:",
            "- example criterion",
            "",
        ].join("\n");
    }
    return [
        "# Plan",
        "- [x] Step 0: mise en place",
        "- [ ] Step 1: sear the file",
        "",
        "## Current Step",
        "Step 1: sear the file",
        "Files: src/sear.ts",
        "Acceptance criteria:",
        "- sear criterion",
        "",
    ].join("\n");
}
const MOCK_PLAN = mockPlanForSlice(0);
const MOCK_PLAN_DRIFTED = [
    "# Plan",
    "- [ ] Step 0: mise en place",
    "- [ ] Step 1: sear the file",
    "",
    "## Current Step",
    "Step 0: mise en place",
    "",
].join("\n");
const MOCK_PLAN_REPAIRED = MOCK_PLAN;
function isReviewPrompt(prompt) {
    return prompt.includes("You are the chef reviewing");
}
function createMockRankDeps(cwd, config, tracker) {
    const dishPaths = () => {
        const session = loadSession(config);
        if (!session) {
            throw new Error("loop-mocked selfcheck failed: session missing for worktree mock");
        }
        const dishDir = join(cwd, ".kitchen-loop-mock", "dishes", session.sessionId);
        return { session, dishDir, parentPath: join(dishDir, "trees", "parent") };
    };
    return {
        mergeAudit: {
            runChildMergeAudit: stubChildMergeAudit,
            runParentMergeAudit: stubParentMergeAudit,
        },
        worktrees: {
            ensureParentWorktree: () => {
                const { parentPath } = dishPaths();
                mkdirSync(parentPath, { recursive: true });
                return { path: parentPath, branch: "parent" };
            },
            ensureChildWorktree: (_ctx, stepId) => {
                const { dishDir } = dishPaths();
                const path = join(dishDir, "trees", `step-${stepId}`);
                mkdirSync(path, { recursive: true });
                return { stepId, path, branch: `child-${stepId}` };
            },
            mergeChildIntoParent: () => {
                if (tracker.mergeCallCount !== undefined) {
                    tracker.mergeCallCount += 1;
                }
            },
            removeChildWorktree: (_ctx, stepId) => {
                tracker.removedStepIds.push(stepId);
            },
            rebaseChildOntoParentIfStale: () => "already-current",
        },
    };
}
function makeBaseOptions(cwd, ports, overrides) {
    return {
        chef: { id: "mock-chef" },
        cook: { id: "mock-cook" },
        cwd,
        kitchenDir: ".kitchen-loop-mock",
        testCommand: "true",
        testCommands: ["true"],
        platingCourses: [{ kind: "command", command: "true" }],
        maxIterations: 10,
        maxFixAttemptsPerSlice: 5,
        maxParallelSteps: 4,
        maxTransportRetries: 3,
        persistExecutorSession: false,
        sessionTtlDays: 15,
        maxSessions: 20,
        apiKey: "mock-api-key",
        command: "run",
        resume: false,
        force: false,
        dryRun: false,
        spec: "mock spec for loop tests",
        ports,
        ...overrides,
    };
}
function createMockPorts(harnessConfig, getSession, reviews, cookOutputs = ["implemented"], tracker) {
    const reviewQueue = [...reviews];
    const cookQueue = [...cookOutputs];
    return {
        runChef: async (cfg, prompt) => {
            if (!isReviewPrompt(prompt)) {
                tracker.planChefCwd = cfg.cwd;
                const session = getSession() ?? loadSession(harnessConfig);
                if (!session) {
                    throw new Error("loop-mocked selfcheck failed: session missing during plan");
                }
                writeFileSync(pathFor(harnessConfig, session.sessionId, "PLAN.md"), mockPlanForSlice(session.sliceIndex));
                return "planned";
            }
            tracker.reviewChefCwd = cfg.cwd;
            return reviewQueue.shift() ?? "review without verdict line";
        },
        createCook: (params) => ({
            agentId: "mock-cook",
            async send() {
                tracker.lastCookCwd = params.config.cwd;
                return cookQueue.shift() ?? "implemented";
            },
            async cancelActiveRun() { },
            async close() { },
        }),
        runTests: async (cfg) => {
            tracker.lastTestCwd = cfg.cwd;
            return {
                exitCode: 0,
                stdout: "ok",
                stderr: "",
                combined: "ok",
            };
        },
        acquireHarnessLock: () => ({
            ownerToken: "mock",
            heartbeat() { },
            release() { },
        }),
        installSignalHandlers: () => () => { },
    };
}
async function withTempHarness(fn) {
    const cwd = mkdtempSync(join(tmpdir(), "grill-loop-mock-"));
    const cleanup = () => {
        const harnessPath = resolve(cwd, ".kitchen-loop-mock");
        if (existsSync(harnessPath)) {
            rmSync(harnessPath, { recursive: true, force: true });
        }
        rmSync(cwd, { recursive: true, force: true });
    };
    try {
        await fn(cwd, cleanup);
    }
    finally {
        cleanup();
    }
}
function makeTracker() {
    return {
        lastCookCwd: null,
        lastTestCwd: null,
        planChefCwd: null,
        reviewChefCwd: null,
    };
}
async function runPassThenDoneSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        const options = makeBaseOptions(cwd, {});
        options.ports = createMockPorts(options, () => sessionRef ?? loadSession(options), ["VERDICT: PASS", "VERDICT: DONE"], ["implemented"], tracker);
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        const exitCode = await runGrillLoop(options);
        assert(exitCode === 0, "PASS then DONE should exit 0");
        const loaded = loadSession(options);
        if (!loaded) {
            throw new Error("loop-mocked selfcheck failed: session should exist after run");
        }
        sessionRef = loaded;
        assert(loaded.phase === "done", "DONE should set phase to done");
        assert(loaded.sliceIndex === 1, "PASS should advance sliceIndex to 1 before DONE");
        assert(loaded.parentWorktreePath !== undefined, "parent worktree path should be set on open");
        assert(tracker.lastTestCwd === loaded.parentWorktreePath, "plating should use parent cwd");
        assert(tracker.planChefCwd === loaded.parentWorktreePath, "chef plan should use parent cwd");
        assert(tracker.reviewChefCwd === loaded.parentWorktreePath, "chef review should use parent cwd");
        assert(tracker.lastCookCwd !== null && tracker.lastCookCwd !== loaded.parentWorktreePath, "cook should run in child cwd, not parent");
        assert(removed.removedStepIds.includes("step-0"), "child worktree remove should be invoked");
        const planPath = pathFor(options, loaded.sessionId, "PLAN.md");
        assert(existsSync(planPath), "PLAN should exist under source-checkout dish dir");
        const plan = readFileSync(planPath, "utf8");
        assert(plan.includes("- [x] Step 0:"), "PASS should mark step 0 complete in PLAN");
        assert(plan.includes("(none — recipe complete)"), "DONE should finalize PLAN");
        const reviewPath = pathFor(options, loaded.sessionId, "REVIEW.md");
        assert(existsSync(reviewPath), "REVIEW should exist under source-checkout dish dir");
        const nestedPlan = join(loaded.parentWorktreePath, options.kitchenDir, "dishes", loaded.sessionId, "PLAN.md");
        const nestedReview = join(loaded.parentWorktreePath, options.kitchenDir, "dishes", loaded.sessionId, "REVIEW.md");
        assert(!existsSync(nestedPlan), "PLAN must not be written under parent worktree");
        assert(!existsSync(nestedReview), "REVIEW must not be written under parent worktree");
    });
}
async function runShutdownCancelsChildSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const removed = { removedStepIds: [], mergeCallCount: 0 };
        let releaseSend;
        const sendGate = new Promise((resolve) => {
            releaseSend = resolve;
        });
        let childCancelCalled = false;
        let childCloseCalled = false;
        let shutdownReady;
        const sendEntered = new Promise((resolve) => {
            shutdownReady = resolve;
        });
        const options = makeBaseOptions(cwd, {}, {
            maxIterations: 2,
            maxFixAttemptsPerSlice: 0,
        });
        const basePorts = createMockPorts(options, () => sessionRef ?? loadSession(options), ["VERDICT: PASS"], ["implemented"], tracker);
        options.ports = {
            ...basePorts,
            createCook: (params) => ({
                agentId: "mock-cook",
                async send() {
                    tracker.lastCookCwd = params.config.cwd;
                    shutdownReady();
                    await sendGate;
                    return "implemented";
                },
                async cancelActiveRun() {
                    childCancelCalled = true;
                    releaseSend();
                },
                async close() {
                    childCloseCalled = true;
                },
            }),
            installSignalHandlers: ({ onGracefulShutdown }) => {
                void sendEntered.then(async () => {
                    await onGracefulShutdown();
                });
                return () => { };
            },
        };
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        const exitCode = await runGrillLoop(options);
        assert(childCancelCalled, "graceful shutdown should cancel active child cook");
        assert(childCloseCalled, "graceful shutdown should close active child cook");
        assert(removed.mergeCallCount === 0, "shutdown mid-send must not merge child into parent");
        assert(exitCode === 130, "shutdown mid-send should exit with signal code");
    });
}
async function runDryRunSkipsWorktreesSelfcheck() {
    await withTempHarness(async (cwd) => {
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        const options = makeBaseOptions(cwd, {}, { dryRun: true });
        options.ports = createMockPorts(options, () => loadSession(options), [], [], tracker);
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        const exitCode = await runGrillLoop(options);
        assert(exitCode === 0, "dry-run should exit 0");
        const loaded = loadSession(options);
        if (loaded === null) {
            throw new Error("dry-run should create session");
        }
        assert(loaded.parentWorktreePath === undefined, "dry-run must not set parent worktree path");
        assert(removed.removedStepIds.length === 0, "dry-run must not remove child worktrees");
    });
}
async function runMissingVerdictSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        const options = makeBaseOptions(cwd, {}, {
            maxIterations: 1,
            maxFixAttemptsPerSlice: 0,
        });
        options.ports = createMockPorts(options, () => sessionRef ?? loadSession(options), ["review notes only"], ["implemented"], tracker);
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        await runGrillLoop(options);
        const loaded = loadSession(options);
        if (!loaded) {
            throw new Error("loop-mocked selfcheck failed: session should exist");
        }
        sessionRef = loaded;
        assert(loaded.lastVerdict === "FAIL", "missing verdict should set lastVerdict to FAIL");
        assert(loaded.fixAttempts === 0, "missing verdict with maxFixAttempts 0 must not burn fix budget");
    });
}
async function runBlockedSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        const options = makeBaseOptions(cwd, {});
        options.ports = createMockPorts(options, () => sessionRef ?? loadSession(options), [], ["BLOCKED: mock blocked"], tracker);
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        await runGrillLoop(options);
        const loaded = loadSession(options);
        if (!loaded) {
            throw new Error("loop-mocked selfcheck failed: session should exist");
        }
        sessionRef = loaded;
        assert(loaded.phase === "failed", "BLOCKED should fail the session");
        assert(loaded.fixAttempts === 0, "BLOCKED must not consume fix attempts");
    });
}
async function runTransportExhaustionSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        let sendCalls = 0;
        const options = makeBaseOptions(cwd, {}, {
            maxTransportRetries: 2,
            maxIterations: 5,
        });
        const basePorts = createMockPorts(options, () => sessionRef ?? loadSession(options), ["VERDICT: PASS\n"], ["should not reach"], tracker);
        options.ports = {
            ...basePorts,
            createCook: (params) => ({
                agentId: "mock-cook",
                async send() {
                    tracker.lastCookCwd = params.config.cwd;
                    sendCalls += 1;
                    throw new RecoverableSessionError(`mock transport ${sendCalls}`);
                },
                async cancelActiveRun() { },
                async close() { },
            }),
        };
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        await runGrillLoop(options);
        const loaded = loadSession(options);
        if (!loaded) {
            throw new Error("loop-mocked selfcheck failed: session should exist after transport exhaustion");
        }
        sessionRef = loaded;
        assert(loaded.phase === "recovery", "transport exhaustion should set recovery phase");
        assert(sendCalls === 2, "cook send attempts must equal maxTransportRetries");
        assert((loaded.recoveryNotes?.length ?? 0) > 0, "transport exhaustion should persist recoveryNotes");
    });
}
async function runReviewFailThenPassSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const cookCwds = [];
        const removed = { removedStepIds: [] };
        const options = makeBaseOptions(cwd, {});
        const cookOutputs = ["implemented", "implemented", "review fix applied"];
        const basePorts = createMockPorts(options, () => sessionRef ?? loadSession(options), ["VERDICT: PASS", "VERDICT: FAIL", "VERDICT: DONE"], cookOutputs, tracker);
        options.ports = {
            ...basePorts,
            createCook: (params) => ({
                agentId: "mock-cook",
                async send() {
                    cookCwds.push(params.config.cwd);
                    tracker.lastCookCwd = params.config.cwd;
                    return cookOutputs[cookCwds.length - 1] ?? "implemented";
                },
                async cancelActiveRun() { },
                async close() { },
            }),
        };
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        const exitCode = await runGrillLoop(options);
        assert(exitCode === 0, "review FAIL then fix then PASS should exit 0");
        const loaded = loadSession(options);
        if (!loaded) {
            throw new Error("loop-mocked selfcheck failed: session should exist after review fix run");
        }
        sessionRef = loaded;
        assert(loaded.phase === "done", "review fix path should finish with phase done");
        assert(cookCwds.length === 3, "expected implement + implement + parent review fix cooks");
        assert(cookCwds[2] === loaded.parentWorktreePath, "review fix cook must run on parent worktree, not child");
        assert(cookCwds[0] !== loaded.parentWorktreePath && cookCwds[1] !== loaded.parentWorktreePath, "implement cooks must run in child worktrees");
    });
}
async function runDryRunPlanFatalSelfcheck() {
    await withTempHarness(async (cwd) => {
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        const options = makeBaseOptions(cwd, {}, { dryRun: true });
        options.ports = {
            ...createMockPorts(options, () => loadSession(options), [], [], tracker),
            runChef: async () => {
                throw new ProviderFatalError("plan auth revoked");
            },
        };
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        const exitCode = await runGrillLoop(options);
        assert(exitCode === 1, "dry-run plan provider-fatal should exit 1");
        const loaded = loadSession(options);
        if (loaded === null) {
            throw new Error("dry-run fatal should create session");
        }
        assert(loaded.phase === "failed", "dry-run plan provider-fatal should set phase failed");
        assert((loaded.recoveryNotes ?? "").includes("Provider fatal during chef plan"), "dry-run plan provider-fatal should record recovery note");
    });
}
async function runDriftedCurrentStepRepairSelfcheck() {
    await withTempHarness(async (cwd) => {
        let sessionRef = null;
        const tracker = makeTracker();
        const removed = { removedStepIds: [] };
        let planChefCalls = 0;
        let cookSendCalls = 0;
        let sawReplanDuringRepair = false;
        const options = makeBaseOptions(cwd, {});
        options.ports = {
            runChef: async (cfg, prompt) => {
                if (!isReviewPrompt(prompt)) {
                    tracker.planChefCwd = cfg.cwd;
                    planChefCalls += 1;
                    const session = sessionRef ?? loadSession(options);
                    if (!session) {
                        throw new Error("loop-mocked selfcheck failed: session missing during plan");
                    }
                    const plan = planChefCalls === 1
                        ? MOCK_PLAN_DRIFTED
                        : mockPlanForSlice(session.sliceIndex);
                    writeFileSync(pathFor(options, session.sessionId, "PLAN.md"), plan);
                    const loaded = loadSession(options);
                    if (loaded?.recovery?.intent === "replan") {
                        sawReplanDuringRepair = true;
                    }
                    return "planned";
                }
                tracker.reviewChefCwd = cfg.cwd;
                return "VERDICT: PASS\nVERDICT: DONE";
            },
            createCook: (params) => ({
                agentId: "mock-cook",
                async send() {
                    cookSendCalls += 1;
                    tracker.lastCookCwd = params.config.cwd;
                    return "implemented";
                },
                async cancelActiveRun() { },
                async close() { },
            }),
            runTests: async (cfg) => {
                tracker.lastTestCwd = cfg.cwd;
                return { exitCode: 0, stdout: "ok", stderr: "", combined: "ok" };
            },
            acquireHarnessLock: () => ({
                ownerToken: "mock",
                heartbeat() { },
                release() { },
            }),
            installSignalHandlers: () => () => { },
        };
        options.rankWidth1Deps = createMockRankDeps(cwd, options, removed);
        const exitCode = await runGrillLoop(options);
        assert(exitCode === 0, "drift repair then PASS/DONE should exit 0");
        assert(planChefCalls >= 2, "chef should plan once then repair drifted Current Step");
        assert(sawReplanDuringRepair, "repair should set recovery.intent to replan");
        assert(cookSendCalls > 0, "cook should run only after Current Step repair");
        const loaded = loadSession(options);
        if (!loaded) {
            throw new Error("loop-mocked selfcheck failed: session should exist after drift repair");
        }
        sessionRef = loaded;
        assert(loaded.phase === "done", "drift repair path should finish with phase done");
    });
}
async function runLoopMockedSelfcheck() {
    await runPassThenDoneSelfcheck();
    await runDriftedCurrentStepRepairSelfcheck();
    await runReviewFailThenPassSelfcheck();
    await runDryRunSkipsWorktreesSelfcheck();
    await runDryRunPlanFatalSelfcheck();
    await runMissingVerdictSelfcheck();
    await runBlockedSelfcheck();
    await runShutdownCancelsChildSelfcheck();
    await runTransportExhaustionSelfcheck();
}
await runLoopMockedSelfcheck();
//# sourceMappingURL=loop-mocked.selfcheck.js.map